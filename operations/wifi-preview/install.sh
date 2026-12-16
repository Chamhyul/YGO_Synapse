#!/bin/sh
set -eu

# 로그인한 사용자의 Wi-Fi 중계만 설치한다. Docker와 방화벽 설정은 유지한다.
label=local.ygo-synapse.wifi-5005
domain="gui/$(id -u)"
dir="$HOME/Library/Application Support/YGO Synapse/WiFi"
agent="$HOME/Library/LaunchAgents/$label.plist"
device=$(networksetup -listallhardwareports | awk '/^Hardware Port: Wi-Fi$/ {getline; print $2; exit}')
if [ -z "$device" ] || [ "$(id -u)" = 0 ]; then
    echo 'Wi-Fi가 있는 Mac에서 로그인 사용자로 실행하세요.' >&2
    exit 1
fi
if [ -e "$agent" ] || [ -e "$dir/wifi-5005" ] || launchctl print "$domain/$label" >/dev/null 2>&1; then
    echo '기존 Wi-Fi 중계를 확인하세요. 설치된 파일은 덮어쓰지 않습니다.' >&2
    exit 1
fi

umask 077
mkdir -p "$dir" "$HOME/Library/LaunchAgents"
swiftc -swift-version 5 -O "$(dirname "$0")/main.swift" -o "$dir/wifi-5005"
codesign --force --sign - --identifier "$label" "$dir/wifi-5005"
codesign --verify "$dir/wifi-5005"
plutil -create xml1 "$agent"
plutil -insert Label -string "$label" "$agent"
plutil -insert ProgramArguments -json '[]' "$agent"
plutil -insert ProgramArguments.0 -string "$dir/wifi-5005" "$agent"
plutil -insert ProgramArguments.1 -string "$device" "$agent"
plutil -insert RunAtLoad -bool true "$agent"
plutil -insert KeepAlive -bool true "$agent"
plutil -insert ProcessType -string Background "$agent"
plutil -lint "$agent"
launchctl bootstrap "$domain" "$agent"
