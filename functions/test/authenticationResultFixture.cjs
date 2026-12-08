'use strict';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function response() {
  const first = deferred(), frames = [], headers = {};
  return { first: first.promise, frames, headers, statusCode: 200, writableEnded: false,
    set(k, v) { headers[k] = v; return this; }, status(n) { this.statusCode = n; return this; },
    json(value) { this.body = value; return this; }, type() { return this; }, send(value) { this.body = value; return this; },
    write(line) { const frame = JSON.parse(line); frames.push(frame); first.resolve(frame); },
    end(line) { if (line) frames.push(JSON.parse(line)); this.writableEnded = true; } };
}
const req = { method: 'POST', body: { authenticationResultStream: true } };

module.exports = { deferred, response, req };
