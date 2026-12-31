#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { VERSION } from '../lib/version.mjs';

// Align with engine MAX_INPUT (4 MiB) in lib/engine.mjs.
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const DECIMAL_NUMBER_RE = /^\d+(?:\.\d+)?$/;

const HELP_TEXT = `blatex - Render TeX math to MathML and LaTeX articles to HTML or PDF

Usage:
  blatex [options] [input]
  blatex --pdf [options] <article.tex> -o <article.pdf>
  cat formula.tex | blatex --display
  blatex --inline 'x^2 + y^2 = z^2'

Modes (choose at most one; default: --inline):
  --inline                 Render TeX math as inline MathML
  --display                Render TeX math as display MathML (display="block")
  --document               Render a LaTeX article to self-contained HTML
                           (embeds STIX Two Math font with SIL OFL 1.1 notice)
  --pdf                    Render a LaTeX article to PDF via local Chrome/Chromium

Input / Output:
  -f, --file <path>        Read input from file (use "-" for stdin)
  -e, --expr <tex>         Treat argument directly as TeX source
  -o, --output <path>      Write output atomically to file (use "-" for stdout)
                           Existing output files are left untouched on any error
  --                       Stop option parsing (for expressions starting with "-")

PDF Options (only used with --pdf):
  --chrome <path>          Explicit path to Chrome/Chromium executable
  --executable-path <path> Alias for --chrome
  --no-page-numbers        Disable CSS @page page numbering
  --no-prefer-css-page-size
                           Let Chromium page/margin options override CSS @page
  --format <name>          Page format (A0-A6, Letter, Legal, Tabloid, Ledger)
  --margin <lengths>       1-4 space-separated margins (e.g. "20mm" or "20mm 15mm")
  --scale <number>         Print scale factor between 0.1 and 2

Other:
  -v, --version            Show blatex version and exit
  -h, --help               Show this help text and exit

Environment (for --pdf):
  BLATEX_CHROME, CHROME_PATH, CHROMIUM_PATH,
  CHROME_EXECUTABLE_PATH, PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  BLATEX_NO_SANDBOX=1      Pass --no-sandbox when required by container policy

Exit codes:
  0  Success
  1  Input, UTF-8, parse, render, browser, PDF, or I/O error
  2  Invalid CLI usage or options

Examples:
  blatex 'e^{i\\pi} + 1 = 0'
  blatex --display '\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}'
  blatex --document example/article.tex -o build/article.html
  blatex --pdf example/article.tex -o build/article.pdf
  blatex --pdf --format Letter --margin "20mm 18mm" example/article.tex -o build/letter.pdf
  printf '%s' '\\frac{a}{b}' | blatex --display -
`;

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

class CliError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliError';
  }
}

/**
 * Strip/escape C0, DEL, and C1 control characters so untrusted input or filenames
 * cannot inject terminal escape sequences into stderr diagnostics.
 */
function sanitizeText(value) {
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, (ch) => {
    const code = ch.charCodeAt(0);
    return `\\x${code.toString(16).padStart(2, '0')}`;
  }).replace(/[\r\n\t]+/g, ' ');
}

