import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { renderDocument, renderToString } from '../index.mjs';
import {
  PdfError,
  assertRenderedHtml,
  createPdfRenderer,
  findBrowserExecutable,
  isPdfBuffer,
  normalizeMargin,
  normalizePageFormat,
  normalizeScale,
  prepareHtmlForPdf,
  renderPdf,
} from '../lib/pdf.mjs';
import { MATH_FONT_FAMILY, embedMathFont, hasEmbeddedMathFont } from '../lib/typography.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TMP_PDF_DIR = path.join(ROOT, 'tmp', 'pdfqa', 'pdf-test');

function tryRun(cmd, args, input) {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 10_000,
    });
  } catch {
    return null;
  }
}

function repeatedXPlusTex(count) {
  return `\\text{START} + ${Array(count).fill('x').join(' + ')} + \\text{END}`;
}

function buildWideNumberedTex() {
  const counts = [10, 18, 25, 35, 50];
  const eqs = counts
    .map((n) => `\\begin{equation}\n${repeatedXPlusTex(n)}\n\\end{equation}`)
    .join('\n\n');
  return [
    '\\documentclass{article}',
    '\\title{Wide Numbered Equations Check}',
    '\\author{blatex QA}',
    '\\begin{document}',
    '\\maketitle',
    '\\section{Repeated Terms}',
    eqs,
    '\\end{document}',
  ].join('\n');
}

function buildArticleFixture({ blockedUrl, injectScript = false, wideEquation = false, multiPage = false }) {
  const inlineMath = renderToString('f(x) = e^{-x^2}', { displayMode: false });
  const eq1 = renderToString('I = \\int_{-\\infty}^{\\infty} e^{-x^2} \\, \\mathrm{d}x = \\sqrt{\\pi}', {
    displayMode: true,
  });
  const wideRows = wideEquation
    ? [10, 18, 25, 35, 50]
        .map((n, idx) => {
          const mml = renderToString(repeatedXPlusTex(n), { displayMode: true });
          return `<div class="display numbered">${mml}<span class="eqnum">(${idx + 2})</span></div>`;
        })
        .join('\n')
    : '';

  const articleCss = fs.readFileSync(path.join(ROOT, 'src', 'article.css'), 'utf8');
  const scriptBlock = injectScript
    ? `<script>document.body.insertAdjacentHTML('beforeend', '<p>SCRIPT_RAN_TOKEN</p>');</script>`
    : '';
  const netBlock = blockedUrl
    ? `<img src="${blockedUrl}/pixel.png" alt="blocked"><style>@font-face{font-family:BlockedFont;src:url("${blockedUrl}/font.woff2");}</style>`
    : '';
  const secondPage = multiPage
    ? `<div class="pagebreak"></div><h2><span class="secnum">2</span>Second Page Check</h2><p>Second page content with math ${inlineMath}.</p>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>PDF Fixture Article</title>
<style>${articleCss}</style>
${netBlock}
</head>
<body>
<article>
<header>
  <h1>The Gaussian Integral Fixture</h1>
  <p class="author">blatex test suite</p>
</header>
<h2><span class="secnum">1</span>Gaussian Kernel</h2>
<p>Inline kernel ${inlineMath} decays rapidly as magnitude grows.</p>
<div class="display numbered">${eq1}<span class="eqnum">(1)</span></div>
${wideRows}
${secondPage}
</article>
${scriptBlock}
</body>
</html>`;
}

