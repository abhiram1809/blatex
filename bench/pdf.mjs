#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
  assertRenderedHtml,
  createPdfRenderer,
  findBrowserExecutable,
  isPdfBuffer,
  normalizeMargin,
  normalizePageFormat,
} from '../lib/pdf.mjs';
import { embedMathFont, hasEmbeddedMathFont } from '../lib/typography.mjs';
import { summarize } from './stats.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEFAULT_INPUT = path.join(ROOT, 'example', 'article.tex');
const DEFAULT_WASM = path.join(ROOT, 'dist', 'blatex.wasm');
const DEFAULT_FONT = path.join(ROOT, 'assets', 'stix-two-math.woff2');

const HELP_TEXT = `blatex PDF pipeline benchmark (separate from bench/run.mjs markup benchmark)

Usage:
  node bench/pdf.mjs [options]

Options:
  --quick                  Smoke settings (1 warmup, 5 runs; NOT publication quality)
  --runs <n>               Number of measured warmed sequential runs (default: 15)
  --warmup <n>             Number of untimed warmup runs after first PDF (default: 2)
  --input <path>           LaTeX article input (default: example/article.tex)
  --html-fixture <path>    Benchmark HTML->PDF stage only using a pre-rendered HTML
                           fixture (explicitly tagged mode: "html-fixture")
  --format <name>          Page format override matching CLI (e.g. A4, Letter)
  --margin <lengths>       Margin override matching CLI (e.g. "20mm" or "20mm 15mm")
  --no-page-numbers        Disable CSS @page page numbering
  --chrome <path>          Explicit Chrome/Chromium executable path
  --json <path>            Write full benchmark JSON (including raw samples) to path
  --save-pdf <path>        Save the validated PDF produced during warmup to path
  --help, -h               Show this help text

Measurements (reported separately, matching CLI with embedded STIX Two Math):
  1. coldStartup   Engine/WASM load + browser launch (no excluded parse probe)
  2. firstFullPdf  Cold first end-to-end render (Blood HTML + font embed + PDF)
  3. warmed        Sequential warmed-browser renders (median, MAD, PDFs/sec, raw)
`;

function parseArgs(argv) {
  const opts = {
    quick: false,
    runs: null,
    warmup: null,
    input: DEFAULT_INPUT,
    htmlFixture: null,
    format: null,
    margin: null,
    pageNumbers: true,
    executablePath: null,
    jsonPath: null,
    savePdfPath: null,
    help: false,
  };

  function reqVal(flag, i) {
    const val = argv[i];
    if (val === undefined || val === '') throw new Error(`Option ${flag} requires a value`);
    return val;
  }

  function parsePositiveInt(flag, raw, min = 1) {
    if (!/^\d+$/.test(raw)) throw new Error(`Option ${flag} must be an integer >= ${min}`);
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < min) {
      throw new Error(`Option ${flag} must be an integer >= ${min}`);
    }
    return n;
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--quick') {
      opts.quick = true;
    } else if (arg === '--no-page-numbers') {
      opts.pageNumbers = false;
    } else if (arg === '--runs') {
      opts.runs = parsePositiveInt(arg, reqVal(arg, ++i), 1);
    } else if (arg.startsWith('--runs=')) {
      opts.runs = parsePositiveInt('--runs', arg.slice('--runs='.length), 1);
    } else if (arg === '--warmup') {
      opts.warmup = parsePositiveInt(arg, reqVal(arg, ++i), 0);
    } else if (arg.startsWith('--warmup=')) {
      opts.warmup = parsePositiveInt('--warmup', arg.slice('--warmup='.length), 0);
    } else if (arg === '--input') {
      opts.input = path.resolve(reqVal(arg, ++i));
    } else if (arg.startsWith('--input=')) {
      opts.input = path.resolve(arg.slice('--input='.length));
    } else if (arg === '--html-fixture') {
      opts.htmlFixture = path.resolve(reqVal(arg, ++i));
    } else if (arg.startsWith('--html-fixture=')) {
      opts.htmlFixture = path.resolve(arg.slice('--html-fixture='.length));
    } else if (arg === '--format') {
      opts.format = normalizePageFormat(reqVal(arg, ++i));
    } else if (arg.startsWith('--format=')) {
      opts.format = normalizePageFormat(arg.slice('--format='.length));
    } else if (arg === '--margin') {
      opts.margin = normalizeMargin(reqVal(arg, ++i));
    } else if (arg.startsWith('--margin=')) {
      opts.margin = normalizeMargin(arg.slice('--margin='.length));
    } else if (arg === '--chrome' || arg === '--executable-path') {
      opts.executablePath = path.resolve(reqVal(arg, ++i));
    } else if (arg.startsWith('--chrome=')) {
      opts.executablePath = path.resolve(arg.slice('--chrome='.length));
    } else if (arg.startsWith('--executable-path=')) {
      opts.executablePath = path.resolve(arg.slice('--executable-path='.length));
    } else if (arg === '--json') {
      opts.jsonPath = path.resolve(reqVal(arg, ++i));
    } else if (arg.startsWith('--json=')) {
      opts.jsonPath = path.resolve(arg.slice('--json='.length));
    } else if (arg === '--save-pdf') {
      opts.savePdfPath = path.resolve(reqVal(arg, ++i));
    } else if (arg.startsWith('--save-pdf=')) {
      opts.savePdfPath = path.resolve(arg.slice('--save-pdf='.length));
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (opts.runs === null) opts.runs = opts.quick ? 5 : 15;
  if (opts.warmup === null) opts.warmup = opts.quick ? 1 : 2;
  return opts;
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function tryExec(cmd, args, options = {}) {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 5000,
      ...options,
    }).trim();
  } catch {
    return null;
  }
}