function parseStrictDecimal(raw, flag) {
  const trimmed = raw.trim();
  if (!DECIMAL_NUMBER_RE.test(trimmed)) {
    throw new UsageError(`Option ${flag} must be a valid decimal number, got "${sanitizeText(raw)}"`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    throw new UsageError(`Option ${flag} must be a finite number, got "${sanitizeText(raw)}"`);
  }
  return value;
}

function parseArgs(argv) {
  const opts = {
    mode: null,
    file: null,
    expr: null,
    output: null,
    executablePath: null,
    pageNumbers: true,
    preferCSSPageSize: true,
    format: null,
    margin: null,
    scale: null,
    usedPdfOptions: [],
    help: false,
    version: false,
    positionals: [],
  };

  function setMode(next) {
    if (opts.mode && opts.mode !== next) {
      throw new UsageError(`Conflicting mode flags: --${opts.mode} and --${next}`);
    }
    opts.mode = next;
  }

  function recordPdfOption(flag) {
    opts.usedPdfOptions.push(flag);
  }

  function requireValue(flag, args, index) {
    const value = args[index];
    if (value === undefined) {
      throw new UsageError(`Option ${flag} requires a value`);
    }
    return value;
  }

  function requireNonEmpty(flag, value) {
    if (value === '') {
      throw new UsageError(`Option ${flag} cannot be empty`);
    }
    return value;
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      opts.positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      opts.version = true;
      continue;
    }
    if (arg === '--inline') {
      setMode('inline');
      continue;
    }
    if (arg === '--display') {
      setMode('display');
      continue;
    }
    if (arg === '--document') {
      setMode('document');
      continue;
    }
    if (arg === '--pdf') {
      setMode('pdf');
      continue;
    }
    if (arg === '--no-page-numbers') {
      opts.pageNumbers = false;
      recordPdfOption('--no-page-numbers');
      continue;
    }
    if (arg === '--no-prefer-css-page-size') {
      opts.preferCSSPageSize = false;
      recordPdfOption('--no-prefer-css-page-size');
      continue;
    }
    if (arg === '-f' || arg === '--file') {
      if (opts.file !== null || opts.expr !== null) {
        throw new UsageError('Specify at most one of --file or --expr');
      }
      opts.file = requireNonEmpty(arg, requireValue(arg, argv, ++i));
      continue;
    }
    if (arg.startsWith('--file=')) {
      if (opts.file !== null || opts.expr !== null) {
        throw new UsageError('Specify at most one of --file or --expr');
      }
      opts.file = requireNonEmpty('--file', arg.slice('--file='.length));
      continue;
    }
    if (arg === '-e' || arg === '--expr') {
      if (opts.file !== null || opts.expr !== null) {
        throw new UsageError('Specify at most one of --file or --expr');
      }
      opts.expr = requireValue(arg, argv, ++i);
      continue;
    }
    if (arg.startsWith('--expr=')) {
      if (opts.file !== null || opts.expr !== null) {
        throw new UsageError('Specify at most one of --file or --expr');
      }
      opts.expr = arg.slice('--expr='.length);
      continue;
    }
    if (arg === '-o' || arg === '--output') {
      opts.output = requireNonEmpty(arg, requireValue(arg, argv, ++i));
      continue;
    }
    if (arg.startsWith('--output=')) {
      opts.output = requireNonEmpty('--output', arg.slice('--output='.length));
      continue;
    }
    if (arg === '--chrome' || arg === '--executable-path') {
      opts.executablePath = requireNonEmpty(arg, requireValue(arg, argv, ++i));
      recordPdfOption(arg);
      continue;
    }
    if (arg.startsWith('--chrome=')) {
      opts.executablePath = requireNonEmpty('--chrome', arg.slice('--chrome='.length));
      recordPdfOption('--chrome');
      continue;
    }
    if (arg.startsWith('--executable-path=')) {
      opts.executablePath = requireNonEmpty('--executable-path', arg.slice('--executable-path='.length));
      recordPdfOption('--executable-path');
      continue;
    }
    if (arg === '--format') {
      opts.format = requireNonEmpty('--format', requireValue(arg, argv, ++i));
      recordPdfOption('--format');
      continue;
    }
    if (arg.startsWith('--format=')) {
      opts.format = requireNonEmpty('--format', arg.slice('--format='.length));
      recordPdfOption('--format');
      continue;
    }
    if (arg === '--margin') {
      opts.margin = requireNonEmpty('--margin', requireValue(arg, argv, ++i));
      recordPdfOption('--margin');
      continue;
    }
    if (arg.startsWith('--margin=')) {
      opts.margin = requireNonEmpty('--margin', arg.slice('--margin='.length));
      recordPdfOption('--margin');
      continue;
    }
    if (arg === '--scale') {
      const raw = requireNonEmpty('--scale', requireValue(arg, argv, ++i));
      opts.scale = parseStrictDecimal(raw, '--scale');
      recordPdfOption('--scale');
      continue;
    }
    if (arg.startsWith('--scale=')) {
      const raw = requireNonEmpty('--scale', arg.slice('--scale='.length));
      opts.scale = parseStrictDecimal(raw, '--scale');
      recordPdfOption('--scale');
      continue;
    }
    if (arg === '-') {
      opts.positionals.push(arg);
      continue;
    }
    if (arg.startsWith('-')) {
      throw new UsageError(`Unknown option: ${sanitizeText(arg)}`);
    }
    opts.positionals.push(arg);
  }

  if (opts.help || opts.version) return opts;

  opts.mode = opts.mode ?? 'inline';

  if (opts.mode !== 'pdf' && opts.usedPdfOptions.length > 0) {
    throw new UsageError(
      `Option ${opts.usedPdfOptions[0]} can only be used with --pdf`,
    );
  }
  if ((opts.file !== null || opts.expr !== null) && opts.positionals.length > 0) {
    throw new UsageError('Do not mix positional input with --file or --expr');
  }
  if (opts.positionals.length > 1) {
    throw new UsageError('Expected at most one input argument');
  }

  return opts;
}

