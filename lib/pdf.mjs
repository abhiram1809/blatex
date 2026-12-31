import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';

import { embedMathFont, extractStyleBlocks, findHtmlTagBounds } from './typography.mjs';

const require = createRequire(import.meta.url);

const BROWSER_ENV_VARS = [
  'BLATEX_CHROME',
  'CHROME_PATH',
  'CHROMIUM_PATH',
  'CHROME_EXECUTABLE_PATH',
  'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH',
];

const DEFAULT_LAUNCH_ARGS = Object.freeze([
  '--disable-background-networking',
  '--disable-breakpad',
  '--disable-client-side-phishing-detection',
  '--disable-component-extensions-with-background-pages',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-dev-shm-usage',
  '--disable-extensions',
  '--disable-hang-monitor',
  '--disable-ipc-flooding-protection',
  '--disable-popup-blocking',
  '--disable-prompt-on-repost',
  '--disable-sync',
  '--metrics-recording-only',
  '--no-default-browser-check',
  '--no-first-run',
  '--password-store=basic',
  '--use-mock-keychain',
]);

const DEFAULT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none';";

const DEFAULT_PAGE_FORMAT = 'A4';
const DEFAULT_MARGIN_CSS = '22mm 21mm 23mm';
const DEFAULT_MARGINS_PX = Object.freeze({
  top: (22 * 96) / 25.4,
  right: (21 * 96) / 25.4,
  bottom: (23 * 96) / 25.4,
  left: (21 * 96) / 25.4,
});

const PAGE_FORMATS = new Map([
  ['letter', { name: 'Letter', widthPx: 8.5 * 96, heightPx: 11 * 96 }],
  ['legal', { name: 'Legal', widthPx: 8.5 * 96, heightPx: 14 * 96 }],
  ['tabloid', { name: 'Tabloid', widthPx: 11 * 96, heightPx: 17 * 96 }],
  ['ledger', { name: 'Ledger', widthPx: 17 * 96, heightPx: 11 * 96 }],
  ['a0', { name: 'A0', widthPx: (841 * 96) / 25.4, heightPx: (1189 * 96) / 25.4 }],
  ['a1', { name: 'A1', widthPx: (594 * 96) / 25.4, heightPx: (841 * 96) / 25.4 }],
  ['a2', { name: 'A2', widthPx: (420 * 96) / 25.4, heightPx: (594 * 96) / 25.4 }],
  ['a3', { name: 'A3', widthPx: (297 * 96) / 25.4, heightPx: (420 * 96) / 25.4 }],
  ['a4', { name: 'A4', widthPx: (210 * 96) / 25.4, heightPx: (297 * 96) / 25.4 }],
  ['a5', { name: 'A5', widthPx: (148 * 96) / 25.4, heightPx: (210 * 96) / 25.4 }],
  ['a6', { name: 'A6', widthPx: (105 * 96) / 25.4, heightPx: (148 * 96) / 25.4 }],
]);

const LENGTH_TOKEN_RE = /^(0|\d+(?:\.\d+)?)(px|in|cm|mm|pt|pc)?$/i;
const UNIT_TO_PX = Object.freeze({
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  pt: 96 / 72,
  pc: 16,
});
const PLAYWRIGHT_MARGIN_UNITS = new Set(['px', 'in', 'cm', 'mm']);
const MARGIN_SIDES = Object.freeze(['top', 'right', 'bottom', 'left']);

const MARGIN_BOX_NAMES = new Set([
  'top-left-corner',
  'top-left',
  'top-center',
  'top-right',
  'top-right-corner',
  'bottom-left-corner',
  'bottom-left',
  'bottom-center',
  'bottom-right',
  'bottom-right-corner',
  'left-top',
  'left-middle',
  'left-bottom',
  'right-top',
  'right-middle',
  'right-bottom',
]);
const COUNTER_PAGE_RE = /\bcounter\s*\(\s*page\s*\)/i;

const DEFAULT_PAGE_NUMBER_BOX_CSS = `@bottom-center {
    content: counter(page);
    font: 10pt "Liberation Serif", "DejaVu Serif", Georgia, serif;
    color: #59636a;
  }`;

const PRINT_HARDENING_CSS = `
@media print {
  html, body {
    print-color-adjust: exact;
    -webkit-print-color-adjust: exact;
  }
  .display,
  figure,
  pre,
  blockquote {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  h1, h2, h3, h4, h5, h6 {
    break-after: avoid;
    page-break-after: avoid;
  }
  .display math,
  math[display="block"] {
    overflow: visible !important;
    max-width: 100%;
  }
  .display {
    overflow: visible !important;
  }
}`.trim();

const ALLOWED_SCHEMES = new Set(['about:', 'data:', 'blob:']);

const PATH_BROWSER_NAMES =
  process.platform === 'win32'
    ? ['chrome.exe', 'chromium.exe', 'msedge.exe']
    : [
        'google-chrome',
        'google-chrome-stable',
        'chromium',
        'chromium-browser',
        'chrome',
        'chrome-headless-shell',
      ];

export class PdfError extends Error {
  constructor(message, code = 'PDF_ERROR', cause = undefined) {
    super(message, cause ? { cause } : undefined);
    this.name = 'PdfError';
    this.code = code;
  }
}

/**
 * Validate and canonicalize a page format name (preventing CSS injection).
 * Returns null if omitted.
 */
export function normalizePageFormat(format) {
  if (format === undefined || format === null) return null;
  if (typeof format !== 'string') {
    throw new PdfError('Page format must be a string', 'INVALID_PAGE_FORMAT');
  }
  if (/[\u0000-\u001f\u007f]/.test(format)) {
    throw new PdfError('Page format must not contain control characters', 'INVALID_PAGE_FORMAT');
  }
  const trimmed = format.trim();
  if (trimmed.length === 0) {
    throw new PdfError('Page format cannot be empty', 'INVALID_PAGE_FORMAT');
  }
  const entry = PAGE_FORMATS.get(trimmed.toLowerCase());
  if (!entry) {
    const allowed = [...PAGE_FORMATS.values()].map((f) => f.name).join(', ');
    throw new PdfError(
      `Unsupported page format "${trimmed}". Expected one of: ${allowed}`,
      'INVALID_PAGE_FORMAT',
    );
  }
  return entry.name;
}

