#!/usr/bin/env node
// Benchmark harness: Blood vs Rust math-core (Wasm) vs KaTeX.
// See bench/README.md for methodology. Uses Node built-ins plus the project's
// devDependencies (`katex`, `math-core`).
//
//   node bench/run.mjs [--quick] [--json out.json] [--workloads suite,variable] ...
//   node --expose-gc bench/run.mjs --force-gc   # optional forced GC between samples

import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  buildWorkloads,
  articleToHtml,
  articleExpectations,
  mulberry32,
} from './corpus.mjs';
import { summarize, quantileSorted, sortedCopy } from './stats.mjs';
import {
  assertMathOutput,
  assertDocumentOutput,
  mathTextContentWithNotes,
  checksum,
  sha256File,
  byteLength,
} from './validate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

// Explicit strict options shared by the benchmark and docs.
export const MATH_CORE_OPTIONS = Object.freeze({
  xmlNamespace: true,
  annotation: true,
  prettyPrint: 'never',
  throwOnError: true,
  ignoreUnknownCommands: false,
});

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const HELP = `Usage: node bench/run.mjs [options]

  --quick                 Smoke mode: 4 balanced rounds, short samples, small corpus (~seconds)
  --json <path>           Write full results (incl. metadata + raw samples + round orders) as JSON
  --workloads <list>      Comma list of groups or id prefixes. Groups: suite, category,
                          variable, formula, article. Default: all. e.g. suite,variable
  --engines <list>        Comma list from: blood, rust-wasm, katex-mathml, katex-html (default: all)
  --rounds <n>            Measured rounds per workload (default 24, quick 4)
  --target-ms <n>         Target duration of one timed sample (default 40, quick 5)
  --warmup-ms <n>         Warmup time per engine per workload (default 500, quick 50)
  --seed <n>              Seed for generated inputs and round-order shuffling (default 1)
  --variable-count <n>    Number of generated formulas in variable/generated
  --articles <list>       Article presets (small,medium,large,equation-heavy)
  --impl <path>           Blood module to import (default ../index.mjs)
  --no-title              Omit \\title/\\author/\\maketitle from article sources and JS assembly
  --lenient-blocks        Do not require display="block" counts to match in documents
  --text-check            Print explicit presentation-equivalence notes (e.g. script VS1)
  --list                  List workloads and exit
  --validate-only         Validate all workloads (incl. cross-engine text check), skip timing
  --force-gc              Force GC between samples (requires launching Node with --expose-gc)
  --no-gc                 Explicitly keep normal GC (default)
  --quiet                 Less console output
  -h, --help              This help
`;

function parseArgs(argv) {
  const o = {
    quick: false,
    json: null,
    workloads: null,
    engines: null,
    rounds: null,
    targetMs: null,
    warmupMs: null,
    seed: 1,
    variableCount: null,
    articles: null,
    impl: null,
    title: true,
    strictBlocks: true,
    textCheck: false,
    list: false,
    validateOnly: false,
    forceGc: false,
    quiet: false,
  };
  const need = (i, f) => {
    if (i + 1 >= argv.length) throw new Error(`${f} requires a value`);
    return argv[i + 1];
  };
  const num = (v, f) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${f} expects a non-negative number, got ${v}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--quick': o.quick = true; break;
      case '--json': o.json = need(i, a); i++; break;
      case '--workloads': o.workloads = need(i, a).split(',').filter(Boolean); i++; break;
      case '--engines': o.engines = need(i, a).split(',').filter(Boolean); i++; break;
      case '--rounds': o.rounds = num(need(i, a), a); i++; break;
      case '--target-ms': o.targetMs = num(need(i, a), a); i++; break;
      case '--warmup-ms': o.warmupMs = num(need(i, a), a); i++; break;
      case '--seed': o.seed = num(need(i, a), a); i++; break;
      case '--variable-count': o.variableCount = num(need(i, a), a); i++; break;
      case '--articles': o.articles = need(i, a).split(',').filter(Boolean); i++; break;
      case '--impl': o.impl = need(i, a); i++; break;
      case '--no-title': o.title = false; break;
      case '--lenient-blocks': o.strictBlocks = false; break;
      case '--text-check': o.textCheck = true; break;
      case '--list': o.list = true; break;
      case '--validate-only': o.validateOnly = true; break;
      case '--force-gc': o.forceGc = true; break;
      case '--no-gc': o.forceGc = false; break;
      case '--quiet': o.quiet = true; break;
      case '-h': case '--help': console.log(HELP); process.exit(0); break;
      default: throw new Error(`unknown option: ${a}\n\n${HELP}`);
    }
  }
  o.rounds ??= o.quick ? 4 : 24;
  o.targetMs ??= o.quick ? 5 : 40;
  o.warmupMs ??= o.quick ? 50 : 500;
  if (!Number.isInteger(o.rounds) || o.rounds < 1) throw new Error('--rounds must be an integer >= 1');
  return o;
}