function decodeUtf8Strict(buffer, label) {
  try {
    return utf8Decoder.decode(buffer);
  } catch {
    throw new CliError(`Invalid UTF-8 byte sequence in ${sanitizeText(label)}`);
  }
}

function readFileStrict(filePath) {
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);
  let fd;
  try {
    fd = fs.openSync(filePath, openFlags);
  } catch (err) {
    throw new CliError(`Cannot read input file "${sanitizeText(filePath)}": ${sanitizeText(err.code || err.message)}`);
  }
  try {
    const stat = fs.fstatSync(fd);
    if (stat.isDirectory()) {
      throw new CliError(`Input path is a directory: "${sanitizeText(filePath)}"`);
    }
    if (!stat.isFile()) {
      throw new CliError(`Input path is not a regular file: "${sanitizeText(filePath)}"`);
    }
    if (stat.size > MAX_INPUT_BYTES) {
      throw new CliError(`Input file exceeds ${MAX_INPUT_BYTES} bytes (4 MiB): "${sanitizeText(filePath)}"`);
    }
    const chunks = [];
    let total = 0;
    const chunkBuf = Buffer.allocUnsafe(65536);
    for (;;) {
      const remaining = MAX_INPUT_BYTES + 1 - total;
      const toRead = Math.min(chunkBuf.length, remaining);
      const n = fs.readSync(fd, chunkBuf, 0, toRead, null);
      if (n === 0) break;
      total += n;
      if (total > MAX_INPUT_BYTES) {
        throw new CliError(`Input file exceeds ${MAX_INPUT_BYTES} bytes (4 MiB): "${sanitizeText(filePath)}"`);
      }
      chunks.push(Buffer.from(chunkBuf.subarray(0, n)));
    }
    const buf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
    return { source: decodeUtf8Strict(buf, filePath), label: filePath };
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore close error
    }
  }
}

async function readStdinStrict() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > MAX_INPUT_BYTES) {
      throw new CliError(`Stdin input exceeds ${MAX_INPUT_BYTES} bytes (4 MiB)`);
    }
    chunks.push(buf);
  }
  return { source: decodeUtf8Strict(Buffer.concat(chunks, total), '<stdin>'), label: '<stdin>' };
}