function parseLengthToken(value, label) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || value > 10_000) {
      throw new PdfError(
        `Invalid ${label}: expected a finite non-negative number (<= 10000)`,
        'INVALID_MARGIN',
      );
    }
    return { css: `${value}px`, playwright: `${value}px`, px: value };
  }
  if (typeof value !== 'string') {
    throw new PdfError(`Invalid ${label}: expected a length string or number`, 'INVALID_MARGIN');
  }
  const trimmed = value.trim();
  const match = LENGTH_TOKEN_RE.exec(trimmed);
  if (!match) {
    throw new PdfError(
      `Invalid ${label} "${trimmed}": expected a non-negative length with px, in, cm, mm, pt, or pc unit`,
      'INVALID_MARGIN',
    );
  }
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0) {
    throw new PdfError(`Invalid ${label} "${trimmed}"`, 'INVALID_MARGIN');
  }
  const rawUnit = match[2] ? match[2].toLowerCase() : null;
  if (rawUnit === null && num !== 0) {
    throw new PdfError(
      `Invalid ${label} "${trimmed}": non-zero lengths require a unit (px, in, cm, mm, pt, or pc)`,
      'INVALID_MARGIN',
    );
  }
  const unit = rawUnit ?? 'px';
  const px = num * UNIT_TO_PX[unit];
  if (!Number.isFinite(px) || px > 10_000) {
    throw new PdfError(`Invalid ${label} "${trimmed}": value is too large`, 'INVALID_MARGIN');
  }
  const css = num === 0 ? '0px' : `${match[1]}${unit}`;
  const playwright = PLAYWRIGHT_MARGIN_UNITS.has(unit) ? css : `${Number(px.toFixed(4))}px`;
  return { css, playwright, px };
}

/**
 * Validate and normalize page margins from either a CSS shorthand string
 * (1-4 values: "20mm", "20mm 15mm", ...) or a { top, right, bottom, left } object.
 * Strictly rejects any non-length syntax to prevent CSS injection.
 */
export function normalizeMargin(margin) {
  if (margin === undefined || margin === null) return null;

  if (typeof margin === 'string') {
    if (/[\u0000-\u001f\u007f]/.test(margin)) {
      throw new PdfError('Margin must not contain control characters', 'INVALID_MARGIN');
    }
    const trimmed = margin.trim();
    if (trimmed.length === 0) {
      throw new PdfError('Margin cannot be empty', 'INVALID_MARGIN');
    }
    const parts = trimmed.split(/\s+/);
    if (parts.length < 1 || parts.length > 4) {
      throw new PdfError(
        `Invalid margin "${trimmed}": expected 1 to 4 space-separated length values`,
        'INVALID_MARGIN',
      );
    }
    const parsed = parts.map((p, i) => parseLengthToken(p, `margin[${i}]`));
    let top;
    let right;
    let bottom;
    let left;
    if (parsed.length === 1) {
      top = right = bottom = left = parsed[0];
    } else if (parsed.length === 2) {
      top = bottom = parsed[0];
      right = left = parsed[1];
    } else if (parsed.length === 3) {
      top = parsed[0];
      right = left = parsed[1];
      bottom = parsed[2];
    } else {
      [top, right, bottom, left] = parsed;
    }
    return {
      top: top.css,
      right: right.css,
      bottom: bottom.css,
      left: left.css,
    };
  }

  if (typeof margin !== 'object' || Array.isArray(margin)) {
    throw new PdfError('Margin must be a CSS length string or { top, right, bottom, left } object', 'INVALID_MARGIN');
  }
  const proto = Object.getPrototypeOf(margin);
  if (proto !== null && proto !== Object.prototype) {
    throw new PdfError('Margin must be a plain object', 'INVALID_MARGIN');
  }

  const out = {};
  let count = 0;
  for (const key of Object.keys(margin)) {
    if (!MARGIN_SIDES.includes(key)) {
      throw new PdfError(`Unknown margin side "${key}"`, 'INVALID_MARGIN');
    }
    const value = margin[key];
    if (value === undefined || value === null) continue;
    out[key] = parseLengthToken(value, `margin.${key}`).css;
    count += 1;
  }
  return count > 0 ? out : null;
}

function toPlaywrightMargin(normMargin) {
  if (!normMargin) return undefined;
  const out = {};
  for (const side of MARGIN_SIDES) {
    if (normMargin[side] !== undefined) {
      out[side] = parseLengthToken(normMargin[side], `margin.${side}`).playwright;
    }
  }
  return out;
}

export function normalizeScale(scale) {
  if (scale === undefined || scale === null) return null;
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < 0.1 || scale > 2) {
    throw new PdfError('Scale must be a finite number between 0.1 and 2', 'INVALID_SCALE');
  }
  return scale;
}

function normalizeTimeout(timeoutMs) {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new PdfError('Timeout must be a positive finite number of milliseconds', 'INVALID_TIMEOUT');
  }
  return timeoutMs;
}

function isExecutableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function scanSystemPath() {
  const pathEnv = process.env.PATH;
  if (!pathEnv) return [];
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const candidates = [];
  for (const dir of dirs) {
    for (const name of PATH_BROWSER_NAMES) {
      candidates.push(path.join(dir, name));
    }
  }
  return candidates;
}