function detectBloodVersion() {
  for (const bin of [path.join(ROOT, '.tools', 'blood'), 'blood']) {
    const out = tryExec(bin, ['--version']);
    if (out) return out;
  }
  return null;
}

function readPackageVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version ?? null;
  } catch {
    return null;
  }
}

function readFileInfo(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    return { path: path.relative(ROOT, filePath), bytes: buf.byteLength, sha256: sha256Hex(buf) };
  } catch {
    return { path: path.relative(ROOT, filePath), bytes: null, sha256: null };
  }
}

function countMathTags(html) {
  const all = html.match(/<math\b/gi)?.length ?? 0;
  const display = html.match(/<math\b[^>]*\bdisplay\s*=\s*["']block["']/gi)?.length ?? 0;
  const errors = html.match(/<merror\b/gi)?.length ?? 0;
  return { total: all, display, errors };
}

function inspectPdf(pdfBuffer, inputTitle) {
  if (!isPdfBuffer(pdfBuffer)) {
    throw new Error('Validation failed: output is not a valid PDF (%PDF- / %%EOF missing)');
  }

  let pageCount = null;
  let pageSize = null;
  const infoOut = tryExec('pdfinfo', ['-'], { input: pdfBuffer });
  if (infoOut) {
    const pagesMatch = /^Pages:\s*(\d+)/m.exec(infoOut);
    if (pagesMatch) pageCount = Number(pagesMatch[1]);
    const sizeMatch = /^Page size:\s*(.+)$/m.exec(infoOut);
    if (sizeMatch) pageSize = sizeMatch[1].trim();
  }
  if (pageCount === null) {
    const pdfTextLatin1 = pdfBuffer.toString('latin1');
    const matches = pdfTextLatin1.match(/\/Type\s*\/Page\b(?!s)/g);
    pageCount = matches ? matches.length : 0;
  }
  if (!(pageCount >= 1)) {
    throw new Error('Validation failed: PDF contains zero pages');
  }

  let extractedTextLength = null;
  let titlePresent = null;
  const textOut = tryExec('pdftotext', ['-', '-'], { input: pdfBuffer });
  if (textOut !== null) {
    extractedTextLength = textOut.length;
    if (extractedTextLength === 0) {
      throw new Error('Validation failed: pdftotext extracted zero characters from PDF');
    }
    if (inputTitle) {
      const normalizedPdf = textOut.replace(/\s+/g, ' ');
      titlePresent = normalizedPdf.includes(inputTitle);
      if (!titlePresent) {
        throw new Error(`Validation failed: PDF text is missing expected title "${inputTitle}"`);
      }
    }
  }

  let fonts = null;
  let stixFontEmbedded = null;
  const fontsOut = tryExec('pdffonts', ['-'], { input: pdfBuffer });
  if (fontsOut !== null) {
    fonts = fontsOut
      .split(/\r?\n/)
      .slice(2)
      .map((line) => line.trim())
      .filter(Boolean);
    stixFontEmbedded = /STIX\s*Two\s*Math|STIXTwoMath/i.test(fontsOut);
    if (!stixFontEmbedded) {
      throw new Error('Validation failed: PDF does not embed STIX Two Math (check pdffonts output)');
    }
  }

  return {
    validPdfHeaderAndTrailer: true,
    pageCount,
    pageSize,
    extractedTextLength,
    titlePresent,
    stixFontEmbedded,
    fontCount: fonts ? fonts.length : null,
  };
}

function extractTexTitle(source) {
  const match = /\\title\{([^}]+)\}/.exec(source);
  return match ? match[1].trim() : null;
}

function collectSystemMeta() {
  const cpus = os.cpus();
  const gitCommit = tryExec('git', ['-C', ROOT, 'rev-parse', 'HEAD']);
  const gitDirtyRaw = tryExec('git', ['-C', ROOT, 'status', '--porcelain']);
  return {
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    cpuModel: cpus[0]?.model ?? null,
    cpuCores: cpus.length,
    totalMemBytes: os.totalmem(),
    loadAvg: os.loadavg(),
    nodeVersion: process.version,
    v8Version: process.versions.v8,
    gitCommit,
    gitDirty: gitDirtyRaw === null ? null : gitDirtyRaw.length > 0,
  };
}

function formatMs(val) {
  return `${val.toFixed(1)} ms`;
}

function printSummary(report) {
  const { meta, coldStartup, firstFullPdf, warmed, validation } = report;
  console.log(`blatex PDF pipeline benchmark (${meta.mode}${meta.quick ? ', quick' : ''})`);
  if (meta.fixtureOnly) {
    console.log('NOTE: --html-fixture mode measures browser HTML->PDF only (no Blood renderDocument timing).');
  }
  console.log(`  Input:      ${meta.input.path} (${meta.input.bytes} B)`);
  console.log(`  Browser:    ${meta.browser.version ?? 'unknown'} (${meta.browser.executablePath})`);
  console.log(`  Playwright: ${meta.browser.playwrightVersion ?? 'unknown'}`);
  console.log(`  Blood/WASM: ${meta.compiler.bloodVersion ?? 'not detected'} | wasm ${meta.renderer.wasm.bytes ?? '?'} B`);
  console.log(`  Math Font:  ${meta.renderer.mathFont.path} (${meta.renderer.mathFont.bytes ?? '?'} B)`);
  console.log('');
  console.log('Cold startup (measured once, no excluded parse probe):');
  console.log(`  Engine load:    ${coldStartup.engineLoadMs === null ? 'n/a (fixture)' : formatMs(coldStartup.engineLoadMs)}`);
  console.log(`  Browser launch: ${formatMs(coldStartup.browserLaunchMs)}`);
  console.log(`  Total startup:  ${formatMs(coldStartup.totalStartupMs)}`);
  console.log('');
  console.log('First full PDF (cold parse + font embed + page):');
  console.log(`  Blood HTML: ${firstFullPdf.bloodMs === null ? 'n/a' : formatMs(firstFullPdf.bloodMs)}`);
  console.log(`  Font embed: ${formatMs(firstFullPdf.fontEmbedMs)} (${firstFullPdf.htmlBytes} B HTML total)`);
  console.log(`  Browser PDF:${formatMs(firstFullPdf.pdfMs).padStart(8)} (${firstFullPdf.pdfBytes} B)`);
  console.log(`  Total:      ${formatMs(firstFullPdf.totalMs)}`);
  console.log('');
  console.log(`Warmed sequential (${warmed.runs} runs, ${warmed.warmup} warmup):`);
  console.log(`  Total median:   ${formatMs(warmed.totalMs.median)} ± ${formatMs(warmed.totalMs.mad)} MAD (${(warmed.totalMs.madPct * 100).toFixed(1)}%)`);
  if (warmed.bloodMs) {
    console.log(`  Blood median:   ${formatMs(warmed.bloodMs.median)} ± ${formatMs(warmed.bloodMs.mad)} MAD`);
  }
  console.log(`  Font median:    ${formatMs(warmed.fontEmbedMs.median)} ± ${formatMs(warmed.fontEmbedMs.mad)} MAD`);
  console.log(`  PDF median:     ${formatMs(warmed.pdfMs.median)} ± ${formatMs(warmed.pdfMs.mad)} MAD`);
  console.log(`  Throughput:     ${warmed.pdfsPerSec.toFixed(2)} PDFs/sec`);
  console.log(`  Range (total):  ${formatMs(warmed.totalMs.min)} .. ${formatMs(warmed.totalMs.max)} (p95 ${formatMs(warmed.totalMs.p95)})`);
  console.log('');
  console.log(
    `Validation: ${validation.math.total} <math> (${validation.math.display} block, ${validation.math.errors} merror), ` +
      `${validation.pdf.pageCount} page(s), ${validation.pdf.pageSize ?? 'unknown size'}, ` +
      `${validation.pdf.extractedTextLength ?? 'n/a'} chars, ` +
      `STIX embedded: ${validation.pdf.stixFontEmbedded ?? 'n/a'}`,
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  const fixtureOnly = opts.htmlFixture !== null;
  const inputPath = fixtureOnly ? opts.htmlFixture : opts.input;
  const inputBuffer = fs.readFileSync(inputPath);
  const inputText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(inputBuffer);
  const expectedTitle = fixtureOnly ? null : extractTexTitle(inputText);

  const execPath = findBrowserExecutable(opts.executablePath);
  if (!execPath) {
    throw new Error('No local Chrome/Chromium executable found. Set BLATEX_CHROME or pass --chrome <path>.');
  }

  // 1. Cold startup: load Blood engine (unless fixtureOnly). No uncounted parse probe
  // runs before timing: the first parse is timed directly as firstFullPdf.bloodMs and
  // validated before launching the browser so raw-TeX builds still fail fast.
  let engineLoadMs = null;
  let renderDocument = null;
  let firstRawHtml;
  let firstBloodMs = null;
  if (!fixtureOnly) {
    const tEngine = performance.now();
    const engine = await import('../index.mjs');
    engineLoadMs = performance.now() - tEngine;
    renderDocument = engine.renderDocument;
    if (typeof renderDocument !== 'function') {
      throw new Error('index.mjs does not export renderDocument()');
    }

    const tFirstBlood = performance.now();
    firstRawHtml = assertRenderedHtml(renderDocument(inputText), inputText);
    firstBloodMs = performance.now() - tFirstBlood;
  } else {
    firstRawHtml = assertRenderedHtml(inputText);
  }

  const mathValidation = countMathTags(firstRawHtml);
  if (mathValidation.total === 0) {
    throw new Error('Validation failed: rendered HTML contains zero <math> elements');
  }
  if (mathValidation.errors > 0) {
    throw new Error(`Validation failed: rendered HTML contains ${mathValidation.errors} <merror> elements`);
  }

  // Time cold STIX Two Math font read + base64 embed (matches CLI --document/--pdf).
  const tFirstFont = performance.now();
  const firstHtml = embedMathFont(firstRawHtml);
  const firstFontEmbedMs = performance.now() - tFirstFont;
  if (!hasEmbeddedMathFont(firstHtml)) {
    throw new Error('Validation failed: STIX Two Math font was not embedded in HTML');
  }

  const pdfRendererConfig = {
    preferCSSPageSize: true,
    pageNumbers: opts.pageNumbers,
    format: opts.format,
    margin: opts.margin,
    printBackground: true,
    embedFont: true,
    javaScriptEnabled: false,
    offline: true,
  };

  const renderer = createPdfRenderer({
    executablePath: execPath,
    renderDocument: renderDocument ?? undefined,
    preferCSSPageSize: pdfRendererConfig.preferCSSPageSize,
    pageNumbers: pdfRendererConfig.pageNumbers,
    format: pdfRendererConfig.format ?? undefined,
    margin: pdfRendererConfig.margin ?? undefined,
    printBackground: pdfRendererConfig.printBackground,
  });

  try {
    const tLaunch = performance.now();
    await renderer.ensureLaunched();
    const browserLaunchMs = performance.now() - tLaunch;
    const browserInfo = renderer.browserInfo();

    // 2. First full PDF on the freshly launched browser (reuses firstHtml measured above).
    const tPdf0 = performance.now();
    const firstPdfBuf = await renderer.renderHtmlToPdf(firstHtml);
    const firstPdfMs = performance.now() - tPdf0;
    const firstTotalMs = (firstBloodMs ?? 0) + firstFontEmbedMs + firstPdfMs;

    const pdfValidation = inspectPdf(firstPdfBuf, expectedTitle);

    const firstFullPdf = {
      bloodMs: firstBloodMs,
      fontEmbedMs: firstFontEmbedMs,
      pdfMs: firstPdfMs,
      totalMs: firstTotalMs,
      htmlBytes: Buffer.byteLength(firstHtml, 'utf8'),
      pdfBytes: firstPdfBuf.byteLength,
    };

    // 3. Untimed warmup passes.
    let lastPdfBuf = firstPdfBuf;
    for (let i = 0; i < opts.warmup; i++) {
      const rawHtml = fixtureOnly ? inputText : assertRenderedHtml(renderDocument(inputText), inputText);
      const html = embedMathFont(rawHtml);
      lastPdfBuf = await renderer.renderHtmlToPdf(html);
      if (!isPdfBuffer(lastPdfBuf)) {
        throw new Error(`Validation failed during warmup iteration ${i + 1}`);
      }
    }

    if (opts.savePdfPath) {
      fs.mkdirSync(path.dirname(opts.savePdfPath), { recursive: true });
      fs.writeFileSync(opts.savePdfPath, lastPdfBuf);
    }

    // 4. Warmed browser sequential measured runs.
    const rawSamples = [];
    const totalSamples = [];
    const bloodSamples = [];
    const fontSamples = [];
    const pdfSamples = [];

    for (let i = 0; i < opts.runs; i++) {
      let bloodMs = null;
      let rawHtml;
      const tStart = performance.now();
      if (fixtureOnly) {
        rawHtml = inputText;
      } else {
        const tb = performance.now();
        rawHtml = assertRenderedHtml(renderDocument(inputText), inputText);
        bloodMs = performance.now() - tb;
      }
      const tf = performance.now();
      const html = embedMathFont(rawHtml);
      const fontEmbedMs = performance.now() - tf;
      const tp = performance.now();
      const pdfBuf = await renderer.renderHtmlToPdf(html);
      const pdfMs = performance.now() - tp;
      const totalMs = performance.now() - tStart;

      if (!isPdfBuffer(pdfBuf)) {
        throw new Error(`Validation failed on run ${i + 1}: invalid PDF output`);
      }

      rawSamples.push({
        run: i + 1,
        bloodMs,
        fontEmbedMs,
        pdfMs,
        totalMs,
        htmlBytes: Buffer.byteLength(html, 'utf8'),
        pdfBytes: pdfBuf.byteLength,
      });
      totalSamples.push(totalMs);
      fontSamples.push(fontEmbedMs);
      pdfSamples.push(pdfMs);
      if (bloodMs !== null) bloodSamples.push(bloodMs);
    }

    const totalStats = summarize(totalSamples);
    const fontStats = summarize(fontSamples);
    const pdfStats = summarize(pdfSamples);
    const bloodStats = bloodSamples.length > 0 ? summarize(bloodSamples) : null;

    const report = {
      schema: 'blatex-pdf-bench/2',
      meta: {
        timestamp: new Date().toISOString(),
        mode: fixtureOnly ? 'html-fixture' : 'end-to-end-tex-to-pdf',
        fixtureOnly,
        quick: opts.quick,
        argv: process.argv.slice(2),
        input: {
          path: path.relative(ROOT, inputPath) || inputPath,
          bytes: inputBuffer.byteLength,
          sha256: sha256Hex(inputBuffer),
        },
        renderer: {
          package: 'blatex',
          version: readPackageVersion(),
          wasm: readFileInfo(DEFAULT_WASM),
          mathFont: readFileInfo(DEFAULT_FONT),
          pdfConfig: pdfRendererConfig,
        },
        browser: {
          executablePath: browserInfo.executablePath,
          version: browserInfo.browserVersion,
          playwrightVersion: browserInfo.playwrightVersion,
        },
        compiler: {
          bloodVersion: detectBloodVersion(),
          nodeVersion: process.version,
          v8Version: process.versions.v8,
        },
        system: collectSystemMeta(),
      },
      coldStartup: {
        engineLoadMs,
        browserLaunchMs,
        totalStartupMs: (engineLoadMs ?? 0) + browserLaunchMs,
      },
      firstFullPdf,
      warmed: {
        warmup: opts.warmup,
        runs: opts.runs,
        totalMs: totalStats,
        bloodMs: bloodStats,
        fontEmbedMs: fontStats,
        pdfMs: pdfStats,
        pdfsPerSec: totalStats.median > 0 ? 1000 / totalStats.median : 0,
        rawSamples,
      },
      validation: {
        math: mathValidation,
        pdf: pdfValidation,
      },
    };

    printSummary(report);

    if (opts.jsonPath) {
      fs.mkdirSync(path.dirname(opts.jsonPath), { recursive: true });
      fs.writeFileSync(opts.jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
      console.log(`\nWrote JSON report to ${opts.jsonPath}`);
    }
  } finally {
    await renderer.close();
  }
}

main().catch((err) => {
  process.stderr.write(`blatex pdf bench error: ${err?.message ?? String(err)}\n`);
  process.exitCode = 1;
});
