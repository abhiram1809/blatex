# Blood vs Rust math-core (Wasm) vs KaTeX benchmark

Reproducible micro/macro benchmark comparing Blood's WebAssembly public API against
the official Rust `math-core` WebAssembly package (`math-core@0.9.1`) and KaTeX.
Uses Node built-ins plus the project's exact `devDependencies` (`katex`, `math-core`,
`@xmldom/xmldom`).

```sh
node bench/run.mjs                                     # full run (normal GC, 24 balanced rounds)
node bench/run.mjs --quick                             # smoke run (4 balanced rounds; NOT publication quality)
node bench/run.mjs --json results/bench.json           # also write metadata, raw samples, and round orders
node bench/run.mjs --workloads suite/mixed,variable    # math-only subset
node bench/run.mjs --workloads suite,category,variable --validate-only --text-check
node bench/run.mjs --engines blood,rust-wasm,katex-mathml
node --expose-gc bench/run.mjs --force-gc              # optional forced GC between samples
node bench/run.mjs --list                              # list workloads
node --test bench/                                     # corpus + DOM equivalence + schedule tests
```

Normal garbage collection is the default because forcing GC between short samples heavily
biases timings. `--force-gc` is opt-in and requires launching Node with `--expose-gc`;
the harness never mutates V8 flags via `v8.setFlagsFromString`.

Run on an otherwise idle machine, ideally with a fixed CPU governor; the harness records
governor, load average, CPU model, Node/V8, Blood toolchain (`package.blood`), Wasm byte
lengths and SHA-256 digests (`blatex.wasm` and `math_core_bg.wasm`), `math-core` and KaTeX
versions, raw samples, and per-round engine order in the JSON output.

Other options: `--rounds`, `--target-ms`, `--warmup-ms`, `--seed`, `--variable-count`,
`--articles`, `--impl <module>` (default `../index.mjs`), `--no-title`,
`--lenient-blocks`, `--no-gc`, `--quiet`; see `--help`.

## What is compared

| engine id      | call                                                                                                | output      |
|----------------|-----------------------------------------------------------------------------------------------------|-------------|
| `blood`        | `renderToString(tex, {displayMode})` → `<math …>…</math>`; `renderDocument(source)`                 | MathML      |
| `rust-wasm`    | `new LatexToMathML({xmlNamespace:true, annotation:true, prettyPrint:'never', throwOnError:true, ignoreUnknownCommands:false}).convert_with_local_state(tex, display)` (converter reused) | MathML |
| `katex-mathml` | `katex.renderToString(tex, {displayMode, output:'mathml', throwOnError:true})`                      | MathML      |
| `katex-html`   | `katex.renderToString(tex, {displayMode, throwOnError:true})` (default `htmlAndMathml`)             | HTML+MathML |

`blood`, `rust-wasm`, and `katex-mathml` all emit MathML with
`xmlns="http://www.w3.org/1998/Math/MathML"` and `<annotation encoding="application/x-tex">`
containing the original TeX source. `katex-html` is kept **visually and structurally
separate** because it builds the full visual HTML tree in addition to MathML (~7× larger
output); do not treat it as an apples-to-apples comparison against the MathML-only engines.

Note on wrapper/output sizes: `blood` and `rust-wasm` return bare `<math …>…</math>`
elements; `katex-mathml` wraps `<math>` in `<span class="katex">…</span>`. All four
engines include `<annotation encoding="application/x-tex">` inside `<semantics>`. Both
total output bytes (`out B`) and annotation bytes (`ann B`) are reported per workload.

### No implicit caching & FFI boundary overhead

* **No caching:** Blood enters a fresh parser on every invocation with no memoization or
  ambient TeX definitions (`lib/engine.mjs`). `rust-wasm` uses `convert_with_local_state`
  so every invocation uses fresh local state (no cross-call macro/counter state).
* **FFI/Wasm boundary overhead:** Every timed `blood` and `rust-wasm` call crosses the
  JS–WebAssembly boundary once, including UTF-8 encoding of input, Wasm call entry,
  UTF-8 decoding of output, and JS string allocation. That matches real JS/Node/browser
  caller costs for a JS/Wasm-to-JS/Wasm comparison.

## Workloads

All inputs come from [`corpus.mjs`](corpus.mjs) (pure, seeded, exported for the site and
Node tests):

* `suite/mixed|inline|display` – the 40 hand-written formulas in their natural mode, all
  inline, and all display. Four categories: simple, medium, complex (Maxwell, Fourier,
  continued fractions, nested radicals, Stirling…), matrix (`pmatrix`/`bmatrix`/`vmatrix`/`cases`/`aligned`).
* `category/<name>` – per category.
* `variable/generated` – 500 distinct, seeded-random formulas of varying shape/size
  (polynomials, series, integrals, variable-size matrices, nested radicals/fractions,
  piecewise…). Because all 500 formulas are distinct, a memoizer keyed on TeX source gets
  no cross-formula hits; **note that the same 500 formulas repeat on each timed pass**
  (neither Blood nor `rust-wasm` caches results).
* `formula/<id>` – every hand-written formula alone (per-call overhead and per-shape cost).
* `article/{small,medium,large,equation-heavy}` – generated LaTeX `article` sources (title,
  sections/subsections, prose, `$…$` inline and `\[…\]` display equations, 24 – 2304 equations).
  Use `--no-title` to omit `\title`, `\author`, and `\maketitle` from the LaTeX source **and**
  from the JS-assembled HTML body on all sides (verified before timing).

### Article comparison – read this label

Neither `math-core` nor KaTeX has a LaTeX document parser. For articles:

