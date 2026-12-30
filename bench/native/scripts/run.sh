#!/bin/sh
# Export the shared corpus, build the release native benchmark in isolated
# build/rustbench/, and run it with all supplied arguments.
set -eu
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)"
SCRATCH="$ROOT/build/rustbench"
CORPUS="$SCRATCH/corpus.tsv"
TARGET_DIR="$SCRATCH/target"

mkdir -p "$SCRATCH"
node "$ROOT/bench/native/scripts/export-corpus.mjs" --out "$CORPUS"

CARGO_TARGET_DIR="$TARGET_DIR" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" \
    cargo build --release --manifest-path "$ROOT/bench/native/Cargo.toml"

exec "$TARGET_DIR/release/blatex-native-bench" --corpus "$CORPUS" "$@"
