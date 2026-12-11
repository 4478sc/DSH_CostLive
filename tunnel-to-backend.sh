#!/bin/sh
# Keep the dashboard on loopback and reach the backend machine through an SSH
# local forward. Run this on the client machine. The SSH server is the machine
# that runs the dashboard.
#
#   ./tunnel-to-backend.sh user@backend-host [local-port] [remote-port]
#
# Then open http://127.0.0.1:<local-port>/ on this machine.
set -eu

usage() {
  echo "usage: $0 user@backend-host [local-port] [remote-port]" >&2
  exit 2
}

[ "$#" -ge 1 ] || usage
target=$1
local_port=${2:-4173}
remote_port=${3:-4173}

case "$local_port" in ''|*[!0-9]*) echo "[dsh-cost] local port must be a number" >&2; exit 2;; esac
case "$remote_port" in ''|*[!0-9]*) echo "[dsh-cost] remote port must be a number" >&2; exit 2;; esac

if ! command -v ssh >/dev/null 2>&1; then
  echo "[dsh-cost] OpenSSH client (ssh) was not found on PATH." >&2
  exit 1
fi

echo "[dsh-cost] forwarding 127.0.0.1:$local_port to $target:127.0.0.1:$remote_port" >&2
echo "[dsh-cost] open http://127.0.0.1:$local_port/ ; press Ctrl+C to stop" >&2
exec ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -L "127.0.0.1:$local_port:127.0.0.1:$remote_port" "$target"
