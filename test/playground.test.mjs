import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPlaygroundServer } from '../example/playground.mjs';
import { renderDocument, renderToString } from '../index.mjs';
import { FORMULAS } from '../bench/corpus.mjs';
import katex from '../node_modules/katex/dist/katex.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function request(port, { method = 'GET', reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: { Host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

describe('playground server, assets, security, and article', () => {
  let server;
  let port;

  before(async () => {
    server = createPlaygroundServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('serves HTML with strict wasm-unsafe-eval CSP and security headers', async () => {
    const res = await request(port, { reqPath: '/' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['access-control-allow-origin'], undefined);

    const csp = res.headers['content-security-policy'];
    assert.ok(csp, 'CSP header must be present');
    assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/);
    assert.match(csp, /worker-src 'self'/);
    assert.match(csp, /connect-src 'self'/);
    assert.match(csp, /font-src 'self' data:/);
    assert.doesNotMatch(csp, /'unsafe-eval'/);
    assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);

    const html = res.body.toString('utf8');
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i, 'no inline <script> tags');
    assert.doesNotMatch(html, /\bstyle="/i, 'no inline style attributes');
    assert.doesNotMatch(html, /https?:\/\//i, 'no external URLs in index.html');
    assert.match(html, /sandbox=""/);
    assert.match(html, /id="bench-panel"/);
    assert.match(html, /id="bench-run-btn"/);
    assert.doesNotMatch(html, /id="bench-nav-btn"/, 'no duplicate topbar benchmark button');
  });

  test('serves allowlisted static assets, ES modules, STIX font, and Wasm with proper MIME types', async () => {
    const assets = [
      ['/styles.css', 'text/css; charset=utf-8'],
      ['/app.js', 'text/javascript; charset=utf-8'],
      ['/worker.js', 'text/javascript; charset=utf-8'],
      ['/article.tex', 'text/plain; charset=utf-8'],
      ['/favicon.svg', 'image/svg+xml; charset=utf-8'],
      ['/browser.mjs', 'text/javascript; charset=utf-8'],
      ['/lib/engine.mjs', 'text/javascript; charset=utf-8'],
      ['/lib/version.mjs', 'text/javascript; charset=utf-8'],
      ['/dist/blatex.wasm', 'application/wasm'],
      ['/bench/corpus.mjs', 'text/javascript; charset=utf-8'],
      ['/vendor/katex.mjs', 'text/javascript; charset=utf-8'],
      ['/assets/stix-two-math.woff2', 'font/woff2'],
      ['/assets/OFL.txt', 'text/plain; charset=utf-8'],
    ];

    for (const [reqPath, expectedMime] of assets) {
      const res = await request(port, { reqPath });
      assert.equal(res.status, 200, `${reqPath} should return 200`);
      assert.equal(res.headers['content-type'], expectedMime, `${reqPath} MIME mismatch`);
      assert.ok(res.body.length > 0, `${reqPath} should be non-empty`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');

      if (reqPath === '/worker.js') {
        const wcsp = res.headers['content-security-policy'];
        assert.match(wcsp, /script-src 'self' 'wasm-unsafe-eval'/);
        assert.match(wcsp, /connect-src 'self'/);
        assert.doesNotMatch(wcsp, /'unsafe-eval'/);
      }

      if (reqPath === '/dist/blatex.wasm') {
        assert.deepEqual(
          [...res.body.subarray(0, 4)],
          [0x00, 0x61, 0x73, 0x6d],
          'Wasm binary must start with \\0asm magic bytes',
        );
      }

      if (reqPath === '/assets/stix-two-math.woff2') {
        assert.equal(res.body.subarray(0, 4).toString('ascii'), 'wOF2', 'font must be WOFF2');
      }

      if (reqPath === '/assets/OFL.txt') {
        assert.match(res.body.toString('utf8'), /SIL OPEN FONT LICENSE/i);
      }
    }
  });

  test('blocks non-allowlisted paths and traversal attempts', async () => {
    const blocked = [
      '/package.json',
      '/index.mjs',
      '/src/lib.blood',
      '/bench/run.mjs',
      '/../package.json',
      '/%2e%2e/package.json',
      '/node_modules/katex/dist/katex.js',
      '/vendor/katex.css',
      '/assets/secret.txt',
    ];
    for (const reqPath of blocked) {
      const res = await request(port, { reqPath });
      assert.equal(res.status, 404, `${reqPath} should be blocked with 404`);
    }
  });

  test('supports /api/health and HEAD requests, rejects OPTIONS', async () => {
    const getRes = await request(port, { reqPath: '/api/health' });
    assert.equal(getRes.status, 200);
    assert.deepEqual(JSON.parse(getRes.body.toString('utf8')), {
      ok: true,
      service: 'blatex-playground',
    });

    const headRes = await request(port, { method: 'HEAD', reqPath: '/api/health' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.body.length, 0);

    const optRes = await request(port, { method: 'OPTIONS', reqPath: '/api/render' });
    assert.equal(optRes.status, 405);
    assert.equal(optRes.headers['access-control-allow-origin'], undefined);
  });

  test('retains POST /api/render and refuses echoed/invalid document output', async () => {
    const okRes = await request(port, {
      method: 'POST',
      reqPath: '/api/render',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tex: 'x^2 + y^2 = z^2', mode: 'display' }),
    });
    assert.equal(okRes.status, 200);
    const data = JSON.parse(okRes.body.toString('utf8'));
    assert.equal(data.ok, true);
    assert.match(data.output, /^<math[\s>]/);
    assert.equal(typeof data.bytes, 'number');
    assert.equal(typeof data.durationMs, 'number');

    const articleSource = '\\documentclass{article}\n\\begin{document}\n\\section{Hi} $x^2$\n\\end{document}';
    const probed = renderDocument(articleSource);
    const artRes = await request(port, {
      method: 'POST',
      reqPath: '/api/render',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tex: articleSource, mode: 'article' }),
    });
    const artData = JSON.parse(artRes.body.toString('utf8'));
    if (probed.trim() === articleSource.trim() || !/<html[\s>]/i.test(probed)) {
      assert.equal(artRes.status, 501);
      assert.equal(artData.ok, false);
    } else {
      assert.equal(artRes.status, 200);
      assert.equal(artData.ok, true);
      assert.match(artData.output, /<html[\s>]/i);
    }

    const errRes = await request(port, {
      method: 'POST',
      reqPath: '/api/render',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tex: '\\frac{1}{2', mode: 'display' }),
    });
    assert.equal(errRes.status, 422);
    const errData = JSON.parse(errRes.body.toString('utf8'));
    assert.equal(errData.ok, false);
    assert.equal(typeof errData.error.offset, 'number');
    assert.equal(typeof errData.error.line, 'number');
    assert.equal(typeof errData.error.column, 'number');

    const crossOrigin = await request(port, {
      method: 'POST',
      reqPath: '/api/render',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ tex: 'x', mode: 'inline' }),
    });
    assert.equal(crossOrigin.status, 403);

    const wrongType = await request(port, {
      method: 'POST',
      reqPath: '/api/render',
      headers: { 'Content-Type': 'text/plain' },
      body: 'x',
    });
    assert.equal(wrongType.status, 415);

    const badHost = await request(port, {
      reqPath: '/api/health',
      headers: { Host: 'evil.example:4173' },
    });
    assert.equal(badHost.status, 403);
  });

  test('app.js and worker.js use local worker rendering, reject document echo, and avoid innerHTML/eval', async () => {
    const appJs = await fs.readFile(path.join(ROOT, 'example/app.js'), 'utf8');
    const workerJs = await fs.readFile(path.join(ROOT, 'example/worker.js'), 'utf8');

    assert.doesNotMatch(appJs, /fetch\s*\(\s*['"]\/api\/render['"]/);
    assert.doesNotMatch(appJs, /\.innerHTML\b/);
    assert.doesNotMatch(appJs, /\bnew Function\b|\beval\s*\(/);
    assert.doesNotMatch(workerJs, /\bnew Function\b|\beval\s*\(/);
    assert.match(appJs, /new Worker\(['"]\/worker\.js['"]/);
    assert.match(workerJs, /import\s+\{\s*load\s*\}\s+from\s+['"]\/browser\.mjs['"]/);
    assert.match(workerJs, /validateDocumentOutput/);
    assert.match(workerJs, /ECHO_DOCUMENT_OUTPUT/);
    assert.doesNotMatch(appJs, /reflects the current return path only/i, 'must not present echoed doc timing');
    // M6-Med #15/#16/#17 structural guards
    assert.match(appJs, /child\.hasAttribute\('charset'\)/, 'injectHeadNodes must keep <meta charset> first');
    assert.match(appJs, /head\.appendChild\(styleEl\)/, 'injectHeadNodes must append embedded font after meta tags');
    assert.match(appJs, /editorBoundMode/, 'setMode must track editorBoundMode across async article fetch');
    assert.match(appJs, /benchRunSeq/, 'runBenchmark/cancelBenchmark must guard state with monotonic sequence');
    const serverJs = await fs.readFile(path.join(ROOT, 'example/playground.mjs'), 'utf8');
    assert.match(serverJs, /execArgv:\s*\[\]/, 'worker pool must isolate execArgv');
  });

  test('example/article.tex is coherent, mathematically accurate, uses labels/refs, and parses cleanly in Blood', async () => {
    const tex = await fs.readFile(path.join(ROOT, 'example/article.tex'), 'utf8');

    assert.match(tex, /e\^\{-2\\pi i x \\xi\}/, 'uses exp(-2πixξ) convention');
    assert.match(tex, /e\^\{-\\pi x\^2\}/, 'identifies self-dual function exp(-πx²)');
    assert.match(tex, /e\^\{-\\pi \\xi\^2\}/, 'shows self-dual transform exp(-πξ²)');
    assert.match(tex, /\\sigma\s*\\sqrt\{2\\pi\}/, 'explicitly includes σ√(2π)');
    assert.match(tex, /\(x\s*-\s*\\mu\)\^2/, 'explicitly includes (x-μ)²');
    assert.match(tex, /2\\sigma\^2/, 'explicitly includes 2σ²');
    assert.match(tex, /\\label\{eq:/, 'includes labeled equations');
    assert.match(tex, /\\eqref\{eq:/, 'includes equation cross-references');
    assert.match(tex, /\\ref\{sec:/, 'includes section cross-reference');
    assert.match(tex, /\\varphi\(x\)\\,?\\varphi\(1\s*-\s*x\)/, 'constructs compactly supported bump via φ(x)φ(1-x)');
    assert.match(tex, /\\emph\{not\}\s+compactly\s+supported/i, 'explicitly notes φ alone is not compactly supported');
    assert.doesNotMatch(tex, /A compactly supported substitute[^.]*\\varphi/i, 'must not falsely claim φ alone is compactly supported');
    assert.doesNotMatch(tex, /\\sin x\/x|\\frac\{\\sin x\}\{x\}/, 'no unrelated filler infinite product');

    // Every display and inline math expression in article.tex must parse cleanly in Blood.
    const eqMatches = [
      ...[...tex.matchAll(/\\begin\{equation\}([\s\S]*?)\\end\{equation\}/g)].map((m) => ({
        tex: m[1].replace(/\\label\{[^}]*\}/g, '').trim(),
        display: true,
      })),
      ...[...tex.matchAll(/\\begin\{align\*?\}([\s\S]*?)\\end\{align\*?\}/g)].map((m) => ({
        tex: m[0].replace(/\\label\{[^}]*\}/g, '').trim(),
        display: true,
      })),
      ...[...tex.matchAll(/\\\[([\s\S]*?)\\\]/g)].map((m) => ({
        tex: m[1].trim(),
        display: true,
      })),
    ];
    const inlineMatches = [...tex.matchAll(/\$([^$]+)\$/g)].map((m) => ({
      tex: m[1].trim(),
      display: false,
    }));

    assert.ok(eqMatches.length >= 6, 'expected display equations and aligned derivations in article.tex');
    assert.ok(inlineMatches.length >= 18, 'expected rich inline expressions in article.tex');

    for (const item of [...eqMatches, ...inlineMatches]) {
      const out = renderToString(item.tex, { displayMode: item.display });
      assert.match(out, /^<math[\s>]/, `expected <math> for: ${item.tex}`);
      assert.doesNotMatch(out, /<merror[\s>]/, `unexpected <merror> for: ${item.tex}`);
    }
  });

  test('corpus mixed suite yields non-empty MathML in both Blood and KaTeX', () => {
    for (const f of FORMULAS) {
      const bloodOut = renderToString(f.tex, { displayMode: f.display });
      assert.ok(bloodOut.length > 0 && bloodOut.includes('<math') && !bloodOut.includes('<merror>'));

      const katexOut = katex.renderToString(f.tex, {
        displayMode: f.display,
        output: 'mathml',
        throwOnError: true,
      });
      assert.ok(katexOut.length > 0 && katexOut.includes('<math') && !katexOut.includes('katex-error'));
    }
  });
});
