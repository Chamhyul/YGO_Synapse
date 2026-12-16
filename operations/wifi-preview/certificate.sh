#!/bin/sh
set -eu
umask 077
host=$(scutil --get LocalHostName | tr '[:upper:]' '[:lower:]').local
dir="$HOME/Library/Application Support/YGO Synapse/HTTPS"
mkdir -p "$HOME/Library/Application Support/YGO Synapse"
mkdir "$dir"
cd "$dir"
trap 'rm -f ca.key server.csr' EXIT
# 발급 전용 키는 한 번만 사용한다. 아이폰에는 공개 루트 인증서만 전달한다.
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -sha256 \
  -subj "/CN=YGO Synapse WiFi Local CA" -days 365 -keyout ca.key -out ca.pem \
  -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign'
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -subj "/CN=$host" -keyout server.key -out server.csr
openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -set_serial "0x$(openssl rand -hex 16)" \
  -days 180 -sha256 -out server.pem -extfile /dev/stdin <<CONFIG
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=DNS:$host,DNS:localhost,IP:127.0.0.1
CONFIG
openssl verify -CAfile ca.pem -purpose sslserver -verify_hostname "$host" server.pem
openssl x509 -in ca.pem -outform DER -out YGO-WiFi.cer
openssl x509 -in server.pem -noout -enddate