// ---------------------------------------------------------------------------
// Engines
// ---------------------------------------------------------------------------

async function loadEngines(opts) {
  const implPath = opts.impl
    ? path.resolve(process.cwd(), opts.impl)
    : path.resolve(ROOT, 'index.mjs');
  const bloodMod = await import(pathToFileURL(implPath).href);
  for (const fn of ['renderToString', 'renderDocument']) {
    if (typeof bloodMod[fn] !== 'function') throw new Error(`${implPath} does not export ${fn}()`);
  }

  const require = createRequire(import.meta.url);
  let katexMod;
  try {
    katexMod = await import('katex');
  } catch (e) {
    throw new Error(`cannot import katex (is it installed in the project?): ${e.message}`);
  }
  const katex = katexMod.default?.renderToString ? katexMod.default : katexMod;
  if (typeof katex.renderToString !== 'function') throw new Error('katex.renderToString not found');
  let katexVersion = katex.version ?? null;
  try { katexVersion = require('katex/package.json').version; } catch { /* keep katex.version */ }

  let mathCoreMod;
  let mathCoreVersion = null;
  let mathCoreWasmPath = null;
  try {
    mathCoreMod = await import('math-core');
    const mcPkgPath = require.resolve('math-core/package.json');
    mathCoreVersion = JSON.parse(fs.readFileSync(mcPkgPath, 'utf8')).version ?? null;
    mathCoreWasmPath = path.join(path.dirname(mcPkgPath), 'dist', 'math_core_bg.wasm');
  } catch (e) {
    throw new Error(`cannot import math-core (is math-core@0.9.1 installed?): ${e.message}`);
  }
  if (typeof mathCoreMod.LatexToMathML !== 'function') {
    throw new Error('math-core LatexToMathML export not found');
  }

  // Option objects and the reusable Rust math-core converter are allocated once
  // outside the hot path for every engine.
  const bInline = { displayMode: false };
  const bDisplay = { displayMode: true };
  const kmInline = { displayMode: false, output: 'mathml', throwOnError: true };
  const kmDisplay = { displayMode: true, output: 'mathml', throwOnError: true };
  // Default KaTeX output (htmlAndMathml); kept separate from MathML-only engines.
  const khInline = { displayMode: false, throwOnError: true };
  const khDisplay = { displayMode: true, throwOnError: true };
  const rustConverter = new mathCoreMod.LatexToMathML({ ...MATH_CORE_OPTIONS });

  const all = [
    {
      id: 'blood',
      label: 'Blood',
      kind: 'blood',
      outputKind: 'mathml',
      math: (tex, d) => bloodMod.renderToString(tex, d ? bDisplay : bInline),
      docDescription: 'renderDocument(latexSource): parses full TeX source + renders math + emits HTML (no caching, fresh parser per call)',
      doc: (w) => {
        const src = w.source;
        return () => bloodMod.renderDocument(src);
      },
    },
    {
      id: 'rust-wasm',
      label: 'Rust math-core',
      kind: 'rust-wasm',
      outputKind: 'mathml',
      math: (tex, d) => rustConverter.convert_with_local_state(tex, d),
      docDescription: 'JS HTML assembly of pre-structured article + math-core convert_with_local_state (no TeX parsing of prose; fresh local state per call)',
    },
    {
      id: 'katex-mathml',
      label: 'KaTeX mathml',
      kind: 'katex-mathml',
      outputKind: 'mathml',
      math: (tex, d) => katex.renderToString(tex, d ? kmDisplay : kmInline),
      docDescription: 'JS HTML assembly of pre-structured article + katex output:"mathml" (no TeX parsing of prose)',
    },
    {
      id: 'katex-html',
      label: 'KaTeX html+mathml',
      kind: 'katex-html',
      outputKind: 'html+mathml',
      math: (tex, d) => katex.renderToString(tex, d ? khDisplay : khInline),
      docDescription: 'JS HTML assembly of pre-structured article + katex default htmlAndMathml (builds visual HTML + MathML; NOT apples-to-apples with MathML-only engines)',
    },
  ];

  const wanted = opts.engines ?? all.map((e) => e.id);
  for (const id of wanted) if (!all.some((e) => e.id === id)) throw new Error(`unknown engine: ${id}`);
  const engines = all.filter((e) => wanted.includes(e.id));
  for (const e of engines) {
    if (e.kind !== 'blood') {
      e.doc = (w) => {
        const { article } = w;
        const render = e.math;
        const includeTitle = opts.title;
        return () => articleToHtml(article, render, { includeTitle });
      };
    }
  }
  return { engines, implPath, katexVersion, mathCoreVersion, mathCoreWasmPath };
}

