// Dedicated ES module Web Worker for local Blood/Wasm rendering and
// interleaved in-browser benchmarking against optional lazy-loaded KaTeX MathML.

import { load } from '/browser.mjs';

const WASM_URL = '/dist/blatex.wasm';
const CORPUS_URL = '/bench/corpus.mjs';
const KATEX_URL = '/vendor/katex.mjs';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

const BLOOD_INLINE = { displayMode: false };
const BLOOD_DISPLAY = { displayMode: true };
const KATEX_INLINE = { displayMode: false, output: 'mathml', throwOnError: true };
const KATEX_DISPLAY = { displayMode: true, output: 'mathml', throwOnError: true };

let enginePromise = null;
let corpusPromise = null;
let katexPromise = null;

function getEngine() {
  if (!enginePromise) {
    enginePromise = load(WASM_URL).catch((err) => {
      enginePromise = null;
      throw err;
    });
  }
  return enginePromise;
}

function getCorpus() {
  if (!corpusPromise) {
    corpusPromise = import(CORPUS_URL).catch((err) => {
      corpusPromise = null;
      throw err;
    });
  }
  return corpusPromise;
}

function getOptionalKatex() {
  if (!katexPromise) {
    katexPromise = import(KATEX_URL).then((mod) => {
      const katex = mod.default && typeof mod.default.renderToString === 'function'
        ? mod.default
        : mod;
      if (typeof katex.renderToString !== 'function') {
        throw new Error('KaTeX module did not expose renderToString().');
      }
      return { ok: true, katex };
    }).catch((err) => {
      katexPromise = null;
      return {
        ok: false,
        error: err && err.message ? err.message : 'KaTeX baseline is unavailable.',
      };
    });
  }
  return katexPromise;
}

function utf8OffsetToPosition(source, byteOffset) {
  const bytes = utf8Encoder.encode(source);
  let clamped = Math.min(Math.max(0, Math.floor(byteOffset)), bytes.length);

  while (clamped > 0 && clamped < bytes.length && (bytes[clamped] & 0xc0) === 0x80) {
    clamped -= 1;
  }

  const prefix = utf8Decoder.decode(bytes.subarray(0, clamped));
  const lines = prefix.split('\n');
  const line = lines.length;
  const column = Array.from(lines[lines.length - 1]).length + 1;

  return {
    clampedByteOffset: clamped,
    charOffset: prefix.length,
    line,
    column,
  };
}

function byteLength(str) {
  return utf8Encoder.encode(str).length;
}

