#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo build --release --manifest-path plc/Cargo.toml --bin vsf-plc
python3 plc/compile.py plc/examples/Standalone.st -o plc/target/standalone.ir
exec plc/target/release/vsf-plc plc/target/standalone.ir --standalone \
  --serve mc 127.0.0.1 5000 100 \
  --serve s7 127.0.0.1 1102 1 \
  --serve cip 127.0.0.1 44818 - \
  --serve modbus 127.0.0.1 1502 10000
