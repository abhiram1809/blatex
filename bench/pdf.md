# Full PDF Pipeline Benchmark

Separate benchmark for the complete `source -> Blood HTML -> STIX Two Math embed -> browser -> in-memory PDF`
pipeline using [`example/article.tex`](../example/article.tex), matching the CLI (`blatex --pdf`).

This benchmark is intentionally **not** mixed with [`bench/run.mjs`](run.mjs), which
measures pure synchronous markup generation (`renderToString` / `renderDocument`) in Node
without a browser or embedded font.

## Commands

```sh
# Full warmed benchmark (default: 2 warmup runs, 15 sequential measured runs)
node bench/pdf.mjs

# Quick smoke run (1 warmup, 5 measured runs; NOT publication quality)
node bench/pdf.mjs --quick

# Save full JSON report including raw samples and metadata
node bench/pdf.mjs --json build/pdf-bench.json

# Match explicit CLI options
node bench/pdf.mjs --format Letter --margin "20mm 18mm" --no-page-numbers --json build/letter-bench.json

# Override browser executable or run count
node bench/pdf.mjs --chrome /usr/bin/google-chrome-stable --warmup 3 --runs 25 --json build/pdf-bench.json

# Save the validated PDF for visual inspection
node bench/pdf.mjs --quick --save-pdf tmp/pdfqa/article.pdf
```

All options: `--quick`, `--runs <n>`, `--warmup <n>`, `--input <path>`,
`--html-fixture <path>`, `--format <name>`, `--margin <lengths>`, `--no-page-numbers`,
`--chrome <path>`, `--json <path>`, `--save-pdf <path>`, `--help`.

`--html-fixture <path>` measures only the browser `HTML + embedded STIX Two Math -> PDF`
stage against a pre-rendered HTML document and explicitly labels the output
`mode: "html-fixture"` with `fixtureOnly: true` so it cannot be mistaken for an end-to-end
TeX-to-PDF result.

## What Is Measured

The harness reports three distinct phases with no uncounted parse probe excluded before
browser launch:

1. **Cold startup (`coldStartup`)**, measured once:
   - `engineLoadMs`: importing `../index.mjs` and instantiating `dist/blatex.wasm`
   - `browserLaunchMs`: launching the local Chrome/Chromium binary via `playwright-core`
   - `totalStartupMs`: sum of both
2. **First full PDF (`firstFullPdf`)**, cold first render (validated before launching Chrome
   so raw-TeX builds still fail fast without hiding the first parse):
   - `bloodMs`: cold synchronous `renderDocument(source)`
   - `fontEmbedMs`: cold `embedMathFont()` read/base64 cache fill of
     [`assets/stix-two-math.woff2`](../assets/stix-two-math.woff2) and SIL OFL 1.1 notice
   - `pdfMs`: fresh isolated `BrowserContext` + `Page`, CSP/print CSS injection, print
     viewport sizing, font wait, wide-equation fit check, and `page.pdf()` into memory
   - `totalMs`: `bloodMs + fontEmbedMs + pdfMs`
3. **Warmed sequential throughput (`warmed`)**:
   - Untimed warmup iterations (`--warmup`), followed by sequential end-to-end renders
     (`--runs`), each in a fresh isolated `BrowserContext`/`Page`
   - Reports median, MAD (absolute and `%`), IQR, mean, stddev, min, max, p95, bootstrap
     95% CI (via [`bench/stats.mjs`](stats.mjs)), `pdfsPerSec` (`1000 / median`), and all
     `rawSamples` (including per-run `fontEmbedMs`)

## Correctness & Isolation Checks

Before reporting timings, the benchmark fails hard on any invalid output:

- **Guard against raw TeX passthrough**: calls `assertRenderedHtml()` on the timed first
  parse before launching the browser; if `renderDocument()` echoes raw LaTeX source, the
  benchmark exits nonzero immediately.
- **Real math**: verifies `<math>` elements are present and zero `<merror>` tags exist.
- **Embedded STIX Two Math**: verifies `hasEmbeddedMathFont()` on HTML and checks
  `pdffonts` (when installed) to confirm STIX Two Math is actually embedded in the PDF.
- **Real PDF**: verifies `%PDF-` header, `%%EOF` trailer, page count `>= 1` (via `pdfinfo`
  when installed, with `/Type /Page` fallback), and non-empty text extracted via `pdftotext`
  when installed (also checking the article `\title{...}` string appears in the PDF).
- **Security/isolation**: every PDF renders in a fresh `BrowserContext` with
  `javaScriptEnabled: false`, `offline: true`, `serviceWorkers: "block"`, strict CSP, and
  aborted network routes. No network requests are made.

## JSON Schema (`blatex-pdf-bench/2`)

- `meta`: `timestamp`, `mode`, `fixtureOnly`, `quick`, `argv`, `input` (`path`, `bytes`,
  `sha256`), `renderer` (`package`, `version`, `wasm`, `mathFont`, `pdfConfig`), `browser`
  (`executablePath`, `version`, `playwrightVersion`), `compiler` (`bloodVersion`,
  `nodeVersion`, `v8Version`), `system` (OS, CPU, memory, load average, git commit/dirty)
- `coldStartup`: `engineLoadMs`, `browserLaunchMs`, `totalStartupMs`
- `firstFullPdf`: `bloodMs`, `fontEmbedMs`, `pdfMs`, `totalMs`, `htmlBytes`, `pdfBytes`
- `warmed`: `warmup`, `runs`, `totalMs`, `bloodMs`, `fontEmbedMs`, `pdfMs`, `pdfsPerSec`,
  `rawSamples`
- `validation`: `math` (`total`, `display`, `errors`), `pdf` (`pageCount`, `pageSize`,
  `extractedTextLength`, `titlePresent`, `stixFontEmbedded`, `fontCount`)

## Recorded Results

Recorded with `node bench/pdf.mjs --json build/pdf-bench.json --save-pdf tmp/pdfs/article.pdf`
on AMD Ryzen 5 3550H (Linux x64), Node `v26.8.1`, Blood `0.0.28` (`dist/blatex.wasm`,
422,183 B), `assets/stix-two-math.woff2` (391,952 B), Chrome `147.0.7727.137`, Playwright `1.66.1`,
rendering [`example/article.tex`](../example/article.tex) (5,233 B, 65 `<math>` elements / 9 block,
2 A4 pages, 66,378 B PDF, STIX Two Math embedded):

| Phase | Median | Spread / Notes |
| --- | ---: | --- |
| Cold startup (`engineLoadMs` + `browserLaunchMs`) | `610.1 ms` | `4.4 ms` Wasm load + `605.6 ms` Chrome launch |
| First full PDF (`bloodMs` + `fontEmbedMs` + `pdfMs`) | `418.7 ms` | `14.4 ms` Blood + `2.5 ms` font embed + `401.8 ms` Chrome PDF |
| Warmed sequential total (15 runs, 2 warmup) | `405.4 ms` | `±10.7 ms` MAD (`2.6%`), range `387.1–424.1 ms`, p95 `421.3 ms` (**2.47 PDFs/sec**) |
| ↳ Blood `renderDocument()` | `0.5 ms` | `±0.0 ms` MAD (`0.12%` of total) |
| ↳ STIX Two Math embed | `0.1 ms` | `±0.0 ms` MAD (cached data URI) |
| ↳ Headless Chrome PDF print | `404.9 ms` | `±10.9 ms` MAD (`99.85%` of total) |
