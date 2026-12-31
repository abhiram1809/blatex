import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOMParser as XmlDOMParser } from '@xmldom/xmldom';
import { chromium } from 'playwright-core';

import blatex, {
  ParseError,
  VERSION,
  createEngine,
  renderToString,
  renderDocument,
} from '../index.mjs';
import { findBrowserExecutable } from '../lib/pdf.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const WASM_PATH = path.join(ROOT, 'dist', 'blatex.wasm');
const WASM_BYTES = fs.readFileSync(WASM_PATH);
const CHROME_PATH = findBrowserExecutable();
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';
const encoder = new TextEncoder();

const UNICODE_MACRO_REPROS = [
  String.raw`-\newcommand{\R}{R}𝛼\frac<👩‍💻\bigga\operatorname%`,
  String.raw`\newcommand{\R}{R}_👩‍💻\prime\sinh>\tag🌳\n\frac\text`,
];

function parseStrictXml(xml) {
  const errors = [];
  const doc = new XmlDOMParser({
    onError: (level, msg) => {
      if (level !== 'warning') errors.push(`${level}: ${msg}`);
    },
  }).parseFromString(xml, 'application/xml');
  assert.equal(errors.length, 0, `XML parse errors for ${xml.slice(0, 120)}: ${errors.join('; ')}`);
  return doc;
}

function assertValidMathXml(xml, label = 'output') {
  assert.equal(typeof xml, 'string', `${label}: expected string`);
  assert.ok(xml.startsWith('<math '), `${label}: must start with <math `);
  assert.ok(xml.endsWith('</math>'), `${label}: must end with </math>`);
  const doc = parseStrictXml(xml);
  const root = doc.documentElement;
  assert.equal(root.localName, 'math', `${label}: root must be <math>`);
  assert.equal(root.getAttribute('xmlns'), MATHML_NS, `${label}: missing MathML namespace`);
  assert.equal(doc.getElementsByTagName('script').length, 0, `${label}: must not contain <script>`);
  return doc;
}

function extractAnnotationText(xml) {
  const doc = parseStrictXml(xml);
  const anns = doc.getElementsByTagName('annotation');
  assert.equal(anns.length, 1, 'expected exactly one <annotation>');
  assert.equal(anns[0].getAttribute('encoding'), 'application/x-tex');
  return anns[0].textContent;
}

