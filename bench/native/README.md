# Native Benchmark: Blood (`libblatex.a`) vs Rust `math-core` 0.9.1

In-process native benchmark driving both Blood's compiled static library (`build/libblatex.a`
via C FFI) and the Rust [`math-core`](https://docs.rs/math-core/0.9.1/math_core/) `0.9.1` crate
in the same `--release` binary over the exact corpus from [`bench/corpus.mjs`](../corpus.mjs).

## Quick start & reproducible commands

All Rust build artifacts and exported corpus files stay isolated under `build/rustbench/`.

```sh
# 1. Export the shared corpus (40 hand-written FORMULAS + 500 distinct generated formulas + 4 articles)
node bench/native/scripts/export-corpus.mjs --out build/rustbench/corpus.tsv

# 2. Build the native benchmark in release (links build/libblatex.a automatically)
CARGO_TARGET_DIR=build/rustbench/target CARGO_BUILD_JOBS=2 \
  cargo build --release --manifest-path bench/native/Cargo.toml

# 3. Quick smoke / dry run (NOT publication quality)
build/rustbench/target/release/blatex-native-bench \
  --quick --corpus build/rustbench/corpus.tsv --json build/rustbench/quick.json

# 4. Full benchmark run (when machine is idle and real build/libblatex.a is built)
build/rustbench/target/release/blatex-native-bench \
  --corpus build/rustbench/corpus.tsv --json build/rustbench/results.json

# 5. Test the Rust math-core half independently (even while build/libblatex.a is still a stub)
build/rustbench/target/release/blatex-native-bench \
  --quick --engines math-core,math-core-annotated \
  --corpus build/rustbench/corpus.tsv --json build/rustbench/math-core-quick.json

# 6. Validate outputs & determinism only (no timing)
build/rustbench/target/release/blatex-native-bench \
  --validate-only --corpus build/rustbench/corpus.tsv

# Or use the all-in-one helper script:
sh bench/native/scripts/run.sh --quick --json build/rustbench/quick.json
```

To build without linking `build/libblatex.a` at all (e.g., before any staticlib exists):

```sh
CARGO_TARGET_DIR=build/rustbench/target CARGO_BUILD_JOBS=2 \
  cargo build --release --no-default-features --manifest-path bench/native/Cargo.toml
```

## What is compared (and disclosed differences)

| Engine ID | Implementation | Output envelope & options |
|-----------|---------------|---------------------------|
| `blood` | Blood staticlib (`build/libblatex.a`) via C FFI `blatex_render` (modes `0`/`1`) | `<math xmlns="http://www.w3.org/1998/Math/MathML" [display="block"]><semantics><mrow>…</mrow><annotation encoding="application/x-tex">…</annotation></semantics></math>` |
| `math-core` | `math-core` `0.9.1` (`LatexToMathML`, `MathCoreConfig::default()`) | Compact MathML Core (`PrettyPrint::Never`, `xml_namespace: false`, `annotation: false`) |
| `math-core-annotated` | `math-core` `0.9.1` (`LatexToMathML`, `xml_namespace: true`, `annotation: true`) | Compact MathML Core with `xmlns` and `<semantics>…<annotation encoding="application/x-tex">…</annotation></semantics>` |

### Honest disclosures & caveats

1. **No language-level claim:** This measures two specific libraries with different architectures
   and feature scopes, not "Blood vs Rust" in the abstract.
2. **TeX source annotations & `xmlns`:** Blood unconditionally emits `xmlns="http://www.w3.org/1998/Math/MathML"`
   and `<semantics>…<annotation encoding="application/x-tex">…</annotation></semantics>`.
   `math-core`'s default config omits both, so it emits fewer bytes and skips HTML-escaping the
   source TeX into `<annotation>`. Both `math-core` (default) and `math-core-annotated`
   (`xml_namespace: true, annotation: true`) are included so both comparisons are visible.
3. **MathML dialect & semantic passes:** `math-core` builds an arena AST, performs semantic
   enrichment, equation tagging/numbering logic, and targets strict MathML Core. Blood emits
   MathML directly in a single pass. Output sizes and DOM shapes legitimately differ; both are
   recorded in the JSON report.
4. **Memory & FFI boundary:** `blood` crosses a C FFI boundary (`blatex_render`) writing into a
   caller-reused scratch `Vec<u8>` (while internally building a Blood `Bytes` buffer and copying
   out). `math-core` runs directly in Rust without FFI, allocates an internal `Arena` per call,
   and returns an owned `String` that is consumed and dropped per formula. Neither engine uses
   input-string memoisation; `LatexToMathML` is constructed once and reused via
   `convert_with_local_state`.
5. **Whole-document throughput (`article/*`) is separate:** `math-core` is a math-snippet
   converter with no LaTeX article parser. Native Blood whole-document rendering (`mode = 2`)
   on the shared `ARTICLE_PRESETS` (`small`, `medium`, `large`, `equation-heavy`) is measured
   separately with `comparable: false` and never paired against `math-core`.

## Blood native FFI ABI & stub safety

`bench/native/src/blood.rs` links `build/libblatex.a` against the final signed ABI (`src/lib.blood`):

```c
int32_t blatex_render(const uint8_t *src_ptr, size_t src_len,
                      uint32_t mode, uint8_t *dst_ptr, size_t dst_len);
int32_t blood_thread_enter(void);
void    blood_thread_leave(void);
int32_t blood_last_trap_code(void);
const char *blood_last_trap_msg(void);
```

- `mode`: `0` inline math, `1` display math, `2` LaTeX article document.
- `ret > 0`: required output length in bytes (auto-resizes scratch buffer and retries once if `ret > dst_len`).
- `ret < 0`: parse/render error at byte offset `-(ret + 1)`, NUL-terminated error message in `dst`.
- `ret == 0`: runtime trap; immediately queries `blood_last_trap_code()` and `blood_last_trap_msg()`.
- **Stub detection:** Before any workload runs, the harness probes `\frac{a}{b}` (`mode = 1`)
  and `x^2` (`mode = 0`). If the output lacks real MathML structure (`<mfrac>`, `<msup>`,
  correct `display="block"`), the run aborts with exit code `2` instead of benchmarking a stub.

## Methodology & JSON schema (`blatex-native-bench/1`)

- **Corpus:** Exported directly from `bench/corpus.mjs` (`FORMULAS`, `generateVariableFormulas(500)`,
  and `ARTICLE_PRESETS`) via byte-length-prefixed UTF-8 framing (`export-corpus.mjs`) so tabs,
  newlines, and backslashes never corrupt parsing.
- **Validation first (fail hard):** Two full passes per workload × engine check valid UTF-8,
  balanced tags, `<math>` root, `display="block"` match, absence of `<merror>`, expected
  `<annotation>` presence, and byte-for-byte determinism. Document workloads additionally verify
  exact `<math>` counts, `display="block"` counts, section titles, and paragraph text leads.
- **Anti-DCE & accounting:** Inputs go through `std::hint::black_box`, outputs accumulate total
  byte count plus first/last-byte mix and `black_box(ptr)`. After stopping the timer, exact
  byte count and mix are asserted against the validated baseline for every sample.
- **Interleaved rounds:** Each workload warms up every active engine, calibrates iterations to
  `--target-ms`, discards 1 interleaved round, then records `--rounds` interleaved rounds with
  rotating/reversing engine order.
- **Statistics:** Median, MAD, MAD%, IQR, Q1/Q3, mean, stddev, CV, min, max, p95, deterministic
  1000-resample bootstrap 95% CI, paired per-round speedup ratios vs Blood (with bootstrap CI),
  ops/sec, equations/sec, docs/sec, input/output MB/sec, output bytes, SHA-256 checksums, and
  raw `samplesUsPerOp` + `roundOrder`.