// ---------------------------------------------------------------------------
// Environment & reproducible artifact metadata
// ---------------------------------------------------------------------------

function tryRead(p) {
  try { return fs.readFileSync(p, 'utf8').trim(); } catch { return null; }
}

function readWasmInfo(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    return {
      path: path.relative(ROOT, filePath) || filePath,
      bytes: buf.byteLength,
      sha256: sha256File(buf),
    };
  } catch {
    return null;
  }
}

function readPackageBlood(filePath) {
  const raw = tryRead(filePath);
  if (!raw) return null;
  const matchField = (name) => {
    const m = new RegExp(`\\b${name}\\s*:\\s*"([^"]+)"`).exec(raw);
    return m ? m[1] : null;
  };
  return {
    name: matchField('name'),
    version: matchField('version'),
    toolchain: matchField('toolchain'),
  };
}

function gitInfo(cwd) {
  const run = (args) => {
    try {
      return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch { return null; }
  };
  const commit = run(['rev-parse', 'HEAD']);
  if (!commit) return null;
  return { commit, dirty: (run(['status', '--porcelain']) ?? '') !== '' };
}

function resolveBlatexWasmPath(implPath) {
  const candidates = [
    path.resolve(path.dirname(implPath), 'dist', 'blatex.wasm'),
    path.resolve(path.dirname(implPath), 'blatex.wasm'),
    path.resolve(ROOT, 'dist', 'blatex.wasm'),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
}

function collectMetadata(opts, extra) {
  const cpus = os.cpus();
  const pkgBlood = readPackageBlood(path.join(ROOT, 'package.blood'));
  const blatexWasmPath = resolveBlatexWasmPath(extra.implPath);
  return {
    timestamp: new Date().toISOString(),
    node: process.version,
    v8: process.versions.v8,
    platform: `${process.platform} ${process.arch}`,
    os: `${os.type()} ${os.release()}`,
    cpuModel: cpus[0]?.model ?? null,
    cpuCount: cpus.length,
    cpuGovernor: tryRead('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor'),
    intelNoTurbo: tryRead('/sys/devices/system/cpu/intel_pstate/no_turbo'),
    totalMemMB: Math.round(os.totalmem() / 1048576),
    loadAvgAtStart: os.loadavg(),
    execArgv: process.execArgv,
    argv: process.argv.slice(2),
    gcExposed: extra.gcAvailable,
    gcMode: extra.gcBetweenSamples ? 'forced' : 'normal',
    gcBetweenSamples: extra.gcBetweenSamples,
    orderSchedule: 'williams-balanced-latin-square-per-block-shuffled',
    bloodModule: path.relative(ROOT, extra.implPath) || extra.implPath,
    bloodVersion: pkgBlood?.version ?? null,
    bloodToolchain: pkgBlood?.toolchain ?? null,
    bloodWasm: readWasmInfo(blatexWasmPath),
    mathCore: extra.mathCoreVersion,
    mathCoreOptions: MATH_CORE_OPTIONS,
    mathCoreWasm: extra.mathCoreWasmPath ? readWasmInfo(extra.mathCoreWasmPath) : null,
    katex: extra.katexVersion,
    articleTitleIncluded: opts.title,
    notes: {
      caching: 'Blood enters a fresh parser per call with no memoization or ambient TeX definitions; math-core uses convert_with_local_state (fresh local state per call).',
      ffiOverhead: 'Timed JS calls include JS-Wasm boundary entry overhead plus UTF-8 encoding/decoding and output string allocation.',
      variableWorkload: 'variable/generated contains distinct seeded formulas, so a memoizer keyed on TeX source gets no cross-formula hits; the same 500 formulas repeat on each timed pass.',
      annotations: 'All four engines include <annotation encoding="application/x-tex"> with the original TeX source inside <semantics>; outputBytesPerOp reflects the full returned string including annotations and any wrapper (e.g., KaTeX <span class="katex">).',
    },
    git: gitInfo(ROOT),
  };
}

/**
 * Only return globalThis.gc if the user explicitly launched Node with --expose-gc.
 * Never mutate V8 flags via v8.setFlagsFromString.
 */
function getGc(forceGc) {
  const available = typeof globalThis.gc === 'function';
  if (forceGc && !available) {
    throw new Error('--force-gc requires launching Node with --expose-gc (normal GC is the default)');
  }
  return { available, fn: forceGc ? globalThis.gc : null };
}

// ---------------------------------------------------------------------------
// Order mixing: per-block shuffled Williams balanced Latin square
// ---------------------------------------------------------------------------

function shuffleInPlace(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function williamsBaseRows(n) {
  if (n <= 1) return [[0]];
  // Standard Williams construction:
  // row0 = [0, 1, n-1, 2, n-2, ...]
  const row0 = [];
  for (let i = 0; i < n; i++) {
    if (i === 0) row0.push(0);
    else if (i % 2 === 1) row0.push((i + 1) / 2);
    else row0.push(n - i / 2);
  }
  const rows = [];
  for (let r = 0; r < n; r++) rows.push(row0.map((x) => (x + r) % n));
  if (n % 2 === 1) {
    for (let r = 0; r < n; r++) rows.push(rows[r].slice().reverse());
  }
  return rows;
}

/**
 * Generate `rounds` permutations of [0..engineCount-1] using per-block
 * shuffled Williams balanced Latin squares.
 *
 * For even engineCount (e.g. 2 or 4), every complete block of `engineCount`
 * rounds guarantees:
 *  - every engine appears in every slot (0..n-1) exactly once
 *  - every directed pair (engine A immediately followed by engine B) occurs
 *    exactly once (first-order carryover balance)
 * Each block independently shuffles the engine label mapping and row order
 * using a seeded PRNG so fixed patterns do not repeat across blocks.
 */
export function buildRoundSchedule(engineCount, rounds, seed = 1) {
  const rand = mulberry32(seed);
  const baseRows = williamsBaseRows(engineCount);
  const schedule = [];
  while (schedule.length < rounds) {
    const labels = shuffleInPlace(
      Array.from({ length: engineCount }, (_, i) => i),
      rand,
    );
    const blockRows = shuffleInPlace(
      baseRows.map((row) => row.map((idx) => labels[idx])),
      rand,
    );
    for (const row of blockRows) {
      if (schedule.length >= rounds) break;
      schedule.push(row);
    }
  }
  return schedule;
}

// ---------------------------------------------------------------------------
// Timed closures
// ---------------------------------------------------------------------------
// Each (workload, engine) cell gets its own freshly compiled op and timer so
// V8 call-site feedback is never shared between engines (no polymorphism
// penalty for whichever engine happens to run last). The comment with the id
// makes each source text unique so the compilation cache cannot merge them.

let SINK = 0; // keeps results observable so the work cannot be optimised away

function makeMathOp(id, render, tex, disp) {
  const body = `/*${id}*/ return function op() {
    let n = 0;
    for (let i = 0; i < tex.length; i++) n += render(tex[i], disp[i]).length;
    return n;
  };`;
  return new Function('render', 'tex', 'disp', body)(render, tex, disp);
}

function makeMathOpDoc(id, run) {
  const body = `/*${id}*/ return function op() { return run().length; };`;
  return new Function('run', body)(run);
}

function makeTimer(id, op) {
  const body = `/*${id}*/ return function timeBatch(iters) {
    const t0 = performance.now();
    let s = 0;
    for (let i = 0; i < iters; i++) s += op();
    const t1 = performance.now();
    return [t1 - t0, s];
  };`;
  return new Function('op', 'performance', body)(op, performance);
}

function buildCell(engine, workload) {
  const id = `${workload.id}|${engine.id}`;
  let op;
  if (workload.kind === 'math') {
    const tex = workload.items.map((i) => i.tex);
    const disp = workload.items.map((i) => i.display);
    op = makeMathOp(id, engine.math, tex, disp);
  } else {
    const run = engine.doc(workload);
    op = makeMathOpDoc(id, run);
  }
  return { engine, workload, id, op, timer: makeTimer(id, op), iters: 1, samples: [] };
}

function warmup(cell, warmupMs) {
  const t0 = performance.now();
  let calls = 0;
  let s = 0;
  while (calls < 3 || performance.now() - t0 < warmupMs) {
    s += cell.op();
    calls++;
  }
  SINK += s;
}

function calibrate(cell, targetMs) {
  let iters = 1;
  for (let guard = 0; guard < 40; guard++) {
    const [dt, s] = cell.timer(iters);
    SINK += s;
    if (dt >= targetMs) break;
    const scale = dt > 0.001 ? (targetMs * 1.1) / dt : 10;
    iters = Math.max(iters + 1, Math.ceil(iters * scale));
  }
  cell.iters = iters;
}

function measureWorkload(cells, opts, gcFn, scale, workloadIndex) {
  const targetMs = Math.max(0.5, opts.targetMs * scale);
  const warmupMs = opts.warmupMs * scale;
  const scheduleSeed = (opts.seed + 1) * 0x9e3779b1 ^ (workloadIndex * 0x85ebca6b);
  // One discarded interleaved warmup round + `opts.rounds` measured rounds.
  const warmupOrder = buildRoundSchedule(cells.length, 1, scheduleSeed ^ 0xc2b2ae35)[0];
  const measuredSchedule = buildRoundSchedule(cells.length, opts.rounds, scheduleSeed);

  for (const idx of warmupOrder) warmup(cells[idx], warmupMs);
  for (const idx of warmupOrder) calibrate(cells[idx], targetMs);

  // Discarded interleaved round to stabilize after calibration.
  for (const idx of warmupOrder) {
    const c = cells[idx];
    if (gcFn) gcFn();
    const [, s] = c.timer(c.iters);
    SINK += s;
  }

  const roundOrders = [];
  for (let r = 0; r < measuredSchedule.length; r++) {
    const order = measuredSchedule[r];
    roundOrders.push(order.map((idx) => cells[idx].engine.id));
    for (const idx of order) {
      const c = cells[idx];
      if (gcFn) gcFn();
      const [dt, s] = c.timer(c.iters);
      SINK += s;
      c.samples.push((dt / c.iters) * 1000); // µs per op
    }
  }
  return roundOrders;
}

// ---------------------------------------------------------------------------
// Validation (required before any timing)
// ---------------------------------------------------------------------------

function annotationBytesOf(outputs) {
  let n = 0;
  for (const out of outputs) {
    const matches = out.match(/<annotation\b[\s\S]*?<\/annotation>/g);
    if (matches) {
      for (const m of matches) n += Buffer.byteLength(m, 'utf8');
    }
  }
  return n;
}

function validateWorkload(workload, engines, opts) {
  const info = {};
  const outputsByEngine = {};
  const presentationNotes = [];

  for (const e of engines) {
    if (workload.kind === 'math') {
      const outs = [];
      for (const it of workload.items) {
        let out;
        try {
          out = e.math(it.tex, it.display);
        } catch (err) {
          throw new Error(`${e.id} threw on ${workload.id} item ${it.id} (${JSON.stringify(it.tex)}): ${err.message}`);
        }
        assertMathOutput(out, {
          tex: it.tex,
          display: it.display,
          kind: e.kind,
          requireNamespace: true,
          requireAnnotation: true,
        });
        // Determinism: a second call must produce the identical string.
        const again = e.math(it.tex, it.display);
        if (again !== out) throw new Error(`${e.id} is not deterministic on ${workload.id} item ${it.id}`);
        outs.push(out);
      }
      outputsByEngine[e.id] = outs;
      info[e.id] = {
        outputBytes: byteLength(outs),
        annotationBytes: annotationBytesOf(outs),
        checksum: checksum(outs),
        outputs: outs.length,
      };
    } else {
      const exp = (workload._exp ??= articleExpectations(workload.article, { includeTitle: opts.title }));
      let out;
      try {
        out = e.doc(workload)();
      } catch (err) {
        throw new Error(`${e.id} threw on ${workload.id}: ${err.message}`);
      }
      assertDocumentOutput(out, exp, {
        kind: e.id,
        strictBlocks: opts.strictBlocks,
        source: workload.source,
      });
      if (e.doc(workload)() !== out) throw new Error(`${e.id} is not deterministic on ${workload.id}`);
      outputsByEngine[e.id] = [out];
      info[e.id] = {
        outputBytes: byteLength([out]),
        annotationBytes: annotationBytesOf([out]),
        checksum: checksum([out]),
        outputs: 1,
      };
    }
  }

  // Mandatory cross-engine presentation text equivalence before timing.
  if (workload.kind === 'math' && engines.length >= 2) {
    const refEngine = engines.find((e) => e.id === 'blood') ?? engines[0];
    const refOuts = outputsByEngine[refEngine.id];
    const refTexts = refOuts.map((out) => mathTextContentWithNotes(out));

    for (const e of engines) {
      if (e.id === refEngine.id) continue;
      const engOuts = outputsByEngine[e.id];
      for (let i = 0; i < workload.items.length; i++) {
        const it = workload.items[i];
        const a = refTexts[i];
        const b = mathTextContentWithNotes(engOuts[i]);
        if (a.text !== b.text) {
          throw new Error(
            `text mismatch on ${workload.id} item ${it.id} (${JSON.stringify(it.tex)}): ` +
            `${refEngine.id}=${JSON.stringify(a.text)} vs ${e.id}=${JSON.stringify(b.text)}`,
          );
        }
        if (a.scriptVS1Stripped || b.scriptVS1Stripped) {
          presentationNotes.push({
            item: it.id,
            engine: e.id,
            kind: 'script-chancery-vs1',
            detail: `Stripped U+FE00 after Mathematical Script letter (${refEngine.id}:${a.scriptVS1Stripped}, ${e.id}:${b.scriptVS1Stripped})`,
          });
        }
      }
    }
  }

  return { info, presentationNotes };
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

const fmtUs = (us) =>
  us >= 1e6 ? `${(us / 1e6).toFixed(2)} s` : us >= 1000 ? `${(us / 1000).toFixed(2)} ms` : `${us.toFixed(2)} µs`;
const fmtInt = (n) => Math.round(n).toLocaleString('en-US');
const fmtRate = (n) => (n >= 100 ? fmtInt(n) : n.toFixed(1));
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);

function unitsOf(workload) {
  if (workload.kind === 'math') return { documents: 0, equations: workload.items.length };
  return { documents: 1, equations: workload.stats.equations };
}

function finalizeWorkload(workload, cells, validation, roundOrders) {
  const units = unitsOf(workload);
  const engines = {};
  for (const c of cells) {
    const st = summarize(c.samples);
    const opsPerSec = 1e6 / st.median;
    const v = validation.info[c.engine.id];
    engines[c.engine.id] = {
      label: c.engine.label,
      outputKind: c.engine.outputKind,
      itersPerSample: c.iters,
      samplesUsPerOp: c.samples,
      stats: st,
      opsPerSec,
      documentsPerSec: units.documents ? opsPerSec * units.documents : null,
      equationsPerSec: opsPerSec * units.equations,
      outputBytesPerOp: v.outputBytes,
      annotationBytesPerOp: v.annotationBytes,
      checksum: v.checksum,
    };
  }
  // Paired ratios: samples of different engines from the same round are
  // adjacent in time, so their ratio cancels slow drift (thermal, load).
  const ratios = {};
  const blood = engines.blood;
  if (blood) {
    for (const id of Object.keys(engines)) {
      if (id === 'blood') continue;
      const o = engines[id].samplesUsPerOp;
      const rs = o.map((x, i) => x / blood.samplesUsPerOp[i]);
      const st = summarize(rs);
      ratios[id] = {
        bloodSpeedupMedian: st.median,
        ciLo: st.ciLo,
        ciHi: st.ciHi,
        min: st.min,
        max: st.max,
        madPct: st.madPct,
      };
    }
  }
  return {
    id: workload.id,
    group: workload.group,
    kind: workload.kind,
    description: workload.description,
    units,
    inputBytes:
      workload.kind === 'document'
        ? Buffer.byteLength(workload.source)
        : workload.items.reduce((n, i) => n + Buffer.byteLength(i.tex), 0),
    documentStats: workload.kind === 'document' ? workload.stats : undefined,
    roundOrders,
    engines,
    bloodSpeedupVs: ratios,
    presentationNotes: validation.presentationNotes.length ? validation.presentationNotes : undefined,
  };
}

function formatRel(res, id) {
  if (id === 'blood') return '(baseline)';
  const r = res.bloodSpeedupVs[id];
  if (!r) return '';
  return r.bloodSpeedupMedian >= 1
    ? `${r.bloodSpeedupMedian.toFixed(2)}x faster [${r.ciLo.toFixed(2)}, ${r.ciHi.toFixed(2)}]`
    : `${(1 / r.bloodSpeedupMedian).toFixed(2)}x slower [${(1 / r.ciHi).toFixed(2)}, ${(1 / r.ciLo).toFixed(2)}]x`;
}

function printEngineRow(res, id, e, rate) {
  console.log(
    `  ${pad(e.label, 18)}${lpad(fmtUs(e.stats.median), 12)}${lpad(fmtRate(rate), 12)}${lpad(fmtInt(e.equationsPerSec), 13)}${lpad(pct(e.stats.madPct), 8)}${lpad(pct(e.stats.cv), 8)}${lpad(fmtInt(e.outputBytesPerOp), 11)}${lpad(fmtInt(e.annotationBytesPerOp), 9)}  ${formatRel(res, id)}`,
  );
}

function printWorkload(res) {
  const u = res.units;
  const repeatNote = res.group === 'variable' ? ' — distinct formulas, repeated each timed pass' : '';
  const head =
    res.kind === 'document'
      ? `${res.id}  (${u.equations} equations, ${fmtInt(res.inputBytes)} B source, ${res.documentStats.paragraphs} paragraphs)`
      : `${res.id}  (${u.equations} formula${u.equations === 1 ? '' : 's'} per op${repeatNote})`;
  console.log(`\n== ${head}`);
  const unitHdr = res.kind === 'document' ? 'docs/s' : 'ops/s';
  console.log(
    `  ${pad('engine', 18)}${lpad('median/op', 12)}${lpad(unitHdr, 12)}${lpad('eq/s', 13)}${lpad('MAD', 8)}${lpad('CV', 8)}${lpad('out B', 11)}${lpad('ann B', 9)}  Blood vs this (paired, 95% CI)`,
  );
  const mathmlEntries = Object.entries(res.engines).filter(([, e]) => e.outputKind === 'mathml');
  const htmlEntries = Object.entries(res.engines).filter(([, e]) => e.outputKind !== 'mathml');
  for (const [id, e] of mathmlEntries) {
    printEngineRow(res, id, e, res.kind === 'document' ? e.documentsPerSec : e.opsPerSec);
  }
  if (htmlEntries.length) {
    console.log('  -- separate: HTML+MathML (not apples-to-apples with MathML-only engines) --');
    for (const [id, e] of htmlEntries) {
      printEngineRow(res, id, e, res.kind === 'document' ? e.documentsPerSec : e.opsPerSec);
    }
  }
}

function printSummary(results) {
  const rows = results.filter((r) => r.group !== 'formula');
  if (!rows.length) return;
  console.log('\n===== Summary (median of paired per-round ratios; >1 means Blood is faster) =====');
  const allIds = [...new Set(rows.flatMap((r) => Object.keys(r.bloodSpeedupVs)))];
  const mathmlIds = allIds.filter((id) => id !== 'katex-html');
  const hasHtml = allIds.includes('katex-html');
  const orderedIds = hasHtml ? [...mathmlIds, 'katex-html'] : mathmlIds;
  const hdr = orderedIds.map((i) => lpad(i === 'katex-html' ? 'vs katex-html*' : `vs ${i}`, 18)).join('');
  console.log(`  ${pad('workload', 24)}${hdr}`);
  for (const r of rows) {
    console.log(
      `  ${pad(r.id, 24)}${orderedIds.map((i) => lpad(r.bloodSpeedupVs[i] ? `${r.bloodSpeedupVs[i].bloodSpeedupMedian.toFixed(2)}x` : '-', 18)).join('')}`,
    );
  }
  if (hasHtml) {
    console.log('  * katex-html builds visual HTML + MathML (~7x larger output); not apples-to-apples with MathML-only engines.');
  }
  const f = results.filter((r) => r.group === 'formula');
  if (f.length) {
    for (const id of orderedIds) {
      const xs = f.map((r) => r.bloodSpeedupVs[id]?.bloodSpeedupMedian).filter((x) => x !== undefined);
      if (!xs.length) continue;
      const s = sortedCopy(xs);
      console.log(
        `  per-formula speedup vs ${id}: min ${s[0].toFixed(2)}x  median ${quantileSorted(s, 0.5).toFixed(2)}x  max ${s[s.length - 1].toFixed(2)}x  (${xs.length} formulas)`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function selectWorkloads(all, tokens) {
  if (!tokens) return all;
  const sel = all.filter((w) =>
    tokens.some((t) => w.group === t || w.id === t || w.id.startsWith(t.endsWith('/') ? t : `${t}/`)),
  );
  if (!sel.length) throw new Error(`--workloads ${tokens.join(',')} matched nothing (use --list)`);
  return sel;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const log = (...a) => { if (!opts.quiet) console.log(...a); };

  const all = buildWorkloads({
    quick: opts.quick,
    seed: opts.seed,
    variableCount: opts.variableCount ?? undefined,
    articles: opts.articles ?? undefined,
    includeTitle: opts.title,
  });
  const workloads = selectWorkloads(all, opts.workloads);
  if (opts.list) {
    for (const w of workloads) console.log(`${pad(w.id, 32)} ${w.description}`);
    return 0;
  }

  const gcState = getGc(opts.forceGc);
  const { engines, implPath, katexVersion, mathCoreVersion, mathCoreWasmPath } = await loadEngines(opts);
  const meta = collectMetadata(opts, {
    gcAvailable: gcState.available,
    gcBetweenSamples: Boolean(gcState.fn),
    katexVersion,
    mathCoreVersion,
    mathCoreWasmPath,
    implPath,
  });

  log(`Blood (toolchain ${meta.bloodToolchain ?? 'n/a'}) vs Rust math-core ${mathCoreVersion} vs KaTeX ${katexVersion} benchmark`);
  log(`node ${meta.node} (V8 ${meta.v8}), ${meta.platform}, ${meta.cpuModel} x${meta.cpuCount}`);
  log(`governor=${meta.cpuGovernor ?? 'n/a'} load=${meta.loadAvgAtStart.map((x) => x.toFixed(2)).join(' ')} gc=${meta.gcMode} (exposed=${meta.gcExposed})`);
  if (meta.bloodWasm) log(`blatex.wasm: ${fmtInt(meta.bloodWasm.bytes)} B sha256=${meta.bloodWasm.sha256.slice(0, 16)}...`);
  if (meta.mathCoreWasm) log(`math_core_bg.wasm: ${fmtInt(meta.mathCoreWasm.bytes)} B sha256=${meta.mathCoreWasm.sha256.slice(0, 16)}...`);
  if (meta.cpuCount && meta.loadAvgAtStart[0] > meta.cpuCount * 0.5) {
    console.warn(`WARNING: 1-min load average ${meta.loadAvgAtStart[0].toFixed(2)} is high; results will be noisy.`);
  }
  log(`mode=${opts.quick ? 'quick (smoke; numbers are NOT publication quality)' : 'full'} rounds=${opts.rounds} target=${opts.targetMs}ms warmup=${opts.warmupMs}ms workloads=${workloads.length} order=williams-balanced`);
  log('note: no caching in Blood or math-core local-state mode; annotations included on all engines.');

  // ---- 1. validate everything before any timing -------------------------
  log('\nValidating all workloads (no timing)...');
  const validations = new Map();
  for (const w of workloads) validations.set(w.id, validateWorkload(w, engines, opts));
  log(`  OK: ${workloads.length} workloads x ${engines.length} engines passed schema, namespace, annotation, determinism, and normalized text checks.`);
  if (opts.textCheck) {
    for (const w of workloads) {
      const notes = validations.get(w.id).presentationNotes;
      if (notes?.length) {
        log(`  [text-check] ${w.id}: ${notes.length} presentation normalization note(s):`);
        for (const n of notes.slice(0, 10)) log(`      ${n.item} (${n.engine}): ${n.detail}`);
      }
    }
  }

  // ---- 2. measure --------------------------------------------------------
  const results = [];
  if (!opts.validateOnly) {
    for (let wi = 0; wi < workloads.length; wi++) {
      const w = workloads[wi];
      const cells = engines.map((e) => buildCell(e, w));
      const scale = w.group === 'formula' ? 1 / 3 : 1;
      const roundOrders = measureWorkload(cells, opts, gcState.fn, scale, wi);
      const res = finalizeWorkload(w, cells, validations.get(w.id), roundOrders);
      results.push(res);
      if (!opts.quiet) printWorkload(res);
    }
    printSummary(results);
  } else {
    for (const w of workloads) {
      const v = validations.get(w.id);
      log(
        `  ${pad(w.id, 26)} ` +
        Object.entries(v.info)
          .map(([k, i]) => `${k}: ${fmtInt(i.outputBytes)} B (ann ${fmtInt(i.annotationBytes)} B) #${i.checksum}`)
          .join('  '),
      );
    }
  }

  // ---- 3. output ---------------------------------------------------------
  const report = {
    schema: 'blatex-bench/2',
    meta,
    config: {
      quick: opts.quick,
      rounds: opts.rounds,
      targetMs: opts.targetMs,
      warmupMs: opts.warmupMs,
      seed: opts.seed,
      articleTitleIncluded: opts.title,
      forceGc: opts.forceGc,
      engines: engines.map((e) => e.id),
      workloads: workloads.map((w) => w.id),
      engineNotes: Object.fromEntries(engines.map((e) => [e.id, e.docDescription])),
      sink: SINK > 0,
    },
    results,
  };
  if (opts.json) {
    fs.mkdirSync(path.dirname(path.resolve(opts.json)), { recursive: true });
    fs.writeFileSync(opts.json, JSON.stringify(report, null, 2));
    log(`\nWrote ${opts.json}`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`\nBENCHMARK FAILED: ${err.message}`);
      process.exit(1);
    },
  );
}
