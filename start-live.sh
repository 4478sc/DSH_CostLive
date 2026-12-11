#!/bin/sh
# Portable launcher for the packaged build. It never edits PATH, a firewall
# rule, a systemd unit or a cron entry; it only runs Node.
set -eu

dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if ! command -v node >/dev/null 2>&1; then
  echo "[dsh-cost] Node.js 22.15 or newer was not found on PATH." >&2
  echo "[dsh-cost] Install Node.js from https://nodejs.org/ and run this file again." >&2
  exit 1
fi

if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=15)?0:1)'; then
  echo "[dsh-cost] This build needs Node.js 22.15 or newer (found $(node -p "process.versions.node"))." >&2
  exit 1
fi

exec node "$dir/bin/dsh-cost-live.mjs" "$@"
