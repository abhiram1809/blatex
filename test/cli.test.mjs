import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { renderDocument } from '../index.mjs';
import { findBrowserExecutable, isPdfBuffer } from '../lib/pdf.mjs';
import { hasEmbeddedMathFont } from '../lib/typography.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const BIN = path.join(ROOT, 'bin', 'blatex.mjs');
const TMP_ROOT = path.join(ROOT, 'tmp', 'pdfqa', 'cli-test');
const MAX_INPUT_BYTES = 4 * 1024 * 1024;

function runCli(args, { input = null, env = {}, timeout = 30_000 } = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [BIN, ...args],
      {
        cwd: ROOT,
        encoding: 'buffer',
        env: { ...process.env, ...env },
        timeout,
      },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ''),
          stderr: Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr ?? ''),
        });
      },
    );
    if (input !== null) {
      child.stdin.end(input);
    } else {
      child.stdin.end();
    }
  });
}

function tryExec(cmd, args, input) {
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

describe('blatex CLI', () => {
  before(() => {
    fs.mkdirSync(TMP_ROOT, { recursive: true });
  });

  after(() => {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  });

  test('has executable shebang and prints useful --help', async () => {
    const head = fs.readFileSync(BIN, 'utf8').split('\n', 1)[0];
    assert.equal(head, '#!/usr/bin/env node');
    if (process.platform !== 'win32') {
      fs.accessSync(BIN, fs.constants.X_OK);
    }

    const res = await runCli(['--help']);
    assert.equal(res.code, 0);
    const out = res.stdout.toString('utf8');
    assert.match(out, /--inline/);
    assert.match(out, /--display/);
    assert.match(out, /--document/);
    assert.match(out, /--pdf/);
    assert.match(out, /--format/);
    assert.match(out, /--margin/);
    assert.match(out, /--scale/);
    assert.match(out, /--output/);
    assert.match(out, /--version/);
    assert.match(out, /BLATEX_CHROME/);
    assert.match(out, /STIX Two Math/);
    assert.equal(res.stderr.length, 0);

    const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    for (const flag of ['-v', '--version']) {
      const verRes = await runCli([flag]);
      assert.equal(verRes.code, 0);
      assert.equal(verRes.stdout.toString('utf8'), `blatex ${pkgVersion}\n`);
      assert.equal(verRes.stderr.length, 0);
    }
  });

  test('renders inline and display MathML with no browser and no stdout chatter', async () => {
    const env = { BLATEX_CHROME: '/nonexistent/chrome-binary' };

    const inline = await runCli(['--inline', 'x^2 + y^2'], { env });
    assert.equal(inline.code, 0);
    assert.equal(inline.stderr.length, 0);
    const inlineOut = inline.stdout.toString('utf8');
    assert.ok(inlineOut.startsWith('<math '), `unexpected prefix: ${inlineOut.slice(0, 40)}`);
    assert.ok(inlineOut.endsWith('</math>'));
    assert.doesNotMatch(inlineOut, /display="block"/);

    const display = await runCli(['--display', '\\frac{1}{2}'], { env });
    assert.equal(display.code, 0);
    assert.equal(display.stderr.length, 0);
    const displayOut = display.stdout.toString('utf8');
    assert.ok(displayOut.startsWith('<math '));
    assert.match(displayOut, /display="block"/);
    assert.ok(displayOut.endsWith('</math>'));

    const neg = await runCli(['--inline', '--', '-x^2'], { env });
    assert.equal(neg.code, 0);
    assert.ok(neg.stdout.toString('utf8').startsWith('<math '));
  });

  test('reads from stdin and from file paths, and writes atomically with -o', async () => {
    const stdinRes = await runCli(['--display', '-'], { input: Buffer.from('a + b = c', 'utf8') });
    assert.equal(stdinRes.code, 0);
    assert.match(stdinRes.stdout.toString('utf8'), /display="block"/);

    const pipedRes = await runCli(['--inline'], { input: Buffer.from('e^{i\\pi}+1=0', 'utf8') });
    assert.equal(pipedRes.code, 0);
    assert.ok(pipedRes.stdout.toString('utf8').startsWith('<math '));

    const texFile = path.join(TMP_ROOT, 'formula.tex');
    const outFile = path.join(TMP_ROOT, 'formula.mml');
    fs.writeFileSync(texFile, '\\sqrt{\\pi}', 'utf8');

    const fileRes = await runCli(['--display', '-f', texFile, '-o', outFile]);
    assert.equal(fileRes.code, 0);
    assert.equal(fileRes.stdout.length, 0);
    const written = fs.readFileSync(outFile, 'utf8');
    assert.ok(written.startsWith('<math '));
    assert.match(written, /display="block"/);
    assert.ok(written.endsWith('</math>'));
  });

  test('rejects invalid UTF-8 bytes without overwriting existing output file', async () => {
    const sentinel = 'KEEP_ME_SAFE_UTF8';
    const outFile = path.join(TMP_ROOT, 'preserve-utf8.mml');
    fs.writeFileSync(outFile, sentinel, 'utf8');

    const badBytes = Buffer.from([0x78, 0x20, 0xff, 0xfe, 0x80]);
    const stdinRes = await runCli(['--inline', '-o', outFile], { input: badBytes });
    assert.notEqual(stdinRes.code, 0);
    assert.match(stdinRes.stderr.toString('utf8'), /Invalid UTF-8/i);
    assert.equal(fs.readFileSync(outFile, 'utf8'), sentinel);

    const badFile = path.join(TMP_ROOT, 'invalid.tex');
    fs.writeFileSync(badFile, badBytes);
    const fileRes = await runCli(['--inline', '-f', badFile, '-o', outFile]);
    assert.notEqual(fileRes.code, 0);
    assert.match(fileRes.stderr.toString('utf8'), /Invalid UTF-8/i);
    assert.equal(fs.readFileSync(outFile, 'utf8'), sentinel);
  });

  test('enforces engine-aligned 4 MiB input limit on file and stdin', async () => {
    const oversizeBuf = Buffer.alloc(MAX_INPUT_BYTES + 1, 0x61); // 'a'
    const bigFile = path.join(TMP_ROOT, 'too-big.tex');
    fs.writeFileSync(bigFile, oversizeBuf);

    const fileRes = await runCli(['--inline', '-f', bigFile]);
    assert.equal(fileRes.code, 1);
    assert.match(fileRes.stderr.toString('utf8'), /4 MiB/);

    const stdinRes = await runCli(['--inline'], { input: oversizeBuf });
    assert.equal(stdinRes.code, 1);
    assert.match(stdinRes.stderr.toString('utf8'), /4 MiB/);

    if (process.platform !== 'win32' && fs.existsSync('/dev/zero')) {
      const devZeroRes = await runCli(['--inline', '-f', '/dev/zero']);
      assert.equal(devZeroRes.code, 1);
      assert.match(devZeroRes.stderr.toString('utf8'), /not a regular file/i);

      // Positional non-regular file must also be rejected, never rendered as TeX or misreported.
      const posDevZero = await runCli(['--inline', '/dev/zero']);
      assert.equal(posDevZero.code, 1);
      assert.match(posDevZero.stderr.toString('utf8'), /not a regular file/i);

      // Overwriting an existing 0600 file must preserve its restrictive permissions.
      const privateOut = path.join(TMP_ROOT, 'private-out.mml');
      fs.writeFileSync(privateOut, 'old', { mode: 0o600 });
      fs.chmodSync(privateOut, 0o600);
      const privRes = await runCli(['--inline', '-e', 'x^2', '-o', privateOut]);
      assert.equal(privRes.code, 0);
      assert.equal(fs.statSync(privateOut).mode & 0o777, 0o600);
    }
  });

  test('reports line/column on parse error, sanitizes control chars, and preserves output file', async () => {
    const sentinel = 'KEEP_ME_SAFE_PARSE';
    const outFile = path.join(TMP_ROOT, 'preserve-parse.mml');
    fs.writeFileSync(outFile, sentinel, 'utf8');

    const badTex = 'x + 1\n\\frac{a}{';
    const res = await runCli(['--inline', '-o', outFile], { input: Buffer.from(badTex, 'utf8') });
    assert.notEqual(res.code, 0);
    const stderr = res.stderr.toString('utf8');
    assert.match(stderr, /<stdin>:2:\d+: error:/);
    assert.equal(fs.readFileSync(outFile, 'utf8'), sentinel);

    const escRes = await runCli(['--document', 'bad\x1b[31mfile.tex']);
    assert.notEqual(escRes.code, 0);
    assert.ok(!escRes.stderr.includes(0x1b), 'stderr must not contain raw ESC byte');
  });

  test('rejects conflicting flags, PDF flags outside --pdf, CSS injection, and bad numbers', async () => {
    const conflict = await runCli(['--inline', '--pdf', 'x']);
    assert.equal(conflict.code, 2);

    const unknown = await runCli(['--not-a-flag']);
    assert.equal(unknown.code, 2);

    const missing = await runCli(['--document', 'does-not-exist.tex']);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr.toString('utf8'), /not found/i);

    const pdfOnly = await runCli(['--inline', '--format', 'Letter', 'x']);
    assert.equal(pdfOnly.code, 2);

    const emptyFileFlag = await runCli(['--inline', '--file=']);
    assert.equal(emptyFileFlag.code, 2);

    const articlePath = path.join(ROOT, 'example', 'article.tex');
    for (const badArgs of [
      ['--pdf', '--format', 'A4; } body { background: red }', articlePath],
      ['--pdf', '--margin', '20mm; color: red', articlePath],
      ['--pdf', '--margin', '20mm 15mm 10mm 5mm 1mm', articlePath],
      ['--pdf', '--scale', 'NaN', articlePath],
      ['--pdf', '--scale', 'Infinity', articlePath],
      ['--pdf', '--scale', '1e0', articlePath],
      ['--pdf', '--scale', '0', articlePath],
      ['--pdf', '--scale', '2.5', articlePath],
      ['--pdf', '--scale', '-1', articlePath],
      ['--pdf', '--scale=', articlePath],
    ]) {
      const res = await runCli(badArgs);
      assert.equal(res.code, 2, `expected exit 2 for ${badArgs.join(' ')}, got ${res.code}: ${res.stderr}`);
    }
  });

  test('--document embeds self-contained STIX Two Math font and OFL notice (or guards raw TeX)', async () => {
    const articlePath = path.join(ROOT, 'example', 'article.tex');
    const source = fs.readFileSync(articlePath, 'utf8');
    const outFile = path.join(TMP_ROOT, 'article.html');
    const sentinel = 'EXISTING_ARTICLE_HTML';
    fs.writeFileSync(outFile, sentinel, 'utf8');

    const probe = renderDocument(source);
    const res = await runCli(['--document', articlePath, '-o', outFile]);

    if (probe.trim() === source.trim() || !/<html\b/i.test(probe)) {
      assert.notEqual(res.code, 0);
      assert.match(res.stderr.toString('utf8'), /raw TeX|document rendering/i);
      assert.equal(fs.readFileSync(outFile, 'utf8'), sentinel);
    } else {
      assert.equal(res.code, 0);
      const html = fs.readFileSync(outFile, 'utf8');
      assert.match(html, /<html\b/i);
      assert.match(html, /<math\b/i);
      assert.ok(hasEmbeddedMathFont(html), '--document HTML must embed STIX Two Math');
      assert.match(html, /data:font\/woff2;base64,/);
      assert.match(html, /SIL OPEN FONT LICENSE Version 1\.1/);
      assert.match(html, /Copyright 2001-2021 The STIX Fonts Project Authors/);
      assert.equal(
        html.match(/data-blatex-font="stix-two-math"/g)?.length,
        1,
        'font style block must appear exactly once',
      );
    }
  });
});

