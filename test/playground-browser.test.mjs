import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';

import { createPlaygroundServer } from '../example/playground.mjs';
import { renderDocument } from '../index.mjs';
import { findBrowserExecutable } from '../lib/pdf.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SITE_SHOTS_DIR = path.join(ROOT, 'tmp', 'site');

const browserPath = findBrowserExecutable();

function rectsOverlap(a, b, tolerance = 1) {
  return (
    a.left < b.right - tolerance &&
    a.right > b.left + tolerance &&
    a.top < b.bottom - tolerance &&
    a.bottom > b.top + tolerance
  );
}

describe('playground browser integration', { skip: !browserPath && 'No local Chrome/Chromium found' }, () => {
  let server;
  let baseUrl;
  let port;
  let browser;

  before(async () => {
    await fs.mkdir(SITE_SHOTS_DIR, { recursive: true });
    server = createPlaygroundServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    baseUrl = `http://127.0.0.1:${port}`;
    browser = await chromium.launch({
      executablePath: browserPath,
      headless: true,
      args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    });
  });

  after(async () => {
    if (browser) {
      await browser.close();
      browser = null;
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
  });

  async function openPage(viewport) {
    const context = await browser.newContext({
      viewport,
      acceptDownloads: true,
    });
    const page = await context.newPage();
    const externalRequests = [];
    const pageErrors = [];
    const consoleErrors = [];

    page.on('request', (req) => {
      const url = req.url();
      if (url.startsWith('data:') || url.startsWith('blob:')) return;
      if (!url.startsWith(baseUrl)) {
        externalRequests.push(url);
      }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('#display-math-slot math', { state: 'attached', timeout: 10_000 });
    await page.evaluate(() => document.fonts.ready);

    return {
      context,
      page,
      assertClean() {
        assert.deepEqual(externalRequests, [], 'no external requests permitted');
        assert.deepEqual(pageErrors, [], 'no uncaught page errors');
        assert.deepEqual(consoleErrors, [], 'no console errors');
      },
    };
  }

  test('desktop 1366: renders default derivation with STIX Two Math, stretchy matrix brackets, theme toggle, splitter drag, inline edit, download, and error jump', async () => {
    const session = await openPage({ width: 1366, height: 840 });
    const { context, page } = session;
    try {
      // Verify STIX Two Math loaded via local @font-face
      const stixLoaded = await page.evaluate(() => {
        for (const f of document.fonts) {
          if (f.family.replace(/["']/g, '') === 'STIX Two Math' && f.status === 'loaded') {
            return true;
          }
        }
        return false;
      });
      assert.equal(stixLoaded, true, 'STIX Two Math must load locally');

      // Default display example should be multi-line aligned derivation with real MathML
      const mathCheck = await page.evaluate(() => {
        const math = document.querySelector('#display-math-slot math');
        const rect = math?.getBoundingClientRect();
        return {
          exists: Boolean(math),
          rows: math ? math.querySelectorAll('mtr').length : 0,
          width: rect ? rect.width : 0,
          height: rect ? rect.height : 0,
        };
      });
      assert.equal(mathCheck.exists, true);
      assert.ok(mathCheck.rows >= 3, `expected multi-line aligned default derivation, got ${mathCheck.rows} rows`);
      assert.ok(mathCheck.height >= 100, `expected well-sized MathML, got height ${mathCheck.height}px`);

      await page.screenshot({ path: path.join(SITE_SHOTS_DIR, 'rendered-1366.png') });

      // Validate matrix brackets stretch to table height using STIX Two Math
      await page.selectOption('#example-select', 'matrix');
      await page.waitForFunction(() => document.querySelectorAll('#display-math-slot mtable').length >= 2);
      await page.evaluate(() => document.fonts.ready);

      const matrixStretch = await page.evaluate(() => {
        const tables = Array.from(document.querySelectorAll('#display-math-slot mtable'));
        const i4Table = tables[tables.length - 1];
        const tableRect = i4Table.getBoundingClientRect();
        const mrow = i4Table.parentElement;
        const mos = Array.from(mrow.querySelectorAll(':scope > mo')).map((el) => ({
          text: el.textContent.trim(),
          height: el.getBoundingClientRect().height,
        }));
        return { tableHeight: tableRect.height, mos };
      });
      assert.ok(matrixStretch.tableHeight > 60, `expected tall 4x4 matrix table, got ${matrixStretch.tableHeight}`);
      const parens = matrixStretch.mos.filter((m) => m.text === '(' || m.text === ')');
      assert.equal(parens.length, 2, 'expected opening and closing matrix parentheses');
      for (const p of parens) {
        assert.ok(
          p.height >= matrixStretch.tableHeight * 0.78,
          `matrix bracket "${p.text}" (${p.height.toFixed(1)}px) should stretch near table height (${matrixStretch.tableHeight.toFixed(1)}px)`,
        );
      }

      await page.screenshot({ path: path.join(SITE_SHOTS_DIR, 'matrix-1366.png') });

      // Dark theme toggle & legible SVG icon
      await page.click('#theme-toggle');
      await page.waitForTimeout(180);
      const darkState = await page.evaluate(() => {
        const sun = document.querySelector('#theme-toggle .icon-sun');
        const sunRect = sun.getBoundingClientRect();
        return {
          theme: document.documentElement.dataset.theme,
          sunVisible: sunRect.width >= 14 && sunRect.height >= 14,
          ariaLabel: document.getElementById('theme-toggle').getAttribute('aria-label'),
        };
      });
      assert.equal(darkState.theme, 'dark');
      assert.equal(darkState.sunVisible, true, 'sun SVG icon should be clearly visible in dark mode');
      assert.match(darkState.ariaLabel, /light/i);
      await page.screenshot({ path: path.join(SITE_SHOTS_DIR, 'dark-1366.png') });

      await page.click('#theme-toggle');
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme || 'light'), 'light');

      // Drag splitter to narrow left (28%) and narrow right (72%) and verify no header overlap
      const splitterBox = await page.locator('#splitter').boundingBox();
      assert.ok(splitterBox);
      for (const targetX of [360, 1020]) {
        await page.mouse.move(splitterBox.x + splitterBox.width / 2, splitterBox.y + 120);
        await page.mouse.down();
        await page.mouse.move(targetX, splitterBox.y + 120, { steps: 6 });
        await page.mouse.up();

        const layout = await page.evaluate(() => {
          const tabs = document.querySelector('.subtab-group').getBoundingClientRect();
          const actions = document.getElementById('preview-actions').getBoundingClientRect();
          const scrollOverflow = document.documentElement.scrollWidth > window.innerWidth;
          return { tabs, actions, scrollOverflow };
        });
        assert.equal(layout.scrollOverflow, false, 'no horizontal overflow after splitter drag');
        assert.equal(rectsOverlap(layout.tabs, layout.actions), false, 'subtabs must not overlap preview actions after drag');
      }
      // Reset splitter to 50% via keyboard
      await page.locator('#splitter').focus();
      await page.evaluate(() => {
        document.documentElement.style.setProperty('--split-left', '50%');
        document.getElementById('splitter').setAttribute('aria-valuenow', '50');
      });

      // Switch to Inline mode, type custom input, check Output tab & Download (.mml)
      await page.click('#mode-inline');
      await page.fill('#tex-input', 'a^2 + b^2 = c^2');
      await page.waitForFunction(() => {
        const slot = document.querySelector('#inline-math-slot math');
        return slot && slot.textContent.includes('c');
      });

      await page.click('#view-code');
      const rawCode = await page.textContent('#output-code');
      assert.match(rawCode, /^<math[\s>]/);
      assert.doesNotMatch(rawCode, /@font-face/, 'raw MathML output must not embed font CSS');

      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.click('#download-btn'),
      ]);
      assert.equal(download.suggestedFilename(), 'blatex-inline.mml');
      const dlPath = await download.path();
      const dlText = await fs.readFile(dlPath, 'utf8');
      assert.match(dlText, /^<math[\s>]/);

      // Parse error demo + Jump to error
      await page.click('#view-rendered');
      await page.selectOption('#example-select', 'error-demo');
      await page.waitForSelector('#error-banner:not([hidden])');
      const errText = await page.textContent('#error-meta');
      assert.match(errText, /byte \d+/);
      assert.match(errText, /line 1, col \d+/);

      await page.click('#jump-error-btn');
      const selStart = await page.evaluate(() => document.getElementById('tex-input').selectionStart);
      assert.ok(selStart > 0, 'Jump to error should move caret to error position');

      session.assertClean();
    } finally {
      await context.close();
    }
  });

  test('article mode loads example/article.tex intuitively and handles compiled vs echo output honestly', async () => {
    const session = await openPage({ width: 1366, height: 840 });
    const { context, page } = session;
    try {
      await page.click('#mode-article');
      await page.waitForFunction(() =>
        document.getElementById('tex-input').value.includes('The Gaussian Integral and Fourier Duality'),
      );

      const sampleTex = await fs.readFile(path.join(ROOT, 'example', 'article.tex'), 'utf8');
      const probed = renderDocument(sampleTex);
      const engineBuildsRealHtml = probed.trim() !== sampleTex.trim() && /<html[\s>]/i.test(probed);

      if (engineBuildsRealHtml) {
        await page.waitForFunction(() => {
          const frame = document.getElementById('article-frame');
          return !frame.hidden && frame.srcdoc.includes('<article');
        });
        const srcdoc = await page.evaluate(() => document.getElementById('article-frame').srcdoc);
        assert.match(srcdoc, /data:font\/woff2;base64,/);
        assert.match(srcdoc, /SIL OPEN FONT LICENSE/i);

        const [download] = await Promise.all([
          page.waitForEvent('download'),
          page.click('#download-btn'),
        ]);
        assert.equal(download.suggestedFilename(), 'blatex-article.html');
        const dlText = await fs.readFile(await download.path(), 'utf8');
        assert.match(dlText, /data:font\/woff2;base64,/);
        assert.match(dlText, /SIL OPEN FONT LICENSE/i);
      } else {
        await page.waitForSelector('#error-banner:not([hidden])');
        const errTitle = await page.textContent('#error-title');
        const errMsg = await page.textContent('#error-message');
        assert.match(errTitle, /Article output unavailable/i);
        assert.match(errMsg, /echoed raw LaTeX/i);
        assert.equal(await page.evaluate(() => document.getElementById('article-frame').hidden), true);
        assert.equal(await page.isDisabled('#download-btn'), true);
      }

      await page.screenshot({ path: path.join(SITE_SHOTS_DIR, 'article-1366.png') });
      session.assertClean();
    } finally {
      await context.close();
    }
  });

  test('benchmark runs quick profile honestly, refuses article echo timing, and suppresses stale results on edit', async () => {
    const session = await openPage({ width: 1366, height: 840 });
    const { context, page } = session;
    try {
      await page.click('#view-benchmark');
      assert.equal(await page.isHidden('#preview-actions'), true, 'Copy/Download hidden in Benchmark view');

      await page.selectOption('#bench-profile', 'quick');
      await page.click('#bench-run-btn');
      await page.waitForSelector('#bench-results:not([hidden])', { timeout: 25_000 });
      assert.equal(await page.isHidden('#bench-intro'), true, 'benchmark intro must hide when results appear');

      const benchText = await page.textContent('#bench-results');
      assert.match(benchText, /Mixed formula suite/);
      assert.match(benchText, /Blood \(Wasm\)/);
      assert.match(benchText, /KaTeX \(MathML\)/);
      assert.equal(await page.locator('[data-bench-scope="current"]').count(), 1);

      const sampleTex = await fs.readFile(path.join(ROOT, 'example', 'article.tex'), 'utf8');
      const probed = renderDocument(sampleTex);
      const engineBuildsRealHtml = probed.trim() !== sampleTex.trim() && /<html[\s>]/i.test(probed);
      if (!engineBuildsRealHtml) {
        assert.match(benchText, /Article benchmark refused/i);
        assert.doesNotMatch(benchText, /\/ doc \(Blood only\)/, 'must not show fake article throughput stat card');
      }

      await page.screenshot({ path: path.join(SITE_SHOTS_DIR, 'benchmark-1366.png') });

      // Editing editor must suppress stale current-expression results and display stale notice
      await page.fill('#tex-input', '\\sqrt{x^2 + 1}');
      await page.waitForSelector('#bench-stale-notice:not([hidden])');
      assert.equal(await page.locator('[data-bench-scope="current"]').count(), 0, 'stale current expression section must be suppressed');

      session.assertClean();
    } finally {
      await context.close();
    }
  });

  test('responsive layouts at 320, 360, 390, 768, 1024, and 1440 have zero brand clipping, header overlap, or horizontal overflow', async () => {
    const viewports = [
      { width: 320, height: 640, mobile: true, shot: '320' },
      { width: 360, height: 740, mobile: true, shot: null },
      { width: 390, height: 844, mobile: true, shot: '390' },
      { width: 768, height: 1024, mobile: true, shot: '768' },
      { width: 1024, height: 768, mobile: false, shot: null },
      { width: 1440, height: 900, mobile: false, shot: null },
    ];

    for (const vp of viewports) {
      const session = await openPage({ width: vp.width, height: vp.height });
      const { context, page } = session;
      try {
        if (vp.mobile) {
          // Verify Source tab first on 320px
          if (vp.shot === '320') {
            await page.screenshot({ path: path.join(SITE_SHOTS_DIR, 'source-320.png') });
          }
          // Type in mobile Source and check Preview updates
          await page.fill('#tex-input', '\\int_0^1 x^2\\,\\mathrm{d}x = \\frac{1}{3}');
          await page.click('#mobile-tab-preview');
          await page.waitForFunction(() => {
            const m = document.querySelector('#display-math-slot math');
            return m && m.textContent.includes('3');
          });
        }

        const metrics = await page.evaluate(() => {
          const vw = window.innerWidth;
          const scrollW = document.documentElement.scrollWidth;
          const brandName = document.querySelector('.brand-name').getBoundingClientRect();
          const select = document.getElementById('example-select').getBoundingClientRect();
          const theme = document.getElementById('theme-toggle').getBoundingClientRect();
          const shortcuts = document.getElementById('shortcuts-btn').getBoundingClientRect();
          const subtabs = document.querySelector('.subtab-group').getBoundingClientRect();
          const previewActions = document.getElementById('preview-actions').getBoundingClientRect();
          return { vw, scrollW, brandName, select, theme, shortcuts, subtabs, previewActions };
        });

        assert.ok(metrics.scrollW <= metrics.vw, `${vp.width}px: scrollWidth (${metrics.scrollW}) > viewport (${metrics.vw})`);
        assert.ok(metrics.brandName.width >= 38, `${vp.width}px: .brand-name clipped (${metrics.brandName.width}px)`);
        assert.equal(rectsOverlap(metrics.brandName, metrics.select), false, `${vp.width}px: .brand-name overlaps #example-select`);
        assert.ok(metrics.shortcuts.right <= metrics.vw + 0.5, `${vp.width}px: #shortcuts-btn cropped (${metrics.shortcuts.right} > ${metrics.vw})`);
        assert.equal(rectsOverlap(metrics.theme, metrics.shortcuts), false, `${vp.width}px: theme and shortcuts overlap`);
        assert.equal(rectsOverlap(metrics.subtabs, metrics.previewActions), false, `${vp.width}px: subtabs overlap Copy/Download`);
        assert.ok(metrics.previewActions.right <= metrics.vw + 0.5, `${vp.width}px: Copy/Download cropped`);

        if (vp.shot) {
          await page.screenshot({ path: path.join(SITE_SHOTS_DIR, `rendered-${vp.shot}.png`) });
        }

        session.assertClean();
      } finally {
        await context.close();
      }
    }
  });
});