describe('lib/typography and lib/pdf pure helpers', () => {
  test('embedMathFont injects cached STIX Two Math data URI + OFL notice without duplicates', () => {
    const html =
      '<!doctype html><html><head><style>math { font-family: "STIX Two Math", math; }</style></head><body><math><mi>x</mi></math></body></html>';
    assert.equal(hasEmbeddedMathFont(html), false, 'font-family on math selector must not count as @font-face');

    const embedded = embedMathFont(html);
    assert.equal(MATH_FONT_FAMILY, 'STIX Two Math');
    assert.equal(hasEmbeddedMathFont(embedded), true);
    assert.match(embedded, /@font-face\s*\{/);
    assert.match(embedded, /font-family:\s*"STIX Two Math"/);
    assert.match(embedded, /data:font\/woff2;base64,/);
    assert.match(embedded, /SIL OPEN FONT LICENSE Version 1\.1/);
    assert.match(embedded, /Copyright 2001-2021 The STIX Fonts Project Authors/);

    // Second call must be idempotent (no duplicate @font-face).
    const twice = embedMathFont(embedded);
    assert.equal(twice, embedded);
    assert.equal(twice.match(/data-blatex-font="stix-two-math"/g)?.length, 1);

    // Pre-existing @font-face must also prevent duplicate injection.
    const manual =
      '<!doctype html><html><head><style>@font-face { font-family: "STIX Two Math"; src: url("data:font/woff2;base64,AA==") format("woff2"); }</style></head><body></body></html>';
    assert.equal(hasEmbeddedMathFont(manual), true);
    assert.equal(embedMathFont(manual), manual);

    // BUG-06: prose/body/verbatim text must not trigger false positives in hasEmbeddedMathFont.
    const bodyMarker =
      '<!doctype html><html><head><title>T</title></head><body><p>data-blatex-font="stix-two-math"</p></body></html>';
    assert.equal(hasEmbeddedMathFont(bodyMarker), false);
    const texVerbatimFont = renderDocument(
      '\\documentclass{article}\\begin{document}\\begin{verbatim}@font-face { font-family: STIX Two Math }\\end{verbatim}\\end{document}',
    );
    assert.equal(hasEmbeddedMathFont(texVerbatimFont), false);

    // SEC-02: linear-time scanning (no O(N^2) ReDoS) on repeated unclosed tokens.
    const t0 = performance.now();
    assert.equal(hasEmbeddedMathFont('@font-face {'.repeat(8000) + 'a'.repeat(8000)), false);
    assert.equal(
      hasEmbeddedMathFont('<style>' + '@font-face {'.repeat(8000) + 'a'.repeat(8000) + '</style>'),
      false,
    );
    prepareHtmlForPdf('<!doctype html><html><body>' + '<style>'.repeat(8000) + '</body></html>', {
      embedFont: false,
    });
    prepareHtmlForPdf(
      '<!doctype html><html><head><style>' + '@top-left{'.repeat(8000) + '</style></head><body>x</body></html>',
      { embedFont: false },
    );
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 250, `linear HTML/CSS scanners took too long (${elapsedMs.toFixed(1)} ms)`);
  });

  test('assertRenderedHtml accepts valid HTML and rejects raw TeX source', () => {
    const valid = '<!doctype html><html><head></head><body><p>ok</p></body></html>';
    assert.equal(assertRenderedHtml(valid, '\\section{ok}'), valid);

    assert.throws(
      () => assertRenderedHtml('\\documentclass{article}\n\\begin{document}hi\\end{document}', '\\documentclass{article}\n\\begin{document}hi\\end{document}'),
      (err) => err instanceof PdfError && err.code === 'INVALID_DOCUMENT_HTML',
    );
    assert.throws(
      () => assertRenderedHtml('\\section{Hello}', 'other'),
      (err) => err instanceof PdfError && err.code === 'INVALID_DOCUMENT_HTML',
    );
    assert.throws(
      () => assertRenderedHtml('', 'x'),
      (err) => err instanceof PdfError && err.code === 'INVALID_DOCUMENT_HTML',
    );
    assert.throws(
      () => assertRenderedHtml('<!doctype html><html><head></head></html>', 'x'),
      (err) => err instanceof PdfError && err.code === 'INVALID_DOCUMENT_HTML',
    );
  });

  test('isPdfBuffer checks PDF header and EOF marker', () => {
    assert.equal(isPdfBuffer(Buffer.from('not a pdf')), false);
    const fakePdf = Buffer.from(`%PDF-1.4\n1 0 obj<<>>endobj\n${' '.repeat(64)}\n%%EOF\n`, 'ascii');
    assert.equal(isPdfBuffer(fakePdf), true);
  });

  test('normalizePageFormat, normalizeMargin, and normalizeScale reject CSS injection and bad values', () => {
    assert.equal(normalizePageFormat('letter'), 'Letter');
    assert.equal(normalizePageFormat('A4'), 'A4');
    assert.equal(normalizePageFormat(null), null);
    assert.throws(
      () => normalizePageFormat('A4; } body { background: url(http://evil) }'),
      (err) => err instanceof PdfError && err.code === 'INVALID_PAGE_FORMAT',
    );
    assert.throws(
      () => normalizePageFormat('Tabloid\n'),
      (err) => err instanceof PdfError && err.code === 'INVALID_PAGE_FORMAT',
    );

    assert.deepEqual(normalizeMargin('20mm'), { top: '20mm', right: '20mm', bottom: '20mm', left: '20mm' });
    assert.deepEqual(normalizeMargin('1in 0.75in'), { top: '1in', right: '0.75in', bottom: '1in', left: '0.75in' });
    assert.deepEqual(normalizeMargin({ left: 48, right: '15mm' }), { left: '48px', right: '15mm' });
    assert.equal(normalizeMargin(undefined), null);
    for (const bad of [
      '20mm; color: red',
      'calc(10mm + 5px)',
      '-5mm',
      '10',
      '10mm 10mm 10mm 10mm 10mm',
      { top: 'url(http://evil)' },
      { bogus: '10mm' },
      { top: Number.NaN },
      { top: Number.POSITIVE_INFINITY },
      { top: -1 },
    ]) {
      assert.throws(
        () => normalizeMargin(bad),
        (err) => err instanceof PdfError && err.code === 'INVALID_MARGIN',
        `expected INVALID_MARGIN for ${JSON.stringify(bad)}`,
      );
    }

    assert.equal(normalizeScale(1), 1);
    assert.equal(normalizeScale(0.75), 0.75);
    assert.equal(normalizeScale(null), null);
    for (const bad of [0, -1, 2.1, Number.NaN, Number.POSITIVE_INFINITY, '1']) {
      assert.throws(
        () => normalizeScale(bad),
        (err) => err instanceof PdfError && err.code === 'INVALID_SCALE',
      );
    }
  });

  test('prepareHtmlForPdf injects CSP, STIX font, @page overrides, and suppresses counter(page)', () => {
    const minimal = '<!doctype html><html><head><title>T</title></head><body><p>Hi</p></body></html>';
    const out = prepareHtmlForPdf(minimal);
    assert.match(out, /Content-Security-Policy/);
    assert.match(out, /default-src 'none'/);
    assert.ok(hasEmbeddedMathFont(out));
    assert.match(out, /@page\s*\{/);
    assert.match(out, /counter\(page\)/);
    assert.match(out, /overflow:\s*visible\s*!important/);

    const articleCss = fs.readFileSync(path.join(ROOT, 'src', 'article.css'), 'utf8');
    const withArticleCss = `<!doctype html><html><head><style>${articleCss}</style></head><body><p>Hi</p></body></html>`;
    const overridden = prepareHtmlForPdf(withArticleCss, {
      pageNumbers: false,
      format: 'Letter',
      margin: { top: '1in', right: '0.5in', bottom: '1in', left: '0.5in' },
    });
    const printBlock = overridden.slice(overridden.indexOf('data-blatex-pdf="print"'));
    assert.match(printBlock, /size:\s*Letter;/);
    assert.match(printBlock, /margin:\s*1in 0\.5in 1in 0\.5in;/);
    assert.match(printBlock, /@bottom-center\s*\{\s*content:\s*none;\s*\}/);

    // SEC-06: HTML comments, <script>, and missing </head> must not misplace CSP/style or trigger quirks mode
    const commentedHead =
      '<!doctype html><!-- <head> --><html><head><title>T</title></head><body><p>Hi</p></body></html>';
    const safeCommented = prepareHtmlForPdf(commentedHead);
    assert.ok(
      safeCommented.indexOf('Content-Security-Policy') > safeCommented.indexOf('<!-- <head> -->'),
      'CSP meta must be inserted into real <head>, not inside preceding HTML comment',
    );

    const noHeadClose = '<!doctype html><head><title>T</title><body><p>Hi</p></body></html>';
    const safeNoClose = prepareHtmlForPdf(noHeadClose);
    assert.ok(
      safeNoClose.startsWith('<!doctype html>'),
      'style tag must never be prepended before <!doctype html>',
    );

    const scriptHeadClose =
      '<html><head><script>const s = "</head>";</script></head><body><p>Hi</p></body></html>';
    const safeScript = embedMathFont(scriptHeadClose);
    assert.ok(
      safeScript.indexOf('data-blatex-font="stix-two-math"') > safeScript.indexOf('</script>'),
      'embedded font style must not be spliced inside <script> string literal',
    );

    // SEC-04 & SEC-01: DEFAULT_LAUNCH_ARGS must not override Playwright --disable-features,
    // chromiumSandbox defaults to enabled unless BLATEX_NO_SANDBOX=1, and explicit
    // chromiumSandbox: true is never overridden by BLATEX_NO_SANDBOX=1.
    const pdfSrc = fs.readFileSync(path.join(ROOT, 'lib', 'pdf.mjs'), 'utf8');
    assert.doesNotMatch(pdfSrc, /--disable-features=/);
    assert.match(pdfSrc, /typeof chromiumSandbox === 'boolean'\s*\?\s*chromiumSandbox\s*:\s*process\.env\.BLATEX_NO_SANDBOX !== '1'/);
    assert.match(pdfSrc, /buildLaunchArgs\(launchArgs,\s*useSandbox\)/);
  });

  test('normalizes scientific-notation and tiny numeric margins without emitting exponent syntax (E2E-06)', () => {
    assert.deepEqual(normalizeMargin({ top: 1e-7, right: 1e-5, bottom: 0.00005, left: 12 }), {
      top: '0px',
      right: '0.00001px',
      bottom: '0.00005px',
      left: '12px',
    });
    assert.deepEqual(normalizeMargin('1e-7in 1e-5mm 1e-4pt 1e-5pc'), {
      top: '0px',
      right: '0.00001mm',
      bottom: '0.0001pt',
      left: '0.00001pc',
    });
    const out = prepareHtmlForPdf(
      '<!doctype html><html><head><title>T</title></head><body><p>Hi</p></body></html>',
      { margin: { top: 1e-7, right: 1e-5, bottom: 1e-5, left: 1e-7 }, embedFont: false },
    );
    assert.doesNotMatch(out, /\de[+-]?\d/i);
  });

  test('handles HTML5 comment/raw-tag/foreign-content edge cases and stray </head> (M4-Med #10/#11)', () => {
    // Stray </head> before <!doctype html> must never cause font insertion before doctype.
    const strayClose = '</head><!doctype html><html><head><title>T</title></head><body>x</body></html>';
    const embeddedStray = embedMathFont(strayClose);
    assert.ok(
      embeddedStray.indexOf('data-blatex-font="stix-two-math"') > embeddedStray.indexOf('<head>'),
      'font style must go inside real <head>, not before <!doctype html>',
    );

    // Abrupt comments <!-->, <!--->, and --!> must not swallow following <style> or <head>.
    const abruptHtml =
      '<!doctype html><!--><!---><!-- c --!><html><head><style>@font-face{font-family:"STIX Two Math";}</style></head><body>x</body></html>';
    assert.equal(hasEmbeddedMathFont(abruptHtml), true);

    // Unquoted attribute containing quote must not swallow subsequent <style>.
    const unquotedAttr =
      '<!doctype html><html><head><meta name=a"b><style>@font-face{font-family:"STIX Two Math";}</style></head><body>x</body></html>';
    assert.equal(hasEmbeddedMathFont(unquotedAttr), true);

    // Raw text closing tag with trailing attributes/slash.
    const rawCloseWithAttr =
      '<!doctype html><html><head><script>/*</script foo><style>@font-face{font-family:"STIX Two Math";}</style></head><body>x</body></html>';
    assert.equal(hasEmbeddedMathFont(rawCloseWithAttr), true);

    // Foreign content self-closing <style/> inside <svg> must not swallow following <style>.
    const svgSelfClose =
      '<!doctype html><html><head></head><body><svg><style/></svg><style>@font-face{font-family:"STIX Two Math";}</style></body></html>';
    assert.equal(hasEmbeddedMathFont(svgSelfClose), true);

    // <noframes>, <noembed>, and <plaintext> must not leak fake <style> blocks.
    for (const tag of ['noframes', 'noembed']) {
      const fake = `<!doctype html><html><body><${tag}><style>@font-face{font-family:"STIX Two Math";}</style></${tag}></body></html>`;
      assert.equal(hasEmbeddedMathFont(fake), false, `<${tag}> raw text must be skipped`);
    }
    const plaintext =
      '<!doctype html><html><body><plaintext><style>@font-face{font-family:"STIX Two Math";}</style>';
    assert.equal(hasEmbeddedMathFont(plaintext), false, '<plaintext> consumes to EOF');
  });

  test('handles CSS escapes, custom properties, strings, and unquoted url(/*) accurately (M4-Med #12)', () => {
    // Custom property --font-family must NOT match font-family.
    const customProp =
      '<!doctype html><html><head><style>@font-face { --font-family: "STIX Two Math"; }</style></head><body></body></html>';
    assert.equal(hasEmbeddedMathFont(customProp), false);

    // Escaped @font-face and escaped font-family value MUST match.
    const escapedAt =
      '<!doctype html><html><head><style>@\\66ont-face { font-family: "STIX Two \\4d ath"; }</style></head><body></body></html>';
    assert.equal(hasEmbeddedMathFont(escapedAt), true);

    // Comment sequence inside string or unquoted url(...) must not swallow font-family.
    const stringComment =
      '<!doctype html><html><head><style>@font-face { src: "/*"; font-family: "STIX Two Math"; }</style></head><body></body></html>';
    assert.equal(hasEmbeddedMathFont(stringComment), true);

    const urlComment =
      '<!doctype html><html><head><style>@font-face { src: url(https://x.com/a/*b); font-family: "STIX Two Math"; }</style></head><body></body></html>';
    assert.equal(hasEmbeddedMathFont(urlComment), true);

    // Comments/strings containing @page or counter(page) must not fool prepareHtmlForPdf.
    const fakePageAndCounter =
      '<!doctype html><html><head><style>/* @page { size: Letter; } counter(page) */ body::after { content: "@page counter(page)"; }</style></head><body><p>Hi</p></body></html>';
    const prepared = prepareHtmlForPdf(fakePageAndCounter, { embedFont: false, pageNumbers: true });
    const printBlock = prepared.slice(prepared.indexOf('data-blatex-pdf="print"'));
    assert.match(printBlock, /size:\s*A4;/, 'commented/string @page must not suppress default A4 @page');
    assert.match(printBlock, /content:\s*counter\(page\);/, 'commented/string counter(page) must not suppress default page numbers');
  });

  test('findBrowserExecutable throws for nonexistent explicit path and avoids hard-coded revision paths', () => {
    assert.throws(
      () => findBrowserExecutable('/nonexistent/path/to/chrome'),
      (err) => err instanceof PdfError && err.code === 'BROWSER_NOT_FOUND',
    );
    const src = fs.readFileSync(path.join(ROOT, 'lib', 'pdf.mjs'), 'utf8');
    assert.doesNotMatch(src, /chromium_headless_shell-\d+/);
  });
});

const browserPath = findBrowserExecutable();

describe('lib/pdf real browser integration', { skip: !browserPath && 'No local Chrome/Chromium found' }, () => {
  let renderer;
  let blockServer;
  let blockedHits = 0;
  let blockedUrl;

  before(async () => {
    fs.mkdirSync(TMP_PDF_DIR, { recursive: true });
    blockServer = http.createServer((_req, res) => {
      blockedHits += 1;
      res.writeHead(200);
      res.end('should-never-be-reached');
    });
    await new Promise((resolve) => blockServer.listen(0, '127.0.0.1', resolve));
    blockedUrl = `http://127.0.0.1:${blockServer.address().port}`;
    renderer = createPdfRenderer({ executablePath: browserPath });
  });

  after(async () => {
    await renderer?.close();
    if (blockServer) {
      await new Promise((resolve) => blockServer.close(resolve));
    }
    fs.rmSync(TMP_PDF_DIR, { recursive: true, force: true });
  });

  test('renders multi-page fixture, blocks scripts & network, embeds STIX, fits wide numbered equations', async () => {
    const html = buildArticleFixture({
      blockedUrl,
      injectScript: true,
      wideEquation: true,
      multiPage: true,
    });

    const pdf1 = await renderer.renderHtmlToPdf(html);
    assert.ok(isPdfBuffer(pdf1), 'first render must be a valid PDF');
    assert.equal(blockedHits, 0, 'no network requests may reach local server');

    // Warm second render in a fresh isolated page reuses the same browser.
    const pdf2 = await renderer.renderHtmlToPdf(html);
    assert.ok(isPdfBuffer(pdf2), 'second render must be a valid PDF');
    assert.equal(blockedHits, 0, 'warm render must also make zero network requests');

    const outPath = path.join(TMP_PDF_DIR, 'fixture.pdf');
    fs.writeFileSync(outPath, pdf1);

    const info = tryRun('pdfinfo', [outPath]);
    if (info) {
      const pagesMatch = /^Pages:\s*(\d+)/m.exec(info);
      assert.ok(pagesMatch && Number(pagesMatch[1]) >= 2, `expected >= 2 pages, got: ${info}`);
      assert.match(info, /A4/i, `expected A4 page size from CSS @page, got: ${info}`);
    }

    const fonts = tryRun('pdffonts', [outPath]);
    if (fonts !== null) {
      assert.match(fonts, /STIX\s*Two\s*Math|STIXTwoMath/i, `expected embedded STIX Two Math font:\n${fonts}`);
    }

    const text = tryRun('pdftotext', ['-layout', outPath, '-']);
    if (text !== null) {
      assert.match(text, /The Gaussian Integral Fixture/);
      assert.match(text, /Second Page Check/);
      assert.doesNotMatch(text, /SCRIPT_RAN_TOKEN/, 'inline script must not execute');
      assert.equal(text.match(/START/g)?.length, 5, 'all 5 START markers must appear');
      assert.equal(text.match(/END/g)?.length, 5, 'all 5 END markers must appear');
      for (const n of [1, 2, 3, 4, 5, 6]) {
        assert.match(text, new RegExp(`\\(${n}\\)`), `equation number (${n}) must appear`);
      }
      // Page 1 footer should have page number "1" with default pageNumbers: true.
      const page1Lines = text
        .split('\f')[0]
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      assert.equal(page1Lines.at(-1), '1');
    }

    const meta = renderer.browserInfo();
    assert.equal(meta.connected, true);
    assert.ok(meta.browserVersion, 'browserVersion should be populated');
    assert.equal(meta.executablePath, browserPath);
  });

  test('honors pageNumbers:false, format:Letter, and explicit margin overrides over src/article.css', async () => {
    const html = buildArticleFixture({ wideEquation: false, multiPage: false });
    const pdf = await renderer.renderHtmlToPdf(html, {
      pageNumbers: false,
      format: 'Letter',
      margin: { top: '1in', right: '0.75in', bottom: '1in', left: '0.75in' },
    });
    assert.ok(isPdfBuffer(pdf));

    const outPath = path.join(TMP_PDF_DIR, 'letter-override.pdf');
    fs.writeFileSync(outPath, pdf);

    const info = tryRun('pdfinfo', [outPath]);
    if (info) {
      assert.match(info, /612\s*x\s*792\s*pts/, `expected Letter size, got:\n${info}`);
    }

    const text = tryRun('pdftotext', ['-layout', outPath, '-']);
    if (text !== null) {
      const lines = text
        .split('\f')[0]
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      assert.notEqual(lines.at(-1), '1', 'pageNumbers:false must suppress footer page number "1"');
    }

    // Also verify preferCSSPageSize: false with explicit format & margin.
    const pdfNoCss = await renderer.renderHtmlToPdf(html, {
      preferCSSPageSize: false,
      pageNumbers: false,
      format: 'Legal',
      margin: '20mm',
    });
    assert.ok(isPdfBuffer(pdfNoCss));
    const legalInfo = tryRun('pdfinfo', ['-'], pdfNoCss);
    if (legalInfo) {
      assert.match(legalInfo, /612\s*x\s*1008\s*pts/, `expected Legal size, got:\n${legalInfo}`);
    }
  });

  test('renders 10/18/25/35/50 x+ numbered equations through renderDocument (or fixture) without clipping', async () => {
    const wideTex = buildWideNumberedTex();
    const probed = renderDocument(wideTex);
    const hasRealDoc = probed.trim() !== wideTex.trim() && /<html\b/i.test(probed);
    const pdf = hasRealDoc
      ? await renderer.renderTexToPdf(wideTex)
      : await renderer.renderHtmlToPdf(buildArticleFixture({ wideEquation: true }));
    assert.ok(isPdfBuffer(pdf));

    const outPath = path.join(TMP_PDF_DIR, 'wide-numbered.pdf');
    fs.writeFileSync(outPath, pdf);

    const fonts = tryRun('pdffonts', [outPath]);
    if (fonts !== null) {
      assert.match(fonts, /STIX\s*Two\s*Math|STIXTwoMath/i);
    }

    const text = tryRun('pdftotext', ['-layout', outPath, '-']);
    if (text !== null) {
      assert.equal(text.match(/START/g)?.length, 5, 'all 5 START tokens must survive');
      assert.equal(text.match(/END/g)?.length, 5, 'all 5 END tokens must survive');
      const startEq = hasRealDoc ? 1 : 2;
      for (let i = 0; i < 5; i++) {
        assert.match(text, new RegExp(`\\(${startEq + i}\\)`), `eqnum (${startEq + i}) must survive`);
      }
      // Verify no END immediately glued to eqnum or missing on any line with START.
      for (const line of text.split(/\r?\n/)) {
        if (line.includes('START')) {
          assert.match(line, /END/, `equation line clipped END: ${line}`);
        }
      }
    }
  });

  test('renderPdf works with custom renderDocument fixture and real example/article.tex', async () => {
    const fixtureHtml = buildArticleFixture({ wideEquation: false, multiPage: false });
    const pdf = await renderPdf('\\section{Fixture}', {
      executablePath: browserPath,
      renderDocument: () => fixtureHtml,
    });
    assert.ok(isPdfBuffer(pdf));

    const articleTex = fs.readFileSync(path.join(ROOT, 'example', 'article.tex'), 'utf8');
    const probed = renderDocument(articleTex);
    if (probed.trim() === articleTex.trim() || !/<html\b/i.test(probed)) {
      await assert.rejects(
        () => renderPdf(articleTex, { executablePath: browserPath }),
        (err) => err instanceof PdfError && err.code === 'INVALID_DOCUMENT_HTML',
      );
    } else {
      const realPdf = await renderPdf(articleTex, { executablePath: browserPath });
      assert.ok(isPdfBuffer(realPdf));
      const fonts = tryRun('pdffonts', ['-'], realPdf);
      if (fonts !== null) {
        assert.match(fonts, /STIX\s*Two\s*Math|STIXTwoMath/i);
      }
      const text = tryRun('pdftotext', ['-', '-'], realPdf);
      if (text !== null) {
        assert.match(text, /The Gaussian Integral and Fourier Duality/);
      }
    }
  });

  test('close is idempotent, concurrent close() awaits browser shutdown, and rendering after close throws', async () => {
    const temp = createPdfRenderer({ executablePath: browserPath });
    await temp.ensureLaunched();
    assert.equal(temp.browserInfo().connected, true);
    const p1 = temp.close();
    const p2 = temp.close();
    await Promise.all([p1, p2]);
    assert.equal(temp.browserInfo().connected, false);
    assert.equal(temp.browserInfo().closed, true);
    await assert.rejects(
      () => temp.renderHtmlToPdf('<!doctype html><html><head></head><body>ok</body></html>'),
      (err) => err instanceof PdfError && err.code === 'RENDERER_CLOSED',
    );
  });

  test('timeout cleanly rejects with PDF_TIMEOUT and does not leave renderer unusable (E2E-05)', async () => {
    const temp = createPdfRenderer({ executablePath: browserPath });
    try {
      await temp.ensureLaunched();
      await assert.rejects(
        () =>
          temp.renderHtmlToPdf(
            '<!doctype html><html><head><title>T</title></head><body><p>Hi</p></body></html>',
            { timeoutMs: 1 },
          ),
        (err) => err instanceof PdfError && err.code === 'PDF_TIMEOUT',
      );
      const pdf = await temp.renderHtmlToPdf(
        '<!doctype html><html><head><title>T</title></head><body><p>After timeout</p></body></html>',
      );
      assert.ok(isPdfBuffer(pdf));
    } finally {
      await temp.close();
    }
  });

  test('warm renderer recovers and relaunches after unexpected browser disconnect (BUG-01)', async () => {
    const temp = createPdfRenderer({ executablePath: browserPath });
    try {
      const firstBrowser = await temp.ensureLaunched();
      assert.equal(temp.browserInfo().connected, true);
      await firstBrowser.close();
      assert.equal(temp.browserInfo().connected, false);

      const pdf = await temp.renderHtmlToPdf(
        '<!doctype html><html><head><title>Recover</title></head><body><p>Recovered</p></body></html>',
      );
      assert.ok(isPdfBuffer(pdf));
      assert.equal(temp.browserInfo().connected, true);
    } finally {
      await temp.close();
    }
  });
});
