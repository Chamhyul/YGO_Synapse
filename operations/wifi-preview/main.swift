import Darwin
import Foundation
import Network

// Docker는 127.0.0.1:5005에 그대로 두고 Wi-Fi 주소별로만 소켓을 연다.
guard CommandLine.arguments.count == 2 else { exit(EX_USAGE) }
let device = CommandLine.arguments[1]
let port: UInt16 = 5005
let monitor = NWPathMonitor(requiredInterfaceType: .wifi)
var listeners: [Link: DispatchSourceRead] = [:]
var sessions: [Int32: Session] = [:]
signal(SIGPIPE, SIG_IGN)

func ipBytes(_ sa: UnsafePointer<sockaddr>) -> [UInt8] {
    if sa.pointee.sa_family == AF_INET {
        var ip = sa.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr }
        return withUnsafeBytes(of: &ip) { Array($0) }
    }
    var ip = sa.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { $0.pointee.sin6_addr }
    return withUnsafeBytes(of: &ip) { Array($0) }
}

struct Link: Hashable {
    let index: UInt32
    let ip: [UInt8]
    let mask: [UInt8]

    func contains(_ peer: [UInt8]) -> Bool {
        peer.count == ip.count && ip.indices.allSatisfy { (peer[$0] ^ ip[$0]) & mask[$0] == 0 }
    }

    // NWListener는 Docker가 동일 포트의 루프백을 점유하면 다른 주소까지 거부한다.
    func listenOnWiFi(_ sa: UnsafeMutablePointer<sockaddr>) {
        let v4 = ip.count == 4
        let fd = socket(v4 ? AF_INET : AF_INET6, SOCK_STREAM, 0)
        guard fd >= 0 else { return }
        var iface = index
        var one: Int32 = 1
        let size = socklen_t(MemoryLayout<Int32>.size)
        guard setsockopt(fd, v4 ? IPPROTO_IP : IPPROTO_IPV6, v4 ? IP_BOUND_IF : IPV6_BOUND_IF, &iface, size) == 0,
              setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, size) == 0,
              fcntl(fd, F_SETFL, O_NONBLOCK) == 0 else { close(fd); return }
        if v4 {
            sa.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_port = port.bigEndian }
        } else {
            sa.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { $0.pointee.sin6_port = port.bigEndian }
        }
        guard bind(fd, sa, socklen_t(sa.pointee.sa_len)) == 0, listen(fd, 64) == 0 else { close(fd); return }

        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
        source.setCancelHandler { close(fd) }
        source.setEventHandler {
            var peer = sockaddr_storage()
            var length = socklen_t(MemoryLayout.size(ofValue: peer))
            withUnsafeMutablePointer(to: &peer) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { addr in
                    let client = accept(fd, addr, &length)
                    guard client >= 0 else { return }
                    guard listeners[self] != nil, sessions.count < 128, contains(ipBytes(addr)) else {
                        close(client)
                        return
                    }
                    let writer = dup(client)
                    guard writer >= 0 else { close(client); return }
                    Session(client, writer, self).start()
                }
            }
        }
        listeners[self] = source
        source.resume()
    }
}

final class Session {
    let fd: Int32
    let link: Link
    let input: DispatchSourceRead
    let output: DispatchIO
    let server = NWConnection(host: "127.0.0.1", port: 5005, using: .tcp)
    var lastActivity = DispatchTime.now().uptimeNanoseconds
    var paused = false
    var finished = 0

    init(_ fd: Int32, _ writer: Int32, _ link: Link) {
        self.fd = fd
        self.link = link
        input = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
        output = DispatchIO(type: .stream, fileDescriptor: writer, queue: .main) { _ in close(writer) }
        input.setCancelHandler { [output] in close(fd); output.close(flags: .stop) }
    }

    func start() {
        sessions[fd] = self
        server.stateUpdateHandler = { [weak self] state in
            switch state {
            case .failed, .waiting, .cancelled: self?.stop()
            default: break
            }
        }
        server.start(queue: .main)
        input.setEventHandler { [weak self] in self?.upload() }
        input.resume()
        download()
    }

    func upload() {
        var bytes = [UInt8](repeating: 0, count: 65536)
        let count = recv(fd, &bytes, bytes.count, 0)
        if count < 0 {
            if errno != EAGAIN && errno != EINTR { stop() }
            return
        }
        lastActivity = DispatchTime.now().uptimeNanoseconds
        input.suspend()
        paused = true
        server.send(content: Data(bytes.prefix(count)), contentContext: count == 0 ? .finalMessage : .defaultMessage,
                    completion: .contentProcessed { [weak self] error in
            guard let self else { return }
            guard error == nil else { return self.stop() }
            if count == 0 { return self.finishDirection() }
            self.paused = false
            self.input.resume()
        })
    }

    func download() {
        server.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, eof, error in
            guard let self else { return }
            guard error == nil else { return self.stop() }
            self.lastActivity = DispatchTime.now().uptimeNanoseconds
            let chunk = (data ?? Data()).withUnsafeBytes { DispatchData(bytes: $0) }
            self.output.write(offset: 0, data: chunk, queue: .main) { [weak self] done, _, error in
                guard let self, done else { return }
                guard error == 0 else { return self.stop() }
                if !eof { return self.download() }
                shutdown(self.fd, SHUT_WR)
                self.finishDirection()
            }
        }
    }

    func finishDirection() {
        finished += 1
        if finished == 2 { stop() }
    }

    func stop() {
        guard sessions[fd] === self else { return }
        sessions[fd] = nil
        input.cancel()
        if paused { input.resume() }
        server.cancel()
    }
}

func refresh(_ path: NWPath) {
    var current = Set<Link>()
    var head: UnsafeMutablePointer<ifaddrs>?
    if path.status == .satisfied, let wifi = path.availableInterfaces.first(where: { $0.type == .wifi && $0.name == device }),
       getifaddrs(&head) == 0, let first = head {
        defer { freeifaddrs(first) }
        for item in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let entry = item.pointee
            guard String(cString: entry.ifa_name) == device, entry.ifa_flags & UInt32(IFF_UP) != 0,
                  let sa = entry.ifa_addr, let mask = entry.ifa_netmask,
                  [AF_INET, AF_INET6].contains(Int32(sa.pointee.sa_family)) else { continue }
            let link = Link(index: UInt32(wifi.index), ip: ipBytes(sa), mask: ipBytes(mask))
            guard link.ip.count == link.mask.count, link.ip.contains(where: { $0 != 0 }),
                  link.mask.contains(where: { $0 != 0 }) else { continue }
            current.insert(link)
            if listeners[link] == nil { link.listenOnWiFi(sa) }
        }
    }
    let now = DispatchTime.now().uptimeNanoseconds
    for session in sessions.values where !current.contains(session.link) || now - session.lastActivity > 300_000_000_000 {
        session.stop()
    }
    for link in listeners.keys where !current.contains(link) {
        listeners.removeValue(forKey: link)?.cancel()
    }
}

monitor.pathUpdateHandler = refresh
monitor.start(queue: .main)
// 같은 Wi-Fi에서 DHCP 주소만 바뀌거나 포트가 뒤늦게 풀린 경우도 처리한다.
let timer = DispatchSource.makeTimerSource(queue: .main)
timer.schedule(deadline: .now() + 5, repeating: 5, leeway: .seconds(1))
timer.setEventHandler { refresh(monitor.currentPath) }
timer.resume()
dispatchMain()
