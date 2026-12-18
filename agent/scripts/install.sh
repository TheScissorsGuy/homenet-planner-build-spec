#!/bin/sh
# HomeNet agent installer for Linux (systemd). Downloads the agent from YOUR HomeNet server,
# checks its SHA-256, pairs it with a one-time code and installs it as a service.
#
#   curl -fsSL http://homenet.lan:8080/dl/agent/install.sh | sudo sh -s -- --server http://homenet.lan:8080 --code ABCD-2345
#
# Options: --server URL (required), --code CODE (required), --insecure (self-signed HTTPS),
#          --no-service (pair only; run `homenet-agent run` yourself).
set -eu

SERVER=""
CODE=""
INSECURE=""
SERVICE=1
while [ $# -gt 0 ]; do
  case "$1" in
    --server) SERVER="$2"; shift 2 ;;
    --code) CODE="$2"; shift 2 ;;
    --insecure) INSECURE="--insecure"; shift ;;
    --no-service) SERVICE=0; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[ -n "$SERVER" ] && [ -n "$CODE" ] || { echo "usage: install.sh --server URL --code CODE [--insecure] [--no-service]" >&2; exit 2; }
[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }
SERVER="${SERVER%/}"

case "$(uname -m)" in
  x86_64|amd64) ARCH=amd64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "unsupported CPU: $(uname -m) (agents are built for amd64 and arm64)" >&2; exit 1 ;;
esac
NAME="homenet-agent-linux-$ARCH"
BIN=/usr/local/bin/homenet-agent
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

CURL="curl -fsS"
[ -n "$INSECURE" ] && CURL="$CURL -k"
echo "Downloading $NAME from $SERVER …"
$CURL -D "$TMP/headers" -o "$TMP/$NAME" "$SERVER/dl/agent/$NAME"
WANT="$(tr -d '\r' < "$TMP/headers" | awk -F': ' 'tolower($1)=="x-checksum-sha256"{print $2}')"
GOT="$(sha256sum "$TMP/$NAME" | cut -d' ' -f1)"
if [ -n "$WANT" ] && [ "$WANT" != "$GOT" ]; then
  echo "checksum mismatch (expected $WANT, got $GOT); not installing" >&2
  exit 1
fi
install -m 0755 "$TMP/$NAME" "$BIN"
echo "Installed $BIN ($("$BIN" version))"

# Optional tools for tests the server can ask for (never required).
for t in iperf3 traceroute; do
  command -v "$t" >/dev/null 2>&1 || echo "note: '$t' isn't installed; throughput/traceroute tests from this host need it"
done

if [ -f /etc/homenet-agent/agent.json ]; then
  echo "Already paired (/etc/homenet-agent/agent.json); keeping that identity."
else
  "$BIN" pair --server "$SERVER" --code "$CODE" $INSECURE
fi

if [ "$SERVICE" -eq 1 ]; then
  if [ -d /run/systemd/system ]; then
    "$BIN" uninstall >/dev/null 2>&1 || true
    "$BIN" install
    "$BIN" status || true
  else
    echo "No systemd here: start it with your init system: $BIN run"
  fi
fi