function quantileSorted(sorted, q) {
  const n = sorted.length;
  if (n === 0) return NaN;
  if (n === 1) return sorted[0];
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function summarize(samples) {
  const sorted = Float64Array.from(samples).sort();
  const med = quantileSorted(sorted, 0.5);
  const devs = Float64Array.from(samples, (x) => Math.abs(x - med)).sort();
  const mad = quantileSorted(devs, 0.5);
  return {
    n: sorted.length,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    q1: quantileSorted(sorted, 0.25),
    q3: quantileSorted(sorted, 0.75),
    median: med,
    mad,
    madPct: med > 0 ? mad / med : 0,
  };
}

function validateDocumentOutput(source, output, { strictMath = false } = {}) {
  if (typeof output !== 'string' || !output.trim()) {
    return {
      ok: false,
      code: 'EMPTY_DOCUMENT_OUTPUT',
      message: 'renderDocument() returned empty output.',
    };
  }

  const trimmedOut = output.trim();
  const trimmedSrc = typeof source === 'string' ? source.trim() : '';

  if (trimmedSrc.length > 0 && trimmedOut === trimmedSrc) {
    return {
      ok: false,
      code: 'ECHO_DOCUMENT_OUTPUT',
      message:
        'renderDocument() echoed raw LaTeX source instead of compiled HTML. Article compilation is not active in this dist/blatex.wasm build.',
    };
  }

  if (/^\\(?:documentclass|begin\{document\}|section\*?\{|title\{)/i.test(trimmedOut)) {
    return {
      ok: false,
      code: 'RAW_TEX_DOCUMENT_OUTPUT',
      message: 'renderDocument() returned raw LaTeX markup instead of compiled HTML.',
    };
  }

  const hasHtml = /<!doctype\s+html\b|<html[\s>]/i.test(trimmedOut);
  const hasBody = /<body[\s>]|<article[\s>]/i.test(trimmedOut);
  if (!hasHtml || !hasBody) {
    return {
      ok: false,
      code: 'INVALID_DOCUMENT_OUTPUT',
      message: 'renderDocument() did not return a complete HTML document.',
    };
  }

  const mathCount = (trimmedOut.match(/<math[\s>]/gi) || []).length;
  const hasMerror = /<\s*merror[\s>]/i.test(trimmedOut);
  const sourceHasMath = typeof source === 'string'
    && /(?:\$[^$]+\$|\\\[|\\begin\{(?:equation|align|gather|multline))/i.test(source);

  if (strictMath) {
    if (hasMerror) {
      return {
        ok: false,
        code: 'DOCUMENT_MERROR',
        message: 'renderDocument() produced <merror> elements in compiled article output.',
      };
    }
    if (sourceHasMath && mathCount === 0) {
      return {
        ok: false,
        code: 'MISSING_DOCUMENT_MATH',
        message: 'renderDocument() returned HTML without <math> elements for a document containing math.',
      };
    }
  }

  return {
    ok: true,
    hasHtmlDoc: hasHtml,
    mathCount,
    hasMerror,
  };
}

function checkMathOutput(engineId, tex, output) {
  if (typeof output !== 'string' || output.length === 0) {
    throw new Error(`${engineId} produced empty output for: ${tex.slice(0, 60)}`);
  }
  if (engineId === 'blood' && /<\s*merror[\s>]/i.test(output)) {
    throw new Error(`Blood produced <merror> for: ${tex.slice(0, 60)}`);
  }
  if (engineId === 'katex' && output.includes('katex-error')) {
    throw new Error(`KaTeX produced an error span for: ${tex.slice(0, 60)}`);
  }
  if (!/<\s*math[\s>]/i.test(output)) {
    throw new Error(`${engineId} output did not contain <math> for: ${tex.slice(0, 60)}`);
  }
}

function validateItems(engineId, renderFn, items) {
  let totalBytes = 0;
  let lastOutput = '';
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const out = renderFn(item.tex, item.display);
    checkMathOutput(engineId, item.tex, out);
    totalBytes += byteLength(out);
    lastOutput = out;
  }
  return { totalBytes, verifiedCount: items.length, sampleOutput: lastOutput };
}

function runPass(renderFn, items) {
  let sink = 0;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const out = renderFn(item.tex, item.display);
    sink += out.length;
  }
  return sink;
}

function warmup(renderFn, items, warmupMs) {
  const deadline = performance.now() + warmupMs;
  let sink = 0;
  let runs = 0;
  while (runs < 2 || performance.now() < deadline) {
    sink += runPass(renderFn, items);
    runs += 1;
  }
  return sink;
}

function calibrateIterations(renderFn, items, targetMs) {
  let iters = 1;
  let sink = 0;
  while (iters < 100_000) {
    const t0 = performance.now();
    for (let i = 0; i < iters; i += 1) {
      sink += runPass(renderFn, items);
    }
    const elapsed = performance.now() - t0;
    if (elapsed >= targetMs) {
      return { iters, sink };
    }
    if (elapsed <= 0.05) {
      iters *= 8;
    } else {
      const scaled = Math.ceil((iters * targetMs) / elapsed);
      iters = Math.max(iters + 1, Math.min(scaled, iters * 8));
    }
  }
  return { iters, sink };
}

function timeSample(renderFn, items, iters) {
  const t0 = performance.now();
  let sink = 0;
  for (let i = 0; i < iters; i += 1) {
    sink += runPass(renderFn, items);
  }
  const elapsedMs = performance.now() - t0;
  if (sink === 0) {
    throw new Error('Measured pass produced zero total output length.');
  }
  return (elapsedMs * 1000) / iters;
}

function benchmarkMathWorkload({
  id,
  label,
  items,
  bloodMath,
  katexMath,
  katexUnavailableError,
  rounds,
  warmupMs,
  targetMs,
  onProgress,
}) {
  const bloodVal = validateItems('blood', bloodMath, items);
  let katexVal;
  let katexError = katexUnavailableError || null;
  if (!katexError && typeof katexMath === 'function') {
    try {
      katexVal = validateItems('katex', katexMath, items);
    } catch (err) {
      katexError = err && err.message ? err.message : 'KaTeX failed to render this input.';
    }
  }

  warmup(bloodMath, items, warmupMs);
  const bloodCal = calibrateIterations(bloodMath, items, targetMs);

  if (katexError || !katexVal) {
    const bloodSamples = [];
    // Discard 1 priming round.
    timeSample(bloodMath, items, bloodCal.iters);
    for (let r = 0; r < rounds; r += 1) {
      bloodSamples.push(timeSample(bloodMath, items, bloodCal.iters));
      if (onProgress) onProgress(r + 1, rounds);
    }
    const bs = summarize(bloodSamples);
    return {
      id,
      label,
      count: items.length,
      iterationsPerSample: { blood: bloodCal.iters, katex: 0 },
      blood: {
        samplesUsPerPass: bloodSamples,
        statsUsPerPass: bs,
        usPerFormula: bs.median / items.length,
        formulasPerSec: bs.median > 0 ? (1e6 / bs.median) * items.length : 0,
        outputBytesPerPass: bloodVal.totalBytes,
        verifiedCount: bloodVal.verifiedCount,
      },
      katex: null,
      katexError: katexError || 'KaTeX baseline unavailable.',
      ratio: null,
    };
  }

  warmup(katexMath, items, warmupMs);
  const katexCal = calibrateIterations(katexMath, items, targetMs);

  const bloodSamples = [];
  const katexSamples = [];
  const pairedRatios = [];

  // Discard 1 priming round in interleaved order.
  timeSample(bloodMath, items, bloodCal.iters);
  timeSample(katexMath, items, katexCal.iters);

  for (let r = 0; r < rounds; r += 1) {
    let bUs;
    let kUs;
    if (r % 2 === 0) {
      bUs = timeSample(bloodMath, items, bloodCal.iters);
      kUs = timeSample(katexMath, items, katexCal.iters);
    } else {
      kUs = timeSample(katexMath, items, katexCal.iters);
      bUs = timeSample(bloodMath, items, bloodCal.iters);
    }
    bloodSamples.push(bUs);
    katexSamples.push(kUs);
    if (bUs > 0 && kUs > 0) {
      pairedRatios.push(kUs / bUs);
    }
    if (onProgress) onProgress(r + 1, rounds);
  }

  const bs = summarize(bloodSamples);
  const ks = summarize(katexSamples);
  const rs = pairedRatios.length > 0 ? summarize(pairedRatios) : null;

  return {
    id,
    label,
    count: items.length,
    iterationsPerSample: { blood: bloodCal.iters, katex: katexCal.iters },
    blood: {
      samplesUsPerPass: bloodSamples,
      statsUsPerPass: bs,
      usPerFormula: bs.median / items.length,
      formulasPerSec: bs.median > 0 ? (1e6 / bs.median) * items.length : 0,
      outputBytesPerPass: bloodVal.totalBytes,
      verifiedCount: bloodVal.verifiedCount,
    },
    katex: {
      samplesUsPerPass: katexSamples,
      statsUsPerPass: ks,
      usPerFormula: ks.median / items.length,
      formulasPerSec: ks.median > 0 ? (1e6 / ks.median) * items.length : 0,
      outputBytesPerPass: katexVal.totalBytes,
      verifiedCount: katexVal.verifiedCount,
    },
    katexError: null,
    // > 1 means Blood is faster than KaTeX MathML; < 1 means KaTeX is faster.
    ratio: rs
      ? {
          median: rs.median,
          min: rs.min,
          max: rs.max,
          q1: rs.q1,
          q3: rs.q3,
          pairedCount: rs.n,
        }
      : null,
  };
}

function benchmarkArticle({ engine, source, name, rounds, warmupMs, targetMs, onProgress }) {
  if (typeof source !== 'string' || !source.trim()) {
    return null;
  }

  // Strictly validate compiled HTML output BEFORE any warmup or timing.
  // Never time echoed raw TeX, empty output, or incomplete HTML.
  const sampleOut = engine.renderDocument(source);
  const check = validateDocumentOutput(source, sampleOut, { strictMath: true });
  if (!check.ok) {
    throw new Error(check.message);
  }

  const inputBytes = byteLength(source);
  const outputBytes = byteLength(sampleOut);

  const deadline = performance.now() + warmupMs;
  let warmRuns = 0;
  let sink = 0;
  while (warmRuns < 2 || performance.now() < deadline) {
    sink += engine.renderDocument(source).length;
    warmRuns += 1;
  }

  let iters = 1;
  while (iters < 2000) {
    const t0 = performance.now();
    for (let i = 0; i < iters; i += 1) {
      sink += engine.renderDocument(source).length;
    }
    const elapsed = performance.now() - t0;
    if (elapsed >= targetMs) break;
    if (elapsed <= 0.1) iters *= 4;
    else iters = Math.max(iters + 1, Math.min(Math.ceil((iters * targetMs) / elapsed), iters * 4));
  }

  // Discard 1 priming sample.
  for (let i = 0; i < iters; i += 1) {
    sink += engine.renderDocument(source).length;
  }

  const samplesUs = [];
  for (let r = 0; r < rounds; r += 1) {
    const t0 = performance.now();
    for (let i = 0; i < iters; i += 1) {
      sink += engine.renderDocument(source).length;
    }
    const elapsedMs = performance.now() - t0;
    if (sink === 0) {
      throw new Error('Article benchmark produced zero total output length.');
    }
    samplesUs.push((elapsedMs * 1000) / iters);
    if (onProgress) onProgress(r + 1, rounds);
  }

  const stats = summarize(samplesUs);
  return {
    name,
    inputBytes,
    outputBytes,
    hasHtmlDoc: check.hasHtmlDoc,
    mathCount: check.mathCount,
    hasMerror: check.hasMerror,
    iterationsPerSample: iters,
    samplesUsPerDoc: samplesUs,
    statsUsPerDoc: stats,
    msPerDoc: stats.median / 1000,
    docsPerSec: stats.median > 0 ? 1e6 / stats.median : 0,
  };
}

async function handleRender(msg) {
  const { id, tex, mode } = msg;
  const start = performance.now();
  try {
    const engine = await getEngine();
    const runStart = performance.now();
    const output = mode === 'article'
      ? engine.renderDocument(tex)
      : engine.renderToString(tex, mode === 'display' ? BLOOD_DISPLAY : BLOOD_INLINE);
    const durationMs = performance.now() - runStart;

    if (typeof output !== 'string') {
      self.postMessage({
        id,
        type: 'render-result',
        ok: false,
        mode,
        error: { message: 'Engine returned a non-string result.', offset: null },
        durationMs,
      });
      return;
    }

    if (mode === 'article') {
      const check = validateDocumentOutput(tex, output, { strictMath: false });
      if (!check.ok) {
        self.postMessage({
          id,
          type: 'render-result',
          ok: false,
          mode,
          error: { message: check.message, code: check.code, offset: null },
          durationMs,
        });
        return;
      }
    }

    self.postMessage({
      id,
      type: 'render-result',
      ok: true,
      mode,
      output,
      bytes: byteLength(output),
      durationMs,
    });
  } catch (err) {
    const durationMs = performance.now() - start;
    const message = err && typeof err.message === 'string' && err.message.length > 0
      ? err.message
      : 'Render failed.';
    const hasOffset = err && typeof err.offset === 'number' && Number.isFinite(err.offset) && err.offset >= 0;

    if (hasOffset) {
      const offset = Math.floor(err.offset);
      const pos = utf8OffsetToPosition(tex, offset);
      self.postMessage({
        id,
        type: 'render-result',
        ok: false,
        mode,
        error: {
          message,
          offset,
          charOffset: pos.charOffset,
          line: pos.line,
          column: pos.column,
        },
        durationMs,
      });
      return;
    }

    self.postMessage({
      id,
      type: 'render-result',
      ok: false,
      mode,
      error: { message, offset: null },
      durationMs,
    });
  }
}

async function handleBenchmark(msg) {
  const {
    id,
    tex,
    mode,
    articleTex,
    articleName,
    rounds = 7,
    warmupMs = 50,
    targetMs = 15,
  } = msg;

  const postProgress = (step, totalSteps, label) => {
    self.postMessage({
      id,
      type: 'bench-progress',
      step,
      totalSteps,
      label,
    });
  };

  try {
    postProgress(0, 1, 'Loading Blood WebAssembly, corpus, and optional KaTeX baseline…');
    const [engine, corpus, katexLoad] = await Promise.all([
      getEngine(),
      getCorpus(),
      getOptionalKatex(),
    ]);

    const katex = katexLoad.ok ? katexLoad.katex : null;
    const katexUnavailableError = katexLoad.ok ? null : katexLoad.error;

    const bloodMath = (src, disp) => engine.renderToString(src, disp ? BLOOD_DISPLAY : BLOOD_INLINE);
    const katexMath = katex
      ? (src, disp) => katex.renderToString(src, disp ? KATEX_DISPLAY : KATEX_INLINE)
      : null;

    const hasCurrentMath = (mode === 'inline' || mode === 'display') && typeof tex === 'string' && tex.trim().length > 0;
    const hasArticle = typeof articleTex === 'string' && articleTex.trim().length > 0;
    const categories = corpus.CATEGORIES;
    const totalStages = (hasCurrentMath ? 1 : 0) + 1 + categories.length + (hasArticle ? 1 : 0);
    let completedStages = 0;

    let currentExpression = null;
    let currentExpressionError = null;
    if (hasCurrentMath) {
      postProgress(completedStages, totalStages, 'Measuring current expression…');
      const items = [{ id: 'current', tex, display: mode === 'display' }];
      try {
        currentExpression = benchmarkMathWorkload({
          id: 'current',
          label: mode === 'display' ? 'Current expression (display)' : 'Current expression (inline)',
          items,
          bloodMath,
          katexMath,
          katexUnavailableError,
          rounds,
          warmupMs,
          targetMs,
        });
        currentExpression.mode = mode;
        currentExpression.tex = tex;
      } catch (err) {
        currentExpressionError = err && err.message ? err.message : 'Unable to benchmark current expression.';
      }
      completedStages += 1;
    }

    postProgress(completedStages, totalStages, `Measuring mixed suite (${corpus.FORMULAS.length} formulas)…`);
    const mixedItems = corpus.FORMULAS.map((f) => ({ id: f.id, tex: f.tex, display: f.display }));
    const mixedSuite = benchmarkMathWorkload({
      id: 'suite/mixed',
      label: `Mixed formula suite (${mixedItems.length} formulas)`,
      items: mixedItems,
      bloodMath,
      katexMath,
      katexUnavailableError,
      rounds,
      warmupMs,
      targetMs,
      onProgress: (r, total) => {
        postProgress(
          completedStages + r / total,
          totalStages,
          `Measuring mixed suite (round ${r} / ${total})…`,
        );
      },
    });
    completedStages += 1;

    const categoryResults = [];
    for (const cat of categories) {
      postProgress(completedStages, totalStages, `Measuring category: ${cat}…`);
      const catItems = corpus.getFormulas({ category: cat }).map((f) => ({
        id: f.id,
        tex: f.tex,
        display: f.display,
      }));
      const res = benchmarkMathWorkload({
        id: `category/${cat}`,
        label: cat,
        items: catItems,
        bloodMath,
        katexMath,
        katexUnavailableError,
        rounds: Math.max(5, rounds - 2),
        warmupMs: Math.round(warmupMs * 0.7),
        targetMs: Math.round(targetMs * 0.8),
      });
      categoryResults.push(res);
      completedStages += 1;
    }

    let articleResult = null;
    let articleError = null;
    if (hasArticle) {
      postProgress(completedStages, totalStages, `Validating article output (${articleName || 'article'})…`);
      try {
        articleResult = benchmarkArticle({
          engine,
          source: articleTex,
          name: articleName || 'Current article',
          rounds,
          warmupMs,
          targetMs,
          onProgress: (r, total) => {
            postProgress(
              completedStages + r / total,
              totalStages,
              `Measuring article throughput (round ${r} / ${total})…`,
            );
          },
        });
      } catch (err) {
        articleError = err && err.message ? err.message : 'Article benchmark refused.';
      }
      completedStages += 1;
    }

    postProgress(totalStages, totalStages, 'Benchmark complete.');

    self.postMessage({
      id,
      type: 'bench-result',
      ok: true,
      result: {
        timestamp: new Date().toISOString(),
        sourceSnapshot: {
          mode,
          tex: typeof tex === 'string' ? tex : '',
          articleTex: typeof articleTex === 'string' ? articleTex : '',
          articleName: articleName || '',
        },
        config: {
          rounds,
          warmupMs,
          targetMs,
          katexVersion: katex ? (katex.version || 'unknown') : null,
          katexAvailable: Boolean(katex),
          katexUnavailableError,
          katexOutputMode: katex ? 'mathml' : null,
          formulaCount: mixedItems.length,
        },
        environment: {
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'Web Worker',
          hardwareConcurrency: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || null : null,
          wasmUrl: WASM_URL,
        },
        currentExpression,
        currentExpressionError,
        mixedSuite,
        categories: categoryResults,
        article: articleResult,
        articleError,
      },
    });
  } catch (err) {
    self.postMessage({
      id,
      type: 'bench-result',
      ok: false,
      error: err && err.message ? err.message : 'Benchmark failed.',
    });
  }
}

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'init') {
    const t0 = performance.now();
    getEngine()
      .then(() => {
        self.postMessage({ id: msg.id, type: 'init-result', ok: true, loadMs: performance.now() - t0 });
      })
      .catch((err) => {
        self.postMessage({
          id: msg.id,
          type: 'init-result',
          ok: false,
          error: err && err.message ? err.message : 'Failed to load Blood WebAssembly.',
        });
      });
    return;
  }

  if (msg.type === 'render') {
    handleRender(msg);
    return;
  }

  if (msg.type === 'benchmark') {
    handleBenchmark(msg);
  }
});
