# Changelog

All notable changes to **blatex** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Exported `VERSION` from `blatex` (`index.mjs`) and `blatex/browser` (`browser.mjs`), and added `-v` / `--version` flag to the `blatex` CLI.
- Added synchronized SemVer tooling (`scripts/version.mjs`, `npm run version:check`, `npm run version:bump`) keeping `package.json`, `package-lock.json`, `package.blood`, `bench/native/Cargo.toml`, `bench/native/Cargo.lock`, and `lib/version.mjs` in lockstep.
- Added GitHub Actions CI (`.github/workflows/ci.yml`) and tag-driven Release (`.github/workflows/release.yml`) workflows.

### Security
- Enabled Chromium OS renderer sandboxing by default in `lib/pdf.mjs` unless `chromiumSandbox: false` or `BLATEX_NO_SANDBOX=1` is set.
- Replaced quadratic $O(N^2)$ HTML/CSS regexes in `lib/typography.mjs` and `lib/pdf.mjs` with single-pass linear scanners.
- Stopped clobbering Playwright's startup no-egress `--disable-features` flags in `lib/pdf.mjs`.
- Replaced regex `<head>`/`</head>` injection with HTML-aware scanning (`lib/typography.mjs`, `lib/pdf.mjs`) and `DOMParser` (`example/app.js`).
- Clamped CSS `@page` dimensions/margins in `lib/pdf.mjs`, rejected trailing odd backslashes in `lib/engine.mjs` macro bodies, hardened CLI file reading against TOCTOU/non-regular files, offloaded playground `POST /api/render` to a bounded worker thread pool, and made Rust `BloodThreadGuard`/`BloodRenderer` `!Send + !Sync`.

### Fixed
- Cleared stale `launchPromise` on resolution/disconnect so warm `createPdfRenderer()` instances recover after Chromium crashes, and enforced end-to-end `timeoutMs` deadlines.
- Clamped macro-expanded Blood error offsets to valid UTF-8 source boundaries and fixed token-aware `\tag`/`\label` scanning in `src/prose.blood`.
- Fixed `package.json` `"browser"` TypeScript export types to resolve `./browser.d.mts`.
- Fixed playground draft clobbering, async mode-switch races, duplicate benchmark clicks, and worker isolation.
- Hardened native Rust corpus parsing and Rust/JS benchmark validators.

## [0.1.0] - 2026-12-30

### Added
- Initial release of the Blood `0.0.28` LaTeX math-to-MathML and article-to-HTML/PDF engine (`dist/blatex.wasm` and `build/libblatex.a`).
- Zero-dependency Node.js (`index.mjs`), browser (`browser.mjs`), CLI (`bin/blatex.mjs`), bundled STIX Two Math typography (`lib/typography.mjs`), headless-Chrome PDF pipeline (`lib/pdf.mjs`), interactive playground (`example/`), and Wasm/native/PDF benchmark suites (`bench/`).