const browserPath = findBrowserExecutable();
const articleTex = fs.readFileSync(path.join(ROOT, 'example', 'article.tex'), 'utf8');
const probedArticle = renderDocument(articleTex);
const realDocEnabled = probedArticle.trim() !== articleTex.trim() && /<html\b/i.test(probedArticle);

describe(
  'blatex CLI --pdf integration',
  { skip: (!browserPath && 'No local Chrome/Chromium found') || (!realDocEnabled && 'renderDocument not enabled') },
  () => {
    before(() => {
      fs.mkdirSync(TMP_ROOT, { recursive: true });
    });

    after(() => {
      fs.rmSync(TMP_ROOT, { recursive: true, force: true });
    });

    test('honors --format Letter, --margin, and --no-page-numbers and embeds STIX Two Math', async () => {
      const articlePath = path.join(ROOT, 'example', 'article.tex');
      const letterPdf = path.join(TMP_ROOT, 'letter-nonum.pdf');
      const defaultPdf = path.join(TMP_ROOT, 'default-a4.pdf');

      const letterRes = await runCli([
        '--pdf',
        '--format',
        'Letter',
        '--margin',
        '18mm 16mm',
        '--no-page-numbers',
        articlePath,
        '-o',
        letterPdf,
      ]);
      assert.equal(letterRes.code, 0, letterRes.stderr.toString('utf8'));
      const letterBuf = fs.readFileSync(letterPdf);
      assert.ok(isPdfBuffer(letterBuf));

      const letterInfo = tryExec('pdfinfo', [letterPdf]);
      if (letterInfo) {
        assert.match(letterInfo, /612\s*x\s*792\s*pts/, `expected Letter page size, got:\n${letterInfo}`);
      }
      const letterText = tryExec('pdftotext', ['-layout', letterPdf, '-']);
      if (letterText !== null) {
        assert.match(letterText, /The Gaussian Integral and Fourier Duality/);
        const lastNonEmpty = letterText
          .split('\f')[0]
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .at(-1);
        assert.notEqual(lastNonEmpty, '1', '--no-page-numbers must suppress footer page number "1"');
      }
      const letterFonts = tryExec('pdffonts', [letterPdf]);
      if (letterFonts !== null) {
        assert.match(letterFonts, /STIX\s*Two\s*Math|STIXTwoMath/i, `expected STIX Two Math in PDF:\n${letterFonts}`);
      }

      const defaultRes = await runCli(['--pdf', articlePath, '-o', defaultPdf]);
      assert.equal(defaultRes.code, 0, defaultRes.stderr.toString('utf8'));
      const defaultInfo = tryExec('pdfinfo', [defaultPdf]);
      if (defaultInfo) {
        assert.match(defaultInfo, /A4/i, `expected default A4 page size, got:\n${defaultInfo}`);
      }
      const defaultText = tryExec('pdftotext', ['-layout', defaultPdf, '-']);
      if (defaultText !== null) {
        const page1Lines = defaultText
          .split('\f')[0]
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        assert.equal(page1Lines.at(-1), '1', 'default PDF should render footer page number "1"');
      }
      const defaultFonts = tryExec('pdffonts', [defaultPdf]);
      if (defaultFonts !== null) {
        assert.match(defaultFonts, /STIX\s*Two\s*Math|STIXTwoMath/i);
      }
    });
  },
);