function assertBoundedParseError(err, source) {
  assert.ok(err instanceof ParseError, `expected ParseError, got ${err?.constructor?.name}: ${err?.message}`);
  assert.ok(err instanceof SyntaxError);
  assert.equal(err.name, 'ParseError');
  const srcBytes = encoder.encode(source);
  assert.ok(Number.isInteger(err.offset), 'offset must be integer');
  assert.ok(err.offset >= 0 && err.offset <= srcBytes.length, `offset ${err.offset} out of [0, ${srcBytes.length}]`);
  if (err.offset < srcBytes.length) {
    assert.notEqual(
      srcBytes[err.offset] & 0xc0,
      0x80,
      `offset ${err.offset} lands on UTF-8 continuation byte 0x${srcBytes[err.offset].toString(16)}`,
    );
  }
  assert.ok(Number.isInteger(err.position), 'position must be integer');
  assert.ok(err.position >= 0 && err.position <= source.length, `position ${err.position} out of [0, ${source.length}]`);
  assert.ok(Number.isInteger(err.line) && err.line >= 1, `invalid line ${err.line}`);
  assert.ok(Number.isInteger(err.column) && err.column >= 1, `invalid column ${err.column}`);
  assert.equal(typeof err.approximate, 'boolean', 'approximate must be boolean');
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('ParseError and Unicode/macro location handling', () => {
  test('does not throw TypeError on Unicode macro repros and stays bounded', () => {
    for (const src of UNICODE_MACRO_REPROS) {
      let caught = null;
      try {
        renderToString(src);
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, `expected ParseError for ${src}`);
      assertBoundedParseError(caught, src);
      assert.equal(caught.approximate, true);
      assert.match(caught.message, /\(approx\.\)/);
    }
  });

  test('computes exact UTF-8 byte offset, UTF-16 position, line, and column', () => {
    // 'a𝛼\n€b\r\n👩‍💻x'
    const src = 'a𝛼\n€b\r\n👩‍💻x';
    // At 'x':
    // line 1: 'a' (1B, 1u16) + '𝛼' (4B, 2u16) + '\n' (1B, 1u16) = 6B, 4u16
    // line 2: '€' (3B, 1u16) + 'b' (1B, 1u16) + '\r\n' (2B, 2u16) = 6B, 4u16
    // line 3: '👩‍💻' (11B, 5u16, 3 code points) -> 'x' is at 23B, 13u16, line 3, col 4
    const err = new ParseError('boom', src, 23);
    assert.equal(err.offset, 23);
    assert.equal(err.position, 13);
    assert.equal(err.line, 3);
    assert.equal(err.column, 4);
    assert.equal(err.approximate, false);
    assert.equal(err.message, 'boom at line 3, column 4');
  });

  test('clamps and snaps out-of-bounds and mid-codepoint offsets', () => {
    const src = '𝛼👩‍💻';
    // 𝛼 = 0..3, 👩 = 4..7, ZWJ = 8..10, 💻 = 11..14 (total 15 bytes)
    const midAlpha = new ParseError('err', src, 2);
    assert.equal(midAlpha.offset, 0);
    assert.equal(midAlpha.position, 0);
    assert.equal(midAlpha.line, 1);
    assert.equal(midAlpha.column, 1);
    assert.equal(midAlpha.approximate, true);

    const midZwj = new ParseError('err', src, 9);
    assert.equal(midZwj.offset, 8);
    assert.equal(midZwj.position, 4); // 𝛼 (2) + 👩 (2)
    assert.equal(midZwj.column, 3); // 𝛼 + 👩 + 1
    assert.equal(midZwj.approximate, true);

    const neg = new ParseError('err', src, -5);
    assert.equal(neg.offset, 0);
    assert.equal(neg.position, 0);
    assert.equal(neg.approximate, true);

    const over = new ParseError('err', src, 999);
    assert.equal(over.offset, 15);
    assert.equal(over.position, src.length);
    assert.equal(over.approximate, true);

    const nan = new ParseError('err', src, Number.NaN);
    assert.equal(nan.offset, 0);
    assert.equal(nan.approximate, false);

    const empty = new ParseError('err', '', 10);
    assert.equal(empty.offset, 0);
    assert.equal(empty.position, 0);
    assert.equal(empty.line, 1);
    assert.equal(empty.column, 1);
    assert.equal(empty.approximate, true);

    const lone = new ParseError('err', 'a\uD800b', 2);
    assertBoundedParseError(lone, 'a\uD800b');
    assert.equal(lone.approximate, true);
  });

  test('reports exact non-approximate errors for non-macro TeX', () => {
    const src = 'x + 1\n\\bogus';
    let caught = null;
    try {
      renderToString(src);
    } catch (err) {
      caught = err;
    }
    assertBoundedParseError(caught, src);
    assert.equal(caught.approximate, false);
    assert.equal(caught.line, 2);
    assert.equal(caught.column, 1);
    assert.equal(caught.offset, 6);
    assert.equal(caught.position, 6);
  });
});

describe('JS macros option and annotation fidelity', () => {
  test('emits original source in annotation with no injected prefix', () => {
    const macros = { '\\R': '\\mathbb{R}', '\\pair': '(#1, #2)' };
    const cases = [
      '\\R',
      'x^2',
      '\\pair{a}{b}',
      '\\R + \\text{<tag> & "q" \'s\'}',
      '\\text{</annotation></semantics></math>}',
    ];
    for (const src of cases) {
      const out = renderToString(src, { macros });
      assertValidMathXml(out, src);
      const ann = extractAnnotationText(out);
      assert.equal(ann, src, `annotation must equal original source for ${src}`);
      assert.ok(!ann.includes('\\newcommand'), 'annotation must not contain injected \\newcommand');
    }
  });

  test('handles empty, null, undefined, and null-prototype macro maps', () => {
    assert.equal(extractAnnotationText(renderToString('x^2', { macros: {} })), 'x^2');
    assert.equal(extractAnnotationText(renderToString('x^2', { macros: null })), 'x^2');
    assert.equal(extractAnnotationText(renderToString('x^2', { macros: undefined })), 'x^2');

    const dict = Object.create(null);
    dict['\\R'] = '\\mathbb{R}';
    const out = renderToString('\\R', { macros: dict });
    assert.equal(extractAnnotationText(out), '\\R');
  });

  test('ignores escaped/doubled hashes when inferring arity', () => {
    const out = renderToString('\\hash', { macros: { '\\hash': '\\#1' } });
    assertValidMathXml(out);
    assert.equal(extractAnnotationText(out), '\\hash');

    // Verify ##1 is ignored when inferring arity (only #1 counts -> arity 1, not 2).
    let caught = null;
    try {
      renderToString('\\lit{z}', { macros: { '\\lit': '##1 + #1' } });
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof ParseError);
    assert.match(caught.message, /Escape special characters/);

    const out3 = renderToString('\\begin{matrix}\\br{a}\\end{matrix}', { macros: { '\\br': '\\\\#1' } });
    assertValidMathXml(out3);
    assert.equal(extractAnnotationText(out3), '\\begin{matrix}\\br{a}\\end{matrix}');
  });

  test('keeps ParseError locations bounded with JS macros', () => {
    const macros = { '\\R': '\\mathbb{R}' };
    const cases = [
      '\\R + \\frac{1}{',
      '\\frac{1}{2} + \\bogus',
      '\\R + 👩‍💻\\bigga',
      '\\R',
    ];
    for (const src of cases) {
      if (src === '\\R') continue;
      let caught = null;
      try {
        renderToString(src, { macros });
      } catch (err) {
        caught = err;
      }
      assertBoundedParseError(caught, src);
      assert.equal(caught.approximate, true);
    }

    // Invalid macro definition inside source with JS macros still bounded
    let caught = null;
    try {
      renderToString('\\newcommand{\\X}{', { macros });
    } catch (err) {
      caught = err;
    }
    assertBoundedParseError(caught, '\\newcommand{\\X}{');
  });

  test('rejects malformed or unsafe macro maps and bodies', () => {
    assert.throws(() => renderToString('x', { macros: [] }), TypeError);
    assert.throws(() => renderToString('x', { macros: 'bad' }), TypeError);
    assert.throws(() => renderToString('x', { macros: new Map() }), TypeError);
    assert.throws(() => renderToString('x', { macros: { R: 'x' } }), TypeError);
    assert.throws(() => renderToString('x', { macros: { '\\1': 'x' } }), TypeError);
    assert.throws(() => renderToString('x', { macros: { '\\R': 123 } }), TypeError);
    // Brace breakout injection attempt
    assert.throws(() => renderToString('\\R', { macros: { '\\R': '1} + \\frac{2}{3' } }), TypeError);
    assert.throws(() => renderToString('\\R', { macros: { '\\R': '\\frac{1}{' } }), TypeError);
    // Trailing odd backslash breakout attempt (SEC-05)
    assert.throws(() => renderToString('x}', { macros: { '\\a': '1\\' } }), TypeError);
    assert.throws(() => renderToString('x', { macros: { '\\a': '\\' } }), TypeError);
    assert.throws(() => renderToString('x', { macros: { '\\a': '\\\\\\' } }), TypeError);
    assert.ok(renderToString('\\begin{matrix}a\\a b\\end{matrix}', { macros: { '\\a': '\\\\' } }).includes('<mtable'));
    // Unclosed comment in macro body
    assert.throws(() => renderToString('\\R', { macros: { '\\R': 'a%' } }), TypeError);
    // Illegal control / XML characters (including escaped or inside % comments)
    assert.throws(() => renderToString('\\R', { macros: { '\\R': 'a\x00b' } }), TypeError);
    assert.throws(() => renderToString('\\R', { macros: { '\\R': 'a\uFFFEb' } }), TypeError);
    assert.throws(() => renderToString('\\R', { macros: { '\\R': 'a\\\x00b' }, throwOnError: false }), TypeError);
    assert.throws(() => renderToString('\\R', { macros: { '\\R': 'a%\x00\nb' }, throwOnError: false }), TypeError);
    assert.throws(() => renderToString('\\R', { macros: { '\\R': 'a\\\uFFFEb' }, throwOnError: false }), TypeError);
  });
});

describe('throwOnError:false, buffer growth, recovery, and malicious inputs', () => {
  test('outputs safe escaped XML MathML when throwOnError is false', () => {
    const payloads = [
      '\\frac{1}{',
      '<script>alert(1)</script> & "x" \'y\' \\bogus',
      '</mtext></merror></math><script>alert(1)</script>\\bogus',
      'a\x00b\x07c\x0bd\x0ce\x1bf\uFFFEg\uFFFFh\\bogus',
      'bad\uD800\uDC00pair and lone\uD800and\uDC00 \\bogus',
      ...UNICODE_MACRO_REPROS,
    ];
    for (const displayMode of [false, true]) {
      for (const src of payloads) {
        const out = renderToString(src, { displayMode, throwOnError: false });
        const doc = assertValidMathXml(out, `throwOnError:false ${JSON.stringify(src)}`);
        if (displayMode) assert.equal(doc.documentElement.getAttribute('display'), 'block');
        assert.equal(doc.getElementsByTagName('merror').length, 1);
        assert.equal(doc.getElementsByTagName('mtext').length, 1);
        assert.equal(doc.getElementsByTagName('script').length, 0);
      }
    }
  });

  test('grows I/O buffers seamlessly and recovers after errors', () => {
    const fresh = createEngine(WASM_BYTES);
    assertValidMathXml(fresh.renderToString('x'));

    // Exceed initial 16 KiB output buffer while staying within 64 KiB formula input limit.
    const bigFormula = Array.from({ length: 1200 }, (_, i) => `x_{${i}}`).join('+');
    const bigOut = fresh.renderToString(bigFormula, { displayMode: true });
    assert.ok(bigOut.length > 32768, `expected >32 KiB output, got ${bigOut.length}`);
    assertValidMathXml(bigOut, 'bigFormula');

    // Recover from a variety of parse errors without resetting or poisoning the instance.
    const badInputs = [
      'a\x00b',
      '{'.repeat(200) + 'x' + '}'.repeat(200),
      '\\frac{1}{',
      '\\unknowncmd',
      ...UNICODE_MACRO_REPROS,
    ];
    for (const bad of badInputs) {
      assert.throws(() => fresh.renderToString(bad), ParseError);
      assertValidMathXml(fresh.renderToString('\\frac{a}{b}'));
    }

    // Over-limit inputs throw RangeError / ParseError without growing Wasm memory (M3-Med #24).
    let capturedMem = null;
    const OrigInstance = WebAssembly.Instance;
    WebAssembly.Instance = class extends OrigInstance {
      constructor(mod, imports) {
        super(mod, imports);
        capturedMem = this.exports.memory;
      }
    };
    let memEng;
    try {
      memEng = createEngine(WASM_BYTES);
    } finally {
      WebAssembly.Instance = OrigInstance;
    }
    const baseMemBytes = capturedMem.buffer.byteLength;
    assert.throws(() => memEng.renderToString('€'.repeat(2 * 1024 * 1024)), RangeError);
    assert.throws(() => memEng.renderToString('x'.repeat(4 * 1024 * 1024)), ParseError);
    assert.equal(
      capturedMem.buffer.byteLength,
      baseMemBytes,
      'rejected oversized inputs must not grow Wasm memory',
    );
    assert.throws(() => fresh.renderToString('x'.repeat(4 * 1024 * 1024 + 1)), RangeError);
    assert.throws(() => fresh.renderToString('€'.repeat(2 * 1024 * 1024)), RangeError);
    assertValidMathXml(fresh.renderToString('e^{i\\pi}+1=0'));

    // Invalid option / source types throw TypeError and engine recovers.
    assert.throws(() => fresh.renderToString(null), TypeError);
    assert.throws(() => fresh.renderToString(42), TypeError);
    assert.throws(() => fresh.renderToString('x', 42), TypeError);
    assert.equal(renderToString('x', null).startsWith('<math '), true);
    assert.equal(typeof renderDocument('\\documentclass{article}\\begin{document}x\\end{document}'), 'string');
  });

  test('createEngine accepts WebAssembly.Module, Uint8Array, and ArrayBuffer', () => {
    const mod = new WebAssembly.Module(WASM_BYTES);
    const e1 = createEngine(mod);
    const e2 = createEngine(new Uint8Array(WASM_BYTES));
    const copy = WASM_BYTES.buffer.slice(WASM_BYTES.byteOffset, WASM_BYTES.byteOffset + WASM_BYTES.byteLength);
    const e3 = createEngine(copy);
    const expected = blatex.renderToString('\\sqrt{x^2+y^2}');
    assert.equal(e1.renderToString('\\sqrt{x^2+y^2}'), expected);
    assert.equal(e2.renderToString('\\sqrt{x^2+y^2}'), expected);
    assert.equal(e3.renderToString('\\sqrt{x^2+y^2}'), expected);
  });

  test('deterministic seeded malformed fuzz never throws TypeError or corrupts XML', () => {
    const rng = mulberry32(0x5eedcafe);
    const tokens = [
      '\\newcommand{\\R}{R}', '\\R', '\\frac', '\\sqrt', '\\operatorname',
      '\\bigga', '\\tag', '\\text', '\\left(', '\\right)', '\\prime', '\\sinh',
      '{', '}', '[', ']', '^', '_', '&', '%', '\n', '\r\n', '<', '>', '"', "'",
      '\\', 'a', '1', ' ', '-', '𝛼', '👩‍💻', '🌳', '€', 'é',
      '\x00', '\x1b', '\uFFFE', '\uD800', '</annotation></semantics></math>',
    ];

    const engine = createEngine(WASM_BYTES);
    for (let i = 0; i < 500; i++) {
      const len = 1 + Math.floor(rng() * 16);
      let src = '';
      for (let j = 0; j < len; j++) {
        src += tokens[Math.floor(rng() * tokens.length)];
      }
      let threw = false;
      try {
        const out = engine.renderToString(src);
        assertValidMathXml(out, `fuzz#${i}`);
      } catch (err) {
        threw = true;
        assertBoundedParseError(err, src);
      }
      const safeOut = engine.renderToString(src, { throwOnError: false });
      assertValidMathXml(safeOut, `fuzz-safe#${i}`);
      if (threw) {
        assert.ok(safeOut.includes('<merror>'), `fuzz#${i}: expected <merror> for throwOnError:false`);
      }
    }

    const macros = { '\\R': '\\mathbb{R}', '\\pair': '(#1,#2)' };
    for (let i = 0; i < 150; i++) {
      const len = 1 + Math.floor(rng() * 12);
      let src = '';
      for (let j = 0; j < len; j++) {
        src += tokens[Math.floor(rng() * tokens.length)];
      }
      try {
        const out = engine.renderToString(src, { macros });
        assertValidMathXml(out, `macro-fuzz#${i}`);
        assert.ok(
          !extractAnnotationText(out).includes('\\newcommand{\\R}[0]'),
          `macro-fuzz#${i}: injected prefix leaked into annotation`,
        );
      } catch (err) {
        assertBoundedParseError(err, src);
      }
    }
  });
});

describe('Browser + Node contract and renderMathInElement via Playwright', { skip: !CHROME_PATH && 'No local Chrome/Chromium found' }, () => {
  test('matches Node output, handles streaming/fallback load, safe DOM render, and auto-render', async () => {
    const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>blatex browser contract</title></head>
<body>
  <div id="mount"></div>
  <div id="article">
    <p id="p-inline">Inline $x^2 + 1$ and \\(a/b\\) and escaped \\$5 and \\\\$y$ and price $10.</p>
    <p id="p-display">Display $$\\frac{1}{2}$$ and \\[e^{i\\pi}+1=0\\].</p>
    <p id="p-xss">Safe &lt;img&gt; <span id="xss-host"></span> $z$.</p>
    <p id="p-err">Err $\\frac{1}{$ ok.</p>
    <p id="p-macro">Macro $\\R$.</p>
    <p id="p-empty">Empty $$ and $   $.</p>
    <pre>$x^2$</pre>
    <code>$y^2$</code>
    <textarea>$z^2$</textarea>
    <style>/* $a$ */</style>
    <script id="skip-script">window.__scriptMarker = "$b$";</script>
    <math xmlns="http://www.w3.org/1998/Math/MathML"><mtext>$c$</mtext></math>
    <div class="skip-me">$d$</div>
  </div>
</body>
</html>`;

    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      if (urlPath === '/browser.mjs' || urlPath === '/lib/engine.mjs' || urlPath === '/lib/version.mjs') {
        const body = fs.readFileSync(path.join(ROOT, urlPath));
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        res.end(body);
        return;
      }
      if (urlPath === '/blatex.wasm') {
        res.writeHead(200, { 'Content-Type': 'application/wasm' });
        res.end(WASM_BYTES);
        return;
      }
      if (urlPath === '/blatex-octet.wasm') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(WASM_BYTES);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    let browser;
    try {
      browser = await chromium.launch({
        executablePath: CHROME_PATH,
        headless: true,
        args: ['--no-sandbox'],
      });
      const page = await browser.newPage();
      const pageErrors = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });

      const formulas = [
        { tex: 'x^2 + y^2 = z^2', displayMode: false },
        { tex: '\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}', displayMode: true },
        { tex: '\\R + \\pair{a}{b}', displayMode: false, macros: { '\\R': '\\mathbb{R}', '\\pair': '(#1,#2)' } },
        { tex: '<script>alert(1)</script> \\bogus', displayMode: true, throwOnError: false },
        { tex: '\\text{parsererror}', displayMode: false },
      ];
      const expectedOutputs = formulas.map((f) => renderToString(f.tex, f));
      const expectedErrors = UNICODE_MACRO_REPROS.map((src) => {
        try {
          renderToString(src);
          return null;
        } catch (err) {
          return {
            name: err.name,
            offset: err.offset,
            position: err.position,
            line: err.line,
            column: err.column,
            approximate: err.approximate,
          };
        }
      });

      const result = await page.evaluate(
        async ({ formulas, repros }) => {
          const { load, renderMathInElement, ParseError, VERSION: browserVersion } = await import('/browser.mjs');
          const engine = await load('/blatex.wasm');
          const fallbackEngine = await load('/blatex-octet.wasm');

          const outputs = formulas.map((f) => engine.renderToString(f.tex, f));
          const fallbackOut = fallbackEngine.renderToString('x^2 + y^2 = z^2');

          const errors = repros.map((src) => {
            try {
              engine.renderToString(src);
              return null;
            } catch (err) {
              return {
                isParseError: err instanceof ParseError,
                name: err.name,
                offset: err.offset,
                position: err.position,
                line: err.line,
                column: err.column,
                approximate: err.approximate,
              };
            }
          });

          // Test render() with valid math, parsererror literal text, and throwOnError:false XSS
          const mount = document.getElementById('mount');
          engine.render('\\frac{a}{b}', mount, { displayMode: true });
          const mountNs = mount.firstElementChild?.namespaceURI;
          const mountLocal = mount.firstElementChild?.localName;

          engine.render('\\text{parsererror}', mount);
          const parserErrorLiteralOk = mount.firstElementChild?.localName === 'math';

          engine.render('<img src=x onerror="window.__xss=1"> \\bogus', mount, { throwOnError: false });
          const renderXssSafe =
            mount.querySelectorAll('img, script').length === 0 &&
            mount.querySelectorAll('merror').length === 1 &&
            window.__xss === undefined;

          // Inject an untrusted text node with XSS markup + math delimiter
          document.getElementById('xss-host').appendChild(
            document.createTextNode('<img src=x onerror="window.__xss=2"> '),
          );

          const article = document.getElementById('article');
          const seenErrors = [];
          engine.renderMathInElement(article, {
            ignoredClasses: ['skip-me'],
            macros: { '\\R': '\\mathbb{R}' },
            errorCallback: (err, tex, display) => seenErrors.push({ name: err.name, tex, display }),
          });

          const firstHtml = article.innerHTML;
          const firstMathCount = article.querySelectorAll('math').length;

          // Double-processing check (also exercise standalone renderMathInElement export)
          renderMathInElement(article, {
            engine,
            ignoredClasses: ['skip-me'],
            macros: { '\\R': '\\mathbb{R}' },
          });
          const secondHtml = article.innerHTML;
          const secondMathCount = article.querySelectorAll('math').length;

          // Verify renderMathInElement(document) does not corrupt <title> (M3-Med #25)
          document.title = 'Cost is $5 and $10';
          engine.renderMathInElement(document.head);
          const titleAfter = document.title;
          const titleMathCount = document.querySelectorAll('title math').length;

          // Verify bare strings for ignoredTags / ignoredClasses are rejected with TypeError
          let bareTagErr = false;
          try {
            engine.renderMathInElement(article, { ignoredTags: 'pre' });
          } catch (e) {
            bareTagErr = e instanceof TypeError;
          }
          let bareClassErr = false;
          try {
            engine.renderMathInElement(article, { ignoredClasses: 'skip-me' });
          } catch (e) {
            bareClassErr = e instanceof TypeError;
          }

          return {
            browserVersion,
            titleAfter,
            titleMathCount,
            bareTagErr,
            bareClassErr,
            outputs,
            fallbackOut,
            errors,
            mountNs,
            mountLocal,
            parserErrorLiteralOk,
            renderXssSafe,
            xssFired: window.__xss !== undefined,
            imgCount: article.querySelectorAll('img, script:not(#skip-script)').length,
            firstMathCount,
            secondMathCount,
            idempotent: firstHtml === secondHtml,
            seenErrors,
            preText: article.querySelector('pre')?.textContent,
            codeText: article.querySelector('code')?.textContent,
            textareaText: article.querySelector('textarea')?.value,
            styleText: article.querySelector('style')?.textContent,
            skipClassText: article.querySelector('.skip-me')?.textContent,
            macroAnnotation: article.querySelector('#p-macro annotation')?.textContent,
            pInlineMathCount: article.querySelectorAll('#p-inline math').length,
            pDisplayMathCount: article.querySelectorAll('#p-display math[display="block"]').length,
            pErrMerrorCount: article.querySelectorAll('#p-err merror').length,
            pEmptyMathCount: article.querySelectorAll('#p-empty math').length,
          };
        },
        { formulas, repros: UNICODE_MACRO_REPROS },
      );

      assert.equal(VERSION, PKG_VERSION);
      assert.equal(result.browserVersion, PKG_VERSION);
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(result.outputs, expectedOutputs);
      assert.equal(result.fallbackOut, expectedOutputs[0]);

      for (let i = 0; i < expectedErrors.length; i++) {
        assert.equal(result.errors[i].isParseError, true);
        const { isParseError: _ignore, ...actual } = result.errors[i];
        assert.deepEqual(actual, expectedErrors[i]);
      }

      assert.equal(result.mountNs, MATHML_NS);
      assert.equal(result.mountLocal, 'math');
      assert.equal(result.parserErrorLiteralOk, true);
      assert.equal(result.renderXssSafe, true);
      assert.equal(result.xssFired, false);
      assert.equal(result.imgCount, 0);

      assert.equal(result.idempotent, true);
      assert.equal(result.firstMathCount, result.secondMathCount);
      assert.equal(result.pInlineMathCount, 3); // x^2+1, a/b, y (not \$5, not $10)
      assert.equal(result.pDisplayMathCount, 2); // \frac{1}{2}, e^{i\pi}+1=0
      assert.equal(result.pErrMerrorCount, 1);
      assert.equal(result.pEmptyMathCount, 0);
      assert.equal(result.seenErrors.length, 1);
      assert.equal(result.seenErrors[0].tex, '\\frac{1}{');
      assert.equal(result.seenErrors[0].display, false);
      assert.equal(result.macroAnnotation, '\\R');

      // Ignored subtrees untouched
      assert.equal(result.preText, '$x^2$');
      assert.equal(result.codeText, '$y^2$');
      assert.equal(result.textareaText, '$z^2$');
      assert.equal(result.styleText, '/* $a$ */');
      assert.equal(result.skipClassText, '$d$');
      assert.equal(result.titleAfter, 'Cost is $5 and $10');
      assert.equal(result.titleMathCount, 0);
      assert.equal(result.bareTagErr, true);
      assert.equal(result.bareClassErr, true);
    } finally {
      if (browser) await browser.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