function scanPlaywrightCache() {
  const cacheDir =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    path.join(os.homedir(), '.cache', 'ms-playwright');
  let entries;
  try {
    entries = fs.readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const parseRevision = (name) => {
    const match = /-(\d+)$/.exec(name);
    return match ? Number(match[1]) : -1;
  };

  const candidates = [];
  const shellDirs = entries
    .filter((e) => e.isDirectory() && e.name.startsWith('chromium_headless_shell-'))
    .sort((a, b) => parseRevision(b.name) - parseRevision(a.name));
  for (const dir of shellDirs) {
    for (const rel of [
      path.join('chrome-headless-shell-linux64', 'chrome-headless-shell'),
      path.join('chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
      path.join('chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
      path.join('chrome-linux', 'headless_shell'),
    ]) {
      candidates.push(path.join(cacheDir, dir.name, rel));
    }
  }

  const chromiumDirs = entries
    .filter((e) => e.isDirectory() && e.name.startsWith('chromium-'))
    .sort((a, b) => parseRevision(b.name) - parseRevision(a.name));
  for (const dir of chromiumDirs) {
    for (const rel of [
      path.join('chrome-linux64', 'chrome'),
      path.join('chrome-linux', 'chrome'),
      path.join('chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
    ]) {
      candidates.push(path.join(cacheDir, dir.name, rel));
    }
  }

  return candidates;
}

/**
 * Find a local Chrome/Chromium executable without downloading anything.
 * Discovers executables from explicit path, environment variables, standard
 * install locations, PATH, and the Playwright browser cache (without hard-coded
 * revision numbers).
 */
export function findBrowserExecutable(explicitPath) {
  if (explicitPath !== undefined && explicitPath !== null && explicitPath !== '') {
    if (typeof explicitPath !== 'string') {
      throw new PdfError('Browser executable path must be a string', 'INVALID_BROWSER_PATH');
    }
    const resolved = path.resolve(explicitPath);
    if (!isExecutableFile(resolved)) {
      throw new PdfError(
        `Configured browser executable not found or not executable: ${resolved}`,
        'BROWSER_NOT_FOUND',
      );
    }
    return resolved;
  }

  for (const envName of BROWSER_ENV_VARS) {
    const val = process.env[envName];
    if (val && val.trim() !== '') {
      const resolved = path.resolve(val.trim());
      if (!isExecutableFile(resolved)) {
        throw new PdfError(
          `Browser executable from ${envName} not found or not executable: ${resolved}`,
          'BROWSER_NOT_FOUND',
        );
      }
      return resolved;
    }
  }

  const systemPaths =
    process.platform === 'win32'
      ? [
          path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(process.env.LocalAppData || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ]
      : [
          '/opt/google/chrome/chrome',
          '/usr/bin/google-chrome',
          '/usr/bin/google-chrome-stable',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/snap/bin/chromium',
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        ];

  const candidates = [...systemPaths, ...scanSystemPath(), ...scanPlaywrightCache()];
  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    if (isExecutableFile(candidate)) return candidate;
  }

  return null;
}

/**
 * Verify that renderDocument() produced a real HTML document rather than
 * echoing back raw TeX source or returning malformed output.
 */
export function assertRenderedHtml(html, source) {
  if (typeof html !== 'string' || html.trim().length === 0) {
    throw new PdfError(
      'renderDocument() returned empty or non-string output',
      'INVALID_DOCUMENT_HTML',
    );
  }

  const trimmedHtml = html.trim();
  if (typeof source === 'string') {
    const trimmedSource = source.trim();
    if (trimmedSource.length > 0 && trimmedHtml === trimmedSource) {
      throw new PdfError(
        'renderDocument() returned the raw TeX source unchanged; rebuild blatex.wasm with document rendering enabled',
        'INVALID_DOCUMENT_HTML',
      );
    }
  }

  if (/^\\(?:documentclass|begin\{document\}|section|title|author)\b/.test(trimmedHtml)) {
    throw new PdfError(
      'renderDocument() returned raw LaTeX instead of HTML; rebuild blatex.wasm with document rendering enabled',
      'INVALID_DOCUMENT_HTML',
    );
  }

  if (!/<html\b/i.test(trimmedHtml) && !/<!doctype\s+html\b/i.test(trimmedHtml)) {
    throw new PdfError(
      'renderDocument() output is missing an HTML document root (<!doctype html> / <html>)',
      'INVALID_DOCUMENT_HTML',
    );
  }

  if (!/<body\b/i.test(trimmedHtml)) {
    throw new PdfError(
      'renderDocument() output is missing a <body> element',
      'INVALID_DOCUMENT_HTML',
    );
  }

  return html;
}

/**
 * Check whether a buffer looks like a real PDF file (%PDF- header and %%EOF trailer).
 */
export function isPdfBuffer(value) {
  if (!(value instanceof Uint8Array) || value.byteLength < 64) return false;
  const head = Buffer.from(value.buffer, value.byteOffset, Math.min(8, value.byteLength)).toString('ascii');
  if (!head.startsWith('%PDF-')) return false;
  const tailLen = Math.min(1024, value.byteLength);
  const tail = Buffer.from(
    value.buffer,
    value.byteOffset + value.byteLength - tailLen,
    tailLen,
  ).toString('ascii');
  return tail.includes('%%EOF');
}

function extractStyleText(html) {
  return extractStyleBlocks(html)
    .map((block) => block.css)
    .join('\n');
}

function formatMarginDecls(normMargin) {
  if (!normMargin) return [];
  const allPresent = MARGIN_SIDES.every((s) => normMargin[s] !== undefined);
  if (allPresent) {
    return [`margin: ${normMargin.top} ${normMargin.right} ${normMargin.bottom} ${normMargin.left};`];
  }
  const decls = [];
  for (const side of MARGIN_SIDES) {
    if (normMargin[side] !== undefined) {
      decls.push(`margin-${side}: ${normMargin[side]};`);
    }
  }
  return decls;
}

function findCounterPageBoxes(styleText) {
  const boxes = new Set();
  const len = styleText.length;
  let i = 0;

  while (i < len) {
    const ch = styleText.charCodeAt(i);
    if (ch === 0x2f && styleText.charCodeAt(i + 1) === 0x2a) {
      const end = styleText.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (ch === 0x22 || ch === 0x27) {
      const q = ch;
      i++;
      while (i < len) {
        const c = styleText.charCodeAt(i);
        if (c === 0x5c) i += 2;
        else if (c === q) {
          i++;
          break;
        } else i++;
      }
      continue;
    }
    if (ch === 0x40) {
      // '@'
      let j = i + 1;
      while (j < len) {
        const c = styleText.charCodeAt(j);
        if (
          (c >= 0x41 && c <= 0x5a) ||
          (c >= 0x61 && c <= 0x7a) ||
          c === 0x2d
        ) {
          j++;
        } else {
          break;
        }
      }
      const boxName = styleText.slice(i + 1, j).toLowerCase();
      if (MARGIN_BOX_NAMES.has(boxName)) {
        while (j < len) {
          const c = styleText.charCodeAt(j);
          if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c) {
            j++;
          } else if (c === 0x2f && styleText.charCodeAt(j + 1) === 0x2a) {
            const end = styleText.indexOf('*/', j + 2);
            if (end === -1) return boxes;
            j = end + 2;
          } else {
            break;
          }
        }
        if (j < len && styleText.charCodeAt(j) === 0x7b) {
          let k = j + 1;
          let quote = 0;
          let closeIdx = -1;
          while (k < len) {
            const c = styleText.charCodeAt(k);
            if (quote !== 0) {
              if (c === 0x5c) k++;
              else if (c === quote) quote = 0;
            } else if (c === 0x2f && styleText.charCodeAt(k + 1) === 0x2a) {
              const end = styleText.indexOf('*/', k + 2);
              if (end === -1) return boxes;
              k = end + 1;
            } else if (c === 0x22 || c === 0x27) {
              quote = c;
            } else if (c === 0x7d) {
              closeIdx = k;
              break;
            }
            k++;
          }
          if (closeIdx === -1) break;
          if (COUNTER_PAGE_RE.test(styleText.slice(j + 1, closeIdx))) {
            boxes.add(boxName);
          }
          i = closeIdx + 1;
          continue;
        }
      }
    }
    i++;
  }

  return boxes;
}

/**
 * Inject a strict script/network-blocking CSP, embedded STIX Two Math font
 * (if not already present), validated @page overrides (size, margin, page
 * numbers), and anti-clipping print CSS into an HTML document string.
 */
export function prepareHtmlForPdf(html, options = {}) {
  if (typeof html !== 'string' || html.length === 0) {
    throw new PdfError('HTML input must be a non-empty string', 'INVALID_DOCUMENT_HTML');
  }
  const {
    pageNumbers = true,
    format,
    margin,
    embedFont = true,
  } = options;

  const normFormat = normalizePageFormat(format);
  const normMargin = normalizeMargin(margin);

  const fontHtml = embedFont ? embedMathFont(html) : html;
  const styleText = extractStyleText(fontHtml);
  const hasPageRule = /@page\b/i.test(styleText);
  const counterBoxes = findCounterPageBoxes(styleText);
  const hasCounterPage = counterBoxes.size > 0 || /counter\s*\(\s*page\s*\)/i.test(styleText);

  const pageDecls = [];
  if (!hasPageRule) {
    pageDecls.push(`size: ${normFormat ?? DEFAULT_PAGE_FORMAT};`);
    if (normMargin) {
      pageDecls.push(...formatMarginDecls(normMargin));
      const defaults = { top: '22mm', right: '21mm', bottom: '23mm', left: '21mm' };
      const allPresent = MARGIN_SIDES.every((s) => normMargin[s] !== undefined);
      if (!allPresent) {
        const merged = MARGIN_SIDES.map((s) => normMargin[s] ?? defaults[s]);
        pageDecls.length = 1;
        pageDecls.push(`margin: ${merged.join(' ')};`);
      }
    } else {
      pageDecls.push(`margin: ${DEFAULT_MARGIN_CSS};`);
    }
    if (pageNumbers) {
      pageDecls.push(DEFAULT_PAGE_NUMBER_BOX_CSS);
    }
  } else {
    if (normFormat) {
      pageDecls.push(`size: ${normFormat};`);
    }
    if (normMargin) {
      pageDecls.push(...formatMarginDecls(normMargin));
    }
    if (pageNumbers === false) {
      // Always suppress @bottom-center (used by src/article.css) and any other
      // margin box that references counter(page).
      const toSuppress = new Set(['bottom-center', ...counterBoxes]);
      for (const box of toSuppress) {
        pageDecls.push(`@${box} { content: none; }`);
      }
    } else if (pageNumbers && !hasCounterPage) {
      pageDecls.push(DEFAULT_PAGE_NUMBER_BOX_CSS);
    }
  }

  const cssParts = [];
  if (pageDecls.length > 0) {
    cssParts.push(`@page {\n  ${pageDecls.join('\n  ')}\n}`);
  }
  cssParts.push(PRINT_HARDENING_CSS);

  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${DEFAULT_CSP}">`;
  const styleTag = `<style data-blatex-pdf="print">\n${cssParts.join('\n\n')}\n</style>`;

  let out = fontHtml;
  const bounds = findHtmlTagBounds(out);
  if (bounds.headOpen) {
    const insertCspAt = bounds.headOpen.end;
    out = out.slice(0, insertCspAt) + cspTag + out.slice(insertCspAt);
    if (bounds.headClose && bounds.headClose.start >= bounds.headOpen.end) {
      const insertStyleAt = bounds.headClose.start + cspTag.length;
      out = out.slice(0, insertStyleAt) + styleTag + out.slice(insertStyleAt);
    } else if (bounds.bodyOpen && bounds.bodyOpen.start >= bounds.headOpen.end) {
      const insertStyleAt = bounds.bodyOpen.start + cspTag.length;
      out = out.slice(0, insertStyleAt) + styleTag + out.slice(insertStyleAt);
    } else {
      const insertStyleAt = insertCspAt + cspTag.length;
      out = out.slice(0, insertStyleAt) + styleTag + out.slice(insertStyleAt);
    }
    return out;
  }

  if (bounds.htmlOpen) {
    const insertAt = bounds.htmlOpen.end;
    return out.slice(0, insertAt) + `<head>${cspTag}${styleTag}</head>` + out.slice(insertAt);
  }

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${cspTag}${styleTag}</head><body>${out}</body></html>`;
}

function getPlaywrightVersion() {
  try {
    return require('playwright-core/package.json').version || null;
  } catch {
    return null;
  }
}

async function loadPlaywright() {
  try {
    return await import('playwright-core');
  } catch (cause) {
    throw new PdfError(
      'PDF export requires optional dependency "playwright-core", which could not be loaded',
      'PLAYWRIGHT_NOT_FOUND',
      cause,
    );
  }
}

async function loadDefaultRenderDocument() {
  const mod = await import('../index.mjs');
  if (typeof mod.renderDocument !== 'function') {
    throw new PdfError('Engine module does not export renderDocument()', 'INVALID_ENGINE');
  }
  return mod.renderDocument;
}

function isBlockedUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return !ALLOWED_SCHEMES.has(parsed.protocol);
  } catch {
    return true;
  }
}

function buildLaunchArgs(extraArgs = []) {
  const set = new Set(DEFAULT_LAUNCH_ARGS);
  if (process.env.BLATEX_NO_SANDBOX === '1') {
    set.add('--no-sandbox');
    set.add('--disable-setuid-sandbox');
  }
  for (const arg of extraArgs) {
    if (typeof arg === 'string' && arg.length > 0) set.add(arg);
  }
  return [...set];
}

function computeExplicitPageSpec(normFormat, normMargin, preferCSSPageSize) {
  const formatEntry = normFormat ? PAGE_FORMATS.get(normFormat.toLowerCase()) : null;
  const fallbackFormat = PAGE_FORMATS.get(preferCSSPageSize ? 'a4' : 'letter');
  const formatDims = formatEntry ?? fallbackFormat;

  const parseSide = (val, fallbackPx) =>
    val !== undefined ? parseLengthToken(val, 'margin').px : fallbackPx;

  const fallbackMargins = preferCSSPageSize
    ? DEFAULT_MARGINS_PX
    : { top: 0, right: 0, bottom: 0, left: 0 };

  return {
    preferCSSPageSize,
    explicitWidthPx: formatEntry ? formatEntry.widthPx : null,
    explicitHeightPx: formatEntry ? formatEntry.heightPx : null,
    defaultWidthPx: formatDims.widthPx,
    defaultHeightPx: formatDims.heightPx,
    explicitMarginsPx: normMargin
      ? {
          top: normMargin.top !== undefined ? parseLengthToken(normMargin.top, 'margin.top').px : null,
          right: normMargin.right !== undefined ? parseLengthToken(normMargin.right, 'margin.right').px : null,
          bottom: normMargin.bottom !== undefined ? parseLengthToken(normMargin.bottom, 'margin.bottom').px : null,
          left: normMargin.left !== undefined ? parseLengthToken(normMargin.left, 'margin.left').px : null,
        }
      : null,
    defaultMarginsPx: {
      top: parseSide(normMargin?.top, fallbackMargins.top),
      right: parseSide(normMargin?.right, fallbackMargins.right),
      bottom: parseSide(normMargin?.bottom, fallbackMargins.bottom),
      left: parseSide(normMargin?.left, fallbackMargins.left),
    },
    formats: Object.fromEntries(
      [...PAGE_FORMATS.entries()].map(([k, v]) => [k, { w: v.widthPx, h: v.heightPx }]),
    ),
  };
}

/**
 * Create a reusable warm browser PDF renderer.
 * Call close() when finished (also supports `await using`).
 */
export function createPdfRenderer(options = {}) {
  const {
    executablePath: explicitExecutablePath,
    launchArgs = [],
    renderDocument: customRenderDocument,
    timeoutMs = 30_000,
    preferCSSPageSize = true,
    printBackground = true,
    pageNumbers = true,
    format,
    margin,
    scale,
    headless = true,
    chromiumSandbox,
  } = options;

  const baseTimeoutMs = normalizeTimeout(timeoutMs);
  const baseFormat = normalizePageFormat(format);
  const baseMargin = normalizeMargin(margin);
  const baseScale = normalizeScale(scale);

  let browser = null;
  let launchPromise = null;
  let closed = false;
  let resolvedExecutablePath = null;
  let launchDurationMs = null;
  let browserVersion = null;
  let playwrightVersion = null;
  let renderDocumentFn = customRenderDocument ?? null;

  async function ensureLaunched() {
    if (closed) {
      throw new PdfError('PDF renderer has been closed', 'RENDERER_CLOSED');
    }
    if (browser && browser.isConnected()) return browser;
    if (launchPromise) return launchPromise;

    const pending = (async () => {
      const execPath = findBrowserExecutable(explicitExecutablePath);
      if (!execPath) {
        throw new PdfError(
          'No Chrome/Chromium executable found for PDF export. Set BLATEX_CHROME or pass executablePath.',
          'BROWSER_NOT_FOUND',
        );
      }
      const pw = await loadPlaywright();
      playwrightVersion = getPlaywrightVersion();

      const launchOptions = {
        executablePath: execPath,
        headless,
        args: buildLaunchArgs(launchArgs),
        timeout: baseTimeoutMs,
      };
      if (typeof chromiumSandbox === 'boolean') {
        launchOptions.chromiumSandbox = chromiumSandbox;
      } else {
        launchOptions.chromiumSandbox = process.env.BLATEX_NO_SANDBOX !== '1';
      }

      const t0 = performance.now();
      const launched = await pw.chromium.launch(launchOptions);
      if (closed) {
        await launched.close().catch(() => {});
        throw new PdfError('PDF renderer has been closed', 'RENDERER_CLOSED');
      }
      launchDurationMs = performance.now() - t0;
      resolvedExecutablePath = execPath;
      browserVersion = launched.version();
      browser = launched;
      launched.once('disconnected', () => {
        if (browser === launched) browser = null;
        if (launchPromise === pending) launchPromise = null;
      });
      return launched;
    })()
      .catch((err) => {
        if (err instanceof PdfError) throw err;
        throw new PdfError(
          `Failed to launch browser for PDF export: ${err?.message ?? String(err)}`,
          'BROWSER_LAUNCH_FAILED',
          err,
        );
      })
      .finally(() => {
        if (launchPromise === pending) launchPromise = null;
      });

    launchPromise = pending;
    return pending;
  }

  async function measurePrintableBox(page, spec, effScale) {
    return page.evaluate((s) => {
      const MAX_PX = 10_000;
      const UNIT = { px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16 };
      function toPx(tok) {
        const m = /^(0|\d+(?:\.\d+)?)(px|in|cm|mm|pt|pc)?$/i.exec(tok.trim());
        if (!m) return null;
        const n = Number(m[1]);
        const u = m[2] ? m[2].toLowerCase() : 'px';
        if (!Number.isFinite(n) || n < 0) return null;
        return Math.min(n * UNIT[u], MAX_PX);
      }

      let widthPx = s.defaultWidthPx;
      let heightPx = s.defaultHeightPx;
      let mTop = s.defaultMarginsPx.top;
      let mRight = s.defaultMarginsPx.right;
      let mBottom = s.defaultMarginsPx.bottom;
      let mLeft = s.defaultMarginsPx.left;

      if (s.preferCSSPageSize) {
        const pageRules = [];
        for (const sheet of document.styleSheets) {
          let rules;
          try {
            rules = sheet.cssRules;
          } catch {
            continue;
          }
          if (!rules) continue;
          for (const rule of rules) {
            if (rule.type === 6 /* CSSRule.PAGE_RULE */) {
              pageRules.push(rule);
            }
          }
        }

        for (const rule of pageRules) {
          const sizeVal = rule.style.getPropertyValue('size').trim();
          if (sizeVal) {
            const parts = sizeVal.toLowerCase().split(/\s+/);
            let w = null;
            let h = null;
            let orientation = null;
            for (const p of parts) {
              if (p === 'landscape' || p === 'portrait') {
                orientation = p;
              } else if (s.formats[p]) {
                w = s.formats[p].w;
                h = s.formats[p].h;
              } else {
                const len = toPx(p);
                if (len !== null) {
                  if (w === null) w = len;
                  else h = len;
                }
              }
            }
            if (w !== null) {
              if (h === null) h = w;
              if (orientation === 'landscape' && w < h) [w, h] = [h, w];
              if (orientation === 'portrait' && w > h) [w, h] = [h, w];
              widthPx = w;
              heightPx = h;
            }
          }

          const marginShorthand = rule.style.getPropertyValue('margin').trim();
          if (marginShorthand) {
            const parts = marginShorthand.split(/\s+/).map(toPx);
            if (parts.every((p) => p !== null)) {
              if (parts.length === 1) [mTop, mRight, mBottom, mLeft] = [parts[0], parts[0], parts[0], parts[0]];
              else if (parts.length === 2) [mTop, mRight, mBottom, mLeft] = [parts[0], parts[1], parts[0], parts[1]];
              else if (parts.length === 3) [mTop, mRight, mBottom, mLeft] = [parts[0], parts[1], parts[2], parts[1]];
              else if (parts.length === 4) [mTop, mRight, mBottom, mLeft] = parts;
            }
          }
          const t = toPx(rule.style.getPropertyValue('margin-top'));
          const r = toPx(rule.style.getPropertyValue('margin-right'));
          const b = toPx(rule.style.getPropertyValue('margin-bottom'));
          const l = toPx(rule.style.getPropertyValue('margin-left'));
          if (t !== null) mTop = t;
          if (r !== null) mRight = r;
          if (b !== null) mBottom = b;
          if (l !== null) mLeft = l;
        }
      }

      if (s.explicitWidthPx !== null) {
        widthPx = s.explicitWidthPx;
        heightPx = s.explicitHeightPx;
      }
      if (s.explicitMarginsPx) {
        if (s.explicitMarginsPx.top !== null) mTop = s.explicitMarginsPx.top;
        if (s.explicitMarginsPx.right !== null) mRight = s.explicitMarginsPx.right;
        if (s.explicitMarginsPx.bottom !== null) mBottom = s.explicitMarginsPx.bottom;
        if (s.explicitMarginsPx.left !== null) mLeft = s.explicitMarginsPx.left;
      }

      widthPx = Math.min(MAX_PX, Math.max(100, widthPx));
      heightPx = Math.min(MAX_PX, Math.max(100, heightPx));
      mTop = Math.min(MAX_PX, Math.max(0, mTop));
      mRight = Math.min(MAX_PX, Math.max(0, mRight));
      mBottom = Math.min(MAX_PX, Math.max(0, mBottom));
      mLeft = Math.min(MAX_PX, Math.max(0, mLeft));

      return {
        pageWidthPx: widthPx,
        pageHeightPx: heightPx,
        printableWidthPx: Math.min(MAX_PX, Math.max(100, widthPx - mLeft - mRight)),
        printableHeightPx: Math.min(MAX_PX, Math.max(100, heightPx - mTop - mBottom)),
      };
    }, spec).then((box) => {
      const s = effScale ?? 1;
      return {
        ...box,
        layoutWidthPx: Math.min(10_000, Math.max(100, Math.floor(box.printableWidthPx / s))),
        layoutHeightPx: Math.min(10_000, Math.max(100, Math.floor(box.printableHeightPx / s))),
      };
    });
  }

  async function fitWideEquations(page) {
    return page.evaluate(async () => {
      if (document.fonts && typeof document.fonts.ready?.then === 'function') {
        await document.fonts.ready;
      }
      // Force layout flush at the exact print viewport width before measuring.
      void document.body.getBoundingClientRect();

      function measureMathExtent(mathEl) {
        const mRect = mathEl.getBoundingClientRect();
        let minLeft = Infinity;
        let maxRight = -Infinity;
        try {
          const range = document.createRange();
          range.selectNodeContents(mathEl);
          const rRect = range.getBoundingClientRect();
          if (rRect.width > 0) {
            minLeft = Math.min(minLeft, rRect.left);
            maxRight = Math.max(maxRight, rRect.right);
          }
        } catch {
          // ignore range errors on detached/empty elements
        }
        const descendants = mathEl.querySelectorAll('*');
        if (descendants.length <= 2000) {
          for (const child of descendants) {
            const cRect = child.getBoundingClientRect();
            if (cRect.width > 0) {
              minLeft = Math.min(minLeft, cRect.left);
              maxRight = Math.max(maxRight, cRect.right);
            }
          }
        }
        if (!Number.isFinite(minLeft) || !Number.isFinite(maxRight)) {
          minLeft = mRect.left;
          maxRight = mRect.right;
        }
        const visualWidth = Math.max(0, maxRight - minLeft);
        const scrollW = mathEl.scrollWidth || 0;
        // Only treat scrollWidth as content width when it actually overflows the box;
        // otherwise a grid-stretched <math> box reports the track width even after shrinking.
        const overflowingScrollW = scrollW > mRect.width + 1 ? scrollW : 0;
        return {
          left: minLeft,
          right: maxRight,
          width: Math.max(visualWidth, overflowingScrollW),
        };
      }

      const adjustments = [];
      const candidates = document.querySelectorAll('.display math, math[display="block"]');
      for (const mathEl of candidates) {
        const container = mathEl.closest('.display') || mathEl.parentElement || document.body;
        const containerStyle = window.getComputedStyle(container);
        const containerRect = container.getBoundingClientRect();
        const mathStyle = window.getComputedStyle(mathEl);

        const padL = parseFloat(containerStyle.paddingLeft) || 0;
        const padR = parseFloat(containerStyle.paddingRight) || 0;
        let trackLeft = containerRect.left + padL;
        let trackRight = containerRect.right - padR;

        if (container.classList?.contains('display') && container.classList.contains('numbered')) {
          const cols = containerStyle.gridTemplateColumns.trim().split(/\s+/).map(parseFloat);
          const colGap = parseFloat(containerStyle.columnGap) || 0;
          const eqnumEl = container.querySelector('.eqnum');
          if (cols.length >= 3 && cols.every((c) => Number.isFinite(c) && c >= 0)) {
            const leftGutter = cols[0] + colGap;
            let rightGutter = cols[2] + colGap;
            if (eqnumEl) {
              const eqRect = eqnumEl.getBoundingClientRect();
              const eqNatural = Math.max(eqnumEl.scrollWidth || 0, eqRect.width || 0);
              // Guarantee breathing room between equation end and equation number.
              rightGutter = Math.max(rightGutter, eqNatural + colGap + 6);
            }
            const symGutter = Math.max(leftGutter, rightGutter);
            trackLeft = containerRect.left + padL + symGutter;
            trackRight = containerRect.right - padR - symGutter;
          } else if (eqnumEl) {
            const eqRect = eqnumEl.getBoundingClientRect();
            const eqNatural = Math.max(eqnumEl.scrollWidth || 0, eqRect.width || 0);
            trackRight = Math.min(trackRight, eqRect.left - 6);
            trackRight = Math.min(trackRight, containerRect.right - padR - eqNatural - 6);
          }
        }

        const availWidth = trackRight - trackLeft;
        if (!(availWidth > 0)) continue;

        const mathPadL = parseFloat(mathStyle.paddingLeft) || 0;
        const mathPadR = parseFloat(mathStyle.paddingRight) || 0;
        const safeAvailWidth = Math.max(10, availWidth - mathPadL - mathPadR);

        const initial = measureMathExtent(mathEl);
        const overflows =
          initial.width > availWidth + 0.5 ||
          initial.right > trackRight + 0.5 ||
          initial.left < trackLeft - 0.5;
        if (!overflows) continue;

        const baseFontPx = parseFloat(mathStyle.fontSize) || 14;
        const targetWidth = safeAvailWidth * 0.96;

        // First try font-size reduction so MathML stays crisp vector typography.
        let currentFontPx = baseFontPx;
        let current = initial;
        for (let pass = 0; pass < 3; pass++) {
          const ratio = Math.min(1, targetWidth / current.width);
          const nextFontPx = Math.max(3, currentFontPx * ratio);
          if (Math.abs(nextFontPx - currentFontPx) < 0.05) break;
          currentFontPx = nextFontPx;
          mathEl.style.fontSize = `${currentFontPx.toFixed(3)}px`;
          void mathEl.getBoundingClientRect();
          current = measureMathExtent(mathEl);
          if (
            current.width <= availWidth - 0.5 &&
            current.right <= trackRight - 0.5 &&
            current.left >= trackLeft + 0.5
          ) {
            break;
          }
        }

        // If still wider (e.g., Chromium font-size floor or intrinsic spacing),
        // center as a max-content box and scale symmetrically inside the track.
        let appliedScale = currentFontPx / baseFontPx;
        if (
          current.width > availWidth - 0.5 ||
          current.right > trackRight - 0.5 ||
          current.left < trackLeft + 0.5
        ) {
          mathEl.style.display = 'inline-block';
          mathEl.style.width = 'max-content';
          mathEl.style.maxWidth = 'none';
          mathEl.style.justifySelf = 'center';
          mathEl.style.transformOrigin = 'center center';
          mathEl.style.transform = '';
          void mathEl.getBoundingClientRect();
          const unscaled = measureMathExtent(mathEl);
          const extraScale = Math.min(1, (availWidth * 0.96) / Math.max(1, unscaled.width));
          mathEl.style.transform = `scale(${extraScale.toFixed(4)})`;
          void mathEl.getBoundingClientRect();
          current = measureMathExtent(mathEl);
          appliedScale = extraScale * (currentFontPx / baseFontPx);
        }

        adjustments.push({
          beforeWidth: initial.width,
          availWidth,
          afterWidth: current.width,
          afterLeft: current.left,
          afterRight: current.right,
          trackLeft,
          trackRight,
          scale: appliedScale,
          clipped:
            current.left < trackLeft - 1 ||
            current.right > trackRight + 1 ||
            current.width > availWidth + 1,
        });
      }
      return adjustments;
    });
  }

  async function renderHtmlToPdf(html, renderOptions = {}) {
    if (closed) {
      throw new PdfError('PDF renderer has been closed', 'RENDERER_CLOSED');
    }

    const effPageNumbers = renderOptions.pageNumbers ?? pageNumbers;
    const effPreferCSSPageSize = renderOptions.preferCSSPageSize ?? preferCSSPageSize;
    const effPrintBackground = renderOptions.printBackground ?? printBackground;
    const effTimeout = normalizeTimeout(renderOptions.timeoutMs ?? baseTimeoutMs);
    const effFormat =
      renderOptions.format !== undefined ? normalizePageFormat(renderOptions.format) : baseFormat;
    const effMargin =
      renderOptions.margin !== undefined ? normalizeMargin(renderOptions.margin) : baseMargin;
    const effScale =
      renderOptions.scale !== undefined ? normalizeScale(renderOptions.scale) : baseScale;

    const preparedHtml = prepareHtmlForPdf(html, {
      pageNumbers: effPageNumbers,
      format: effFormat,
      margin: effMargin,
      embedFont: renderOptions.embedFont ?? true,
    });
    let context;
    let activeBrowser = null;
    let timer = null;
    let timedOut = false;

    const closeContextWithGrace = async (ctx, active) => {
      if (!ctx) return;
      let graceTimer = null;
      try {
        await Promise.race([
          ctx.close().catch(() => {}),
          new Promise((_, reject) => {
            graceTimer = setTimeout(() => reject(new Error('context close timed out')), 2000);
            graceTimer.unref?.();
          }),
        ]);
      } catch {
        if (active) {
          await active.close().catch(() => {});
        }
      } finally {
        if (graceTimer) clearTimeout(graceTimer);
      }
    };

    const work = (async () => {
      activeBrowser = await ensureLaunched();
      if (timedOut) return null;

      context = await activeBrowser.newContext({
        javaScriptEnabled: false,
        offline: true,
        serviceWorkers: 'block',
        bypassCSP: false,
      });
      if (timedOut) return null;

      const page = await context.newPage();
      page.setDefaultTimeout(effTimeout);

      await page.route('**/*', (route) => {
        if (isBlockedUrl(route.request().url())) {
          return route.abort('blockedbyclient');
        }
        return route.continue();
      });

      await page.setContent(preparedHtml, {
        waitUntil: 'load',
        timeout: effTimeout,
      });
      await page.emulateMedia({ media: 'print' });

      // Size viewport to actual printable width BEFORE measuring wide equations.
      const pageSpec = computeExplicitPageSpec(effFormat, effMargin, effPreferCSSPageSize);
      const box = await measurePrintableBox(page, pageSpec, effScale);
      await page.setViewportSize({
        width: box.layoutWidthPx,
        height: box.layoutHeightPx,
      });

      await fitWideEquations(page);

      const pdfOptions = {
        preferCSSPageSize: effPreferCSSPageSize,
        printBackground: effPrintBackground,
        displayHeaderFooter: false,
      };
      if (!effPreferCSSPageSize) {
        if (effFormat) pdfOptions.format = effFormat;
        if (effMargin) pdfOptions.margin = toPlaywrightMargin(effMargin);
      }
      if (effScale !== null) pdfOptions.scale = effScale;

      const bytes = await page.pdf(pdfOptions);
      const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
      if (!isPdfBuffer(buffer)) {
        throw new PdfError('Browser returned invalid PDF data', 'INVALID_PDF_OUTPUT');
      }
      return buffer;
    })();
    // Prevent unhandled rejections if the timeout promise wins the race.
    work.catch(() => {});

    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new PdfError(`PDF rendering timed out after ${effTimeout}ms`, 'PDF_TIMEOUT'));
      }, effTimeout);
      timer.unref?.();
    });

    try {
      return await Promise.race([work, deadline]);
    } catch (err) {
      if (err instanceof PdfError) throw err;
      throw new PdfError(
        `Failed to print HTML to PDF: ${err?.message ?? String(err)}`,
        'PDF_PRINT_FAILED',
        err,
      );
    } finally {
      if (timer) clearTimeout(timer);
      await closeContextWithGrace(context, activeBrowser);
    }
  }

  async function renderTexToPdf(source, renderOptions = {}) {
    if (closed) {
      throw new PdfError('PDF renderer has been closed', 'RENDERER_CLOSED');
    }
    if (typeof source !== 'string') {
      throw new PdfError('TeX source must be a string', 'INVALID_INPUT');
    }
    if (!renderDocumentFn) {
      renderDocumentFn = await loadDefaultRenderDocument();
    }
    const html = assertRenderedHtml(renderDocumentFn(source), source);
    return renderHtmlToPdf(html, renderOptions);
  }

  function browserInfo() {
    return {
      executablePath: resolvedExecutablePath,
      browserVersion,
      playwrightVersion,
      launchDurationMs,
      connected: Boolean(browser?.isConnected()),
      closed,
    };
  }

  async function close() {
    if (closed) return;
    closed = true;
    const pending = launchPromise;
    launchPromise = null;
    const active = browser ?? (await pending?.catch(() => null));
    browser = null;
    if (active) {
      await active.close().catch(() => {});
    }
  }

  return Object.freeze({
    ensureLaunched,
    renderHtmlToPdf,
    renderTexToPdf,
    browserInfo,
    close,
    [Symbol.asyncDispose]: close,
  });
}

/**
 * One-shot async render of LaTeX article source to PDF bytes.
 * Launches a local browser, renders in an isolated page, and always closes the browser.
 */
export async function renderPdf(source, options = {}) {
  const renderer = createPdfRenderer(options);
  try {
    return await renderer.renderTexToPdf(source, options);
  } finally {
    await renderer.close();
  }
}