* `blood` measures `renderDocument(latexSource)` = **parse full TeX source + render math + emit HTML**.
* `rust-wasm`, `katex-mathml`, and `katex-html` measure **the same pre-structured JS HTML
  assembly** (`articleToHtml` in `corpus.mjs`) over the already-parsed article model,
  HTML-escaping prose inside the timed call and calling the engine's math renderer per
  equation.

Those three engines therefore get document structure for free and pay no prose/TeX parsing
cost; Blood pays it. Treat article numbers as "end-to-end cost to reach HTML", not as a
pure math-renderer comparison.

## Methodology

1. **Correctness before timing; fail hard.** Every workload × engine is rendered twice
   before any measurement (checking determinism). Any throw, empty output,
   `<merror>`/`katex-error`/`math-core-error`, unbalanced tags, missing
   `xmlns="http://www.w3.org/1998/Math/MathML"`, missing or mismatched
   `<annotation encoding="application/x-tex">`, wrong `display="block"` presence, or
   non-bare `<math>` output for `blood`/`rust-wasm` aborts with exit code 1.
   Cross-engine normalized presentation text is **required** to match before timing:
   * Unicode NFKC normalization
   * strip invisible operators `U+2061..U+2064` and whitespace
   * unify `∣` (`U+2223`) → `|`, `∥` (`U+2225`) → `‖` (`U+2016`), `ˆ` (`U+02C6`) → `^`
   * explicit, counted handling of `U+FE00` (VS1) *only* immediately after Mathematical
     Script letters (`U+1D49C..U+1D4CF`), which `math-core` emits for `\mathcal{X}`
     (`U+1D4B3 U+FE00`) per Unicode MathML Core; visible via `--text-check` and recorded in
     JSON `presentationNotes`.
   No fallback or silent skipping is allowed.
   For `--no-title`, the validator asserts both that the LaTeX source contains none of
   `\title`, `\author`, `\maketitle` and that the rendered body omits the title, author,
   `<h1>`, and `class="author"`.
2. **DOM equivalence test suite.** [`dom-equivalence.test.mjs`](dom-equivalence.test.mjs)
   uses `@xmldom/xmldom` to verify all 40 + 500 formulas strictly: XML well-formedness,
   namespace, annotation, `display="block"`, structural tag counts and child arities
   (`mfrac`, `mroot`, `msub`, `msup`, `msubsup`, `munder`, `mover`, `munderover`,
   `mtable`/`mtr`/`mtd` shapes), token values/tags, normalized text, and strict error
   throwing. For `rust-wasm`, HTML5 invisible-operator named entities (currently
   `&ApplyFunction;`) are converted to numeric XML references (`&#x2061;`) before strict
   XML parsing.
3. **Outside the hot path:** output byte lengths (`Buffer.byteLength`), annotation byte
   lengths, and SHA-256 checksums come from the validation pass; timed loops only add
   `result.length` into a sink so work cannot be dead-code-eliminated. Option objects and
   the `LatexToMathML` instance are allocated once outside the hot path.
4. **Warmup & calibration:** each engine runs `--warmup-ms` (default 500 ms, quick 50 ms)
   of real work per workload, then sample length is calibrated to `--target-ms` (default
   40 ms, quick 5 ms). One interleaved round is discarded after calibration.
5. **Unbiased round order:** measurement uses **per-block shuffled Williams balanced Latin
   squares** (`buildRoundSchedule` in `run.mjs`, seeded by `--seed`). For even engine
   counts (2 or 4), every complete block guarantees:
   * every engine appears in every slot (`0..n-1`) exactly once
   * every directed pair (`A` immediately followed by `B`) occurs exactly once
   Each block independently shuffles engine label mappings and row order so fixed patterns
   do not repeat. Full mode defaults to `24` rounds (6 full 4-engine blocks); quick mode
   uses `4` rounds (1 full 4-engine block). Actual per-round orders are saved in JSON
   `results[].roundOrders`.
6. **Separate compiled closures:** each `(workload, engine)` gets its own freshly compiled
   op/timer function so V8 call-site feedback is not shared between engines.
7. **Statistics:** per engine median, MAD (absolute and %), IQR, mean, stddev, CV,
   min/max/p95, and deterministic bootstrap 95% CI of the median over `--rounds` samples
   (µs per op). Paired ratios (`engine / blood` from the same round) cancel slow drift.
   Raw samples are saved in JSON `results[].engines.<id>.samplesUsPerOp`.

## JSON output

`schema: "blatex-bench/2"`:

* `meta`: timestamp, node, v8, platform, OS, CPU model/count, governor, `intelNoTurbo`,
  memory, load average, `execArgv`, `argv`, `gcExposed`, `gcMode` (`"normal"`/`"forced"`),
  `gcBetweenSamples`, `orderSchedule`, `bloodModule`, `bloodVersion`, `bloodToolchain`
  (from `package.blood`), `bloodWasm` (`path`, `bytes`, `sha256`), `mathCore` version,
  `mathCoreOptions`, `mathCoreWasm` (`path`, `bytes`, `sha256`), `katex` version,
  `articleTitleIncluded`, `notes`, `git`.
* `config`: run flags, engine list, workload list, engine descriptions, `sink`.
* `results[]`: per workload `units`, `inputBytes`, `documentStats`, `roundOrders`,
  per-engine `samplesUsPerOp`, `stats`, `opsPerSec`, `equationsPerSec`, `documentsPerSec`,
  `outputBytesPerOp`, `annotationBytesPerOp`, `checksum`, `bloodSpeedupVs.<engine>`, and
  optional `presentationNotes`.
