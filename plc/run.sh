#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p plc/target
python3 plc/compile.py "${1:-plc/examples/TR01.xml}" --pou "${PLC_POU:-TR01}" -o plc/target/station.ir
cargo build --release --manifest-path plc/Cargo.toml
if [ "${PLC_ONLY:-0}" = 1 ]; then
  if [ "$#" -gt 0 ]; then shift; fi
  exec plc/target/release/vsf-plc plc/target/station.ir "${PLC_PORT:-4600}" "$@"
fi
plc/target/release/vsf-plc plc/target/station.ir "${PLC_PORT:-4600}" &
cpu=$!
sleep 0.2
kill -0 "$cpu" || exit 1
trap 'kill "$cpu" 2>/dev/null || true' EXIT
node server.js --demo
