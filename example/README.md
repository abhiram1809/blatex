# blatex Playground & Benchmark

A local, browser-first math notebook and benchmarking site for the Blood LaTeX WebAssembly engine (`../browser.mjs` + `../dist/blatex.wasm`).

## Run

From the repository root:

```bash
node example/playground.mjs
```

Open `http://127.0.0.1:4173/`.

Optional loopback host and port overrides:

```bash
node example/playground.mjs --host 127.0.0.1 --port 4173
PORT=0 node example/playground.mjs
```

Only loopback hosts are accepted (`127.0.0.1`, `::1`, `localhost`); non-loopback addresses are rejected at startup.

## Features

- **In-browser live rendering via Web Worker + WebAssembly**:
  - Runs `load('/dist/blatex.wasm')` from `../browser.mjs` inside a dedicated ES module worker (`example/worker.js`) with zero server round trips for math or article rendering.
  - Falls back to main-thread `browser.mjs` only if Web Workers are unavailable.
- **Bundled local STIX Two Math font**:
  - Served locally from `/assets/stix-two-math.woff2` (with `/assets/OFL.txt` license) so tall delimiters, matrices, cases, and integrals stretch properly offline.
  - Sandboxed `<iframe sandbox="">` article previews and downloaded `.html` articles embed the same-origin font as a cached `data:` URL with the OFL license notice, without changing raw output views, byte counts, or benchmark timings.
- **Three rendering modes**:
  - **Inline**: `renderToString(tex, { displayMode: false })` inside serif prose context
  - **Display**: `renderToString(tex, { displayMode: true })` on an editorial paper sheet
  - **Article**: immediately loads `example/article.tex` and renders via `renderDocument(tex)` inside a script-free `<iframe sandbox="">`, rejecting empty, raw-TeX-echo, or non-HTML output
- **Honest In-Browser Benchmark view** (lazy-loaded on demand; never auto-runs on page load):
  - Compares Blood WebAssembly against optional npm-installed KaTeX (`output: "mathml"`, `throwOnError: true`) as an explicitly labeled MathML-to-MathML baseline.
  - Refuses to time invalid, empty, or source-echo document outputs.
  - Suppresses stale/mismatched expression results whenever the user edits the editor or changes modes.
- **Output inspection**, one-click **Copy**, **Download** (`.mml` for MathML, self-contained `.html` for articles), light/dark themes, draggable split pane, responsive mobile layout (320px–1440px), and keyboard shortcuts (`?`).

## Tests

```bash
node --test test/playground*.test.mjs
```

Browser integration tests in `test/playground-browser.test.mjs` use `playwright-core` with the system Chrome/Chromium discovered via `findBrowserExecutable()` and skip gracefully when no browser is available.
