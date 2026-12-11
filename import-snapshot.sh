#!/bin/sh
set -eu
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$dir/tools/import-dsh-snapshot.mjs" "$@"
