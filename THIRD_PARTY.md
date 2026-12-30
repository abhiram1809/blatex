# Third-Party Notices

`blatex` is licensed under the MIT License (see [LICENSE](LICENSE)). The distributed package
and compiled WebAssembly binary incorporate or bundle the following third-party works:

## STIX Two Math (SIL Open Font License 1.1)

Bundled as `assets/stix-two-math.woff2` (sourced from `@fontsource/stix-two-math` 6.0.0) for
consistent MathML stretching and glyph shaping in exported HTML, PDFs, and the local playground.

- Copyright 2001-2021 The STIX Fonts Project Authors (<https://github.com/stipub/stixfonts>),
  with Reserved Font Name "TM Math". STIX Fonts™ is a trademark of The Institute of Electrical
  and Electronics Engineers, Inc.
- Licensed under the SIL Open Font License, Version 1.1. The full license text is included in
  [assets/OFL.txt](assets/OFL.txt).

## Blood Standard Library & Runtime (compiled into `dist/blatex.wasm`)

`dist/blatex.wasm` is compiled with Blood `0.0.28` (<https://github.com/anomalyco/blood>) and
links Blood's `std`, `math.tex`, `html`, and `color` packages plus the WebAssembly runtime.

- Blood is licensed under the MIT License.
- Portions of Blood's WebAssembly math runtime derive from musl (Copyright © 2005-2020 Rich
  Felker, et al., MIT License), FDLIBM (Copyright 1993, 2004 Sun Microsystems, Inc.),
  Żmij (Copyright © 2025 Victor Zverovich, MIT License), Dragonbox (Copyright 2020-2025
  Junekey Jeon, Apache License 2.0 with LLVM Exceptions), and Unicode character data
  (Copyright © 1991-2026 Unicode, Inc., Unicode License V3).
- Full upstream notices ship with the Blood `0.0.28` toolchain archive.

## Development / Benchmark Dependencies (not bundled in the runtime package)

- **KaTeX** (`katex` 0.19.6): MIT License. Used only for correctness validation and benchmarks.
- **math-core** (`math-core` 0.9.1): MIT OR Apache-2.0. Used only for Wasm and native benchmarks.
- **@xmldom/xmldom** (`0.9.12`): MIT License. Used only for strict XML test validation.
- **playwright-core** (`1.66.1`): Apache-2.0. Optional peer/dev dependency used only for PDF export and browser tests.
