#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
. scripts/env.sh
if ! command -v blood >/dev/null; then
    echo 'Blood 0.0.28 is required to rebuild. See README.md for instructions.' >&2
    exit 1
fi
mkdir -p build dist
node scripts/symbols.mjs
node scripts/style.mjs
case "${1:-wasm}" in
    check)
        blood check
        blood lint
        blood test
        ;;
    native)
        blood build blatex --release --emit staticlib --emit-header build/blatex.h -o build/libblatex.a
        ;;
    wasm)
        blood build blatex --release --target wasm32 --emit cdylib --wasm-stack-size 4194304 -o build/blatex.wasm
        node scripts/verify-wasm.mjs
        cp build/blatex.wasm dist/blatex.wasm
        ;;
    *) echo 'Usage: sh scripts/build.sh [wasm|native|check]' >&2; exit 2 ;;
esac