function statSafe(filePath) {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

async function readInput(opts) {
  if (opts.expr !== null) {
    if (Buffer.byteLength(opts.expr, 'utf8') > MAX_INPUT_BYTES) {
      throw new CliError(`Expression input exceeds ${MAX_INPUT_BYTES} bytes (4 MiB)`);
    }
    return { source: opts.expr, label: '<arg>' };
  }
  if (opts.file !== null) {
    if (opts.file === '-') return readStdinStrict();
    return readFileStrict(opts.file);
  }
  if (opts.positionals.length === 1) {
    const arg = opts.positionals[0];
    if (arg === '-') return readStdinStrict();
    const stat = statSafe(arg);
    if (stat) {
      if (stat.isDirectory()) {
        throw new CliError(`Input path is a directory: "${sanitizeText(arg)}"`);
      }
      if (!stat.isFile()) {
        throw new CliError(`Input path is not a regular file: "${sanitizeText(arg)}"`);
      }
      return readFileStrict(arg);
    }
    if (opts.mode === 'document' || opts.mode === 'pdf') {
      if (/[\\\r\n]/.test(arg)) {
        if (Buffer.byteLength(arg, 'utf8') > MAX_INPUT_BYTES) {
          throw new CliError(`Input exceeds ${MAX_INPUT_BYTES} bytes (4 MiB)`);
        }
        return { source: arg, label: '<arg>' };
      }
      throw new CliError(`Input file not found: "${sanitizeText(arg)}"`);
    }
    if (Buffer.byteLength(arg, 'utf8') > MAX_INPUT_BYTES) {
      throw new CliError(`Input exceeds ${MAX_INPUT_BYTES} bytes (4 MiB)`);
    }
    return { source: arg, label: '<arg>' };
  }
  if (!process.stdin.isTTY) {
    return readStdinStrict();
  }
  throw new UsageError('No input provided. Pass a TeX expression, file path, or pipe stdin (see --help).');
}

function lstatSafe(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch {
    return null;
  }
}

function writeFileAtomic(outputPath, data) {
  const resolved = path.resolve(outputPath);
  const existing = statSafe(resolved);
  if (existing && existing.isDirectory()) {
    throw new CliError(`Output path is a directory: "${sanitizeText(outputPath)}"`);
  }
  const existingLstat = lstatSafe(resolved);
  const preserveMode =
    existingLstat && existingLstat.isFile() ? existingLstat.mode & 0o777 : null;

  const dir = path.dirname(resolved);
  if (!statSafe(dir)?.isDirectory()) {
    throw new CliError(`Output directory does not exist: "${sanitizeText(dir)}"`);
  }

  const tmpName = `.blatex-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');

  let fd;
  try {
    fd = fs.openSync(tmpPath, 'wx', 0o666);
    if (preserveMode !== null && process.platform !== 'win32') {
      fs.fchmodSync(fd, preserveMode);
    }
    fs.writeFileSync(fd, payload);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error during cleanup
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore unlink error if temp file was never created
    }
    throw new CliError(
      `Failed to write output "${sanitizeText(outputPath)}": ${sanitizeText(err.code || err.message)}`,
    );
  }
}

function writeStdout(data) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const onError = (err) => {
      if (err && err.code === 'EPIPE') {
        resolve();
        return;
      }
      reject(err);
    };
    process.stdout.once('error', onError);
    process.stdout.write(payload, (err) => {
      process.stdout.removeListener('error', onError);
      if (err) onError(err);
      else resolve();
    });
  });
}

function formatError(err, label) {
  const safeLabel = sanitizeText(label || 'blatex');
  if (err && err.name === 'ParseError' && Number.isInteger(err.line) && Number.isInteger(err.column)) {
    const rawMsg = String(err.message || 'Parse error');
    const suffix = ` at line ${err.line}, column ${err.column}`;
    const cleanMsg = rawMsg.endsWith(suffix) ? rawMsg.slice(0, -suffix.length) : rawMsg;
    return `${safeLabel}:${err.line}:${err.column}: error: ${sanitizeText(cleanMsg)}\n`;
  }
  return `blatex: error: ${sanitizeText(err?.message ?? String(err))}\n`;
}

let currentInputLabel = 'blatex';

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    await writeStdout(HELP_TEXT);
    return 0;
  }
  if (opts.version) {
    await writeStdout(`blatex ${VERSION}\n`);
    return 0;
  }

  let validatedPdfOpts = null;
  if (opts.mode === 'pdf') {
    const { PdfError, normalizeMargin, normalizePageFormat, normalizeScale } = await import(
      '../lib/pdf.mjs'
    );
    try {
      validatedPdfOpts = {
        pageNumbers: opts.pageNumbers,
        preferCSSPageSize: opts.preferCSSPageSize,
      };
      if (opts.executablePath) validatedPdfOpts.executablePath = opts.executablePath;
      if (opts.format !== null) validatedPdfOpts.format = normalizePageFormat(opts.format);
      if (opts.margin !== null) validatedPdfOpts.margin = normalizeMargin(opts.margin);
      if (opts.scale !== null) validatedPdfOpts.scale = normalizeScale(opts.scale);
    } catch (err) {
      if (err instanceof PdfError) {
        throw new UsageError(err.message);
      }
      throw err;
    }
  }

  const { source, label } = await readInput(opts);
  currentInputLabel = label;
  let result;

  if (opts.mode === 'pdf') {
    const { renderPdf } = await import('../lib/pdf.mjs');
    result = await renderPdf(source, validatedPdfOpts);
  } else {
    const engine = await import('../index.mjs');
    if (opts.mode === 'inline') {
      result = engine.renderToString(source, { displayMode: false, throwOnError: true });
    } else if (opts.mode === 'display') {
      result = engine.renderToString(source, { displayMode: true, throwOnError: true });
    } else if (opts.mode === 'document') {
      const html = engine.renderDocument(source);
      const { assertRenderedHtml } = await import('../lib/pdf.mjs');
      const { embedMathFont } = await import('../lib/typography.mjs');
      result = embedMathFont(assertRenderedHtml(html, source));
    }
  }

  if (opts.output && opts.output !== '-') {
    writeFileAtomic(opts.output, result);
  } else {
    await writeStdout(result);
  }

  return 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    if (err instanceof UsageError) {
      process.stderr.write(`blatex: ${sanitizeText(err.message)}\nTry "blatex --help" for usage.\n`);
      process.exitCode = 2;
      return;
    }
    process.stderr.write(formatError(err, currentInputLabel));
    process.exitCode = 1;
  });
