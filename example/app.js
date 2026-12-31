const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';
const DEBOUNCE_MS = 120;
const MIN_ZOOM = 0.75;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.15;

const ALLOWED_MATHML_TAGS = new Set([
  'math',
  'semantics',
  'annotation',
  'annotation-xml',
  'mrow',
  'mi',
  'mn',
  'mo',
  'mtext',
  'mspace',
  'ms',
  'mfrac',
  'msqrt',
  'mroot',
  'mstyle',
  'merror',
  'mpadded',
  'mphantom',
  'mfenced',
  'menclose',
  'msub',
  'msup',
  'msubsup',
  'munder',
  'mover',
  'munderover',
  'mmultiscripts',
  'mprescripts',
  'none',
  'mtable',
  'mtr',
  'mlabeledtr',
  'mtd',
  'maction',
]);

const ALLOWED_MATHML_ATTRS = new Set([
  'display',
  'mathvariant',
  'mathsize',
  'mathcolor',
  'mathbackground',
  'scriptlevel',
  'displaystyle',
  'stretchy',
  'symmetric',
  'maxsize',
  'minsize',
  'largeop',
  'movablelimits',
  'accent',
  'accentunder',
  'lspace',
  'rspace',
  'form',
  'fence',
  'separator',
  'linethickness',
  'numalign',
  'denomalign',
  'bevelled',
  'width',
  'height',
  'depth',
  'linebreak',
  'rowalign',
  'columnalign',
  'rowspacing',
  'columnspacing',
  'rowlines',
  'columnlines',
  'frame',
  'framespacing',
  'equalrows',
  'equalcolumns',
  'side',
  'columnspan',
  'rowspan',
  'align',
  'notation',
  'encoding',
  'class',
  'dir',
  'aria-label',
  'role',
  'style',
]);

const ALLOWED_STYLE_PROPS = new Set([
  'color',
  'background',
  'background-color',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'font-variant',
  'text-align',
  'vertical-align',
  'width',
  'min-width',
  'max-width',
  'height',
  'min-height',
  'max-height',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'display',
  'line-height',
  'letter-spacing',
  'white-space',
  'visibility',
  'opacity',
  'math-style',
  'math-depth',
  'math-shift',
]);

const COMPACT_ARTICLE_TEX = `\\documentclass{article}
\\title{A Compact Note on Quadratic Roots}
\\author{blatex Playground}
\\date{2026}

\\begin{document}
\\maketitle

\\section{The Formula}

Given real coefficients $a, b, c$ with $a \\neq 0$, the equation $ax^2 + bx + c = 0$ admits the solutions:

\\begin{equation}\\label{eq:quad}
  x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}.
\\end{equation}

\\subsection{Discriminant Cases}

Let $\\Delta = b^2 - 4ac$. By \\eqref{eq:quad}, the nature of the roots follows immediately:

\\begin{enumerate}
  \\item If $\\Delta > 0$, there are \\textbf{two distinct real roots}.
  \\item If $\\Delta = 0$, there is \\emph{one repeated real root} at $x = -b/(2a)$.
  \\item If $\\Delta < 0$, there is a complex conjugate pair in $\\mathbb{C}$.
\\end{enumerate}

\\end{document}
`;

const DEFAULT_DISPLAY_TEX = [
  '\\begin{aligned}',
  '  I^2 &= \\left(\\int_{-\\infty}^{\\infty} e^{-x^2}\\,\\mathrm{d}x\\right)',
  '         \\left(\\int_{-\\infty}^{\\infty} e^{-y^2}\\,\\mathrm{d}y\\right) \\\\',
  '      &= \\int_{0}^{2\\pi}\\!\\int_{0}^{\\infty} e^{-r^2}\\,r\\,\\mathrm{d}r\\,\\mathrm{d}\\theta \\\\',
  '      &= 2\\pi \\left[-\\frac{1}{2} e^{-r^2}\\right]_{0}^{\\infty} = \\pi \\\\',
  '  I   &= \\int_{-\\infty}^{\\infty} e^{-x^2}\\,\\mathrm{d}x = \\sqrt{\\pi}',
  '\\end{aligned}',
].join('\n');

const EXAMPLES = [
  {
    id: 'gaussian-derivation',
    group: 'Display Math',
    label: 'Gaussian Derivation',
    mode: 'display',
    tex: DEFAULT_DISPLAY_TEX,
  },
  {
    id: 'fourier',
    group: 'Display Math',
    label: 'Fourier Self-Duality',
    mode: 'display',
    tex: '\\mathcal{F}\\{e^{-\\pi x^2}\\}(\\xi) = \\int_{-\\infty}^{\\infty} e^{-\\pi x^2}\\,e^{-2\\pi i x \\xi}\\,\\mathrm{d}x = e^{-\\pi \\xi^2}',
  },
  {
    id: 'matrix',
    group: 'Display Math',
    label: 'Rotation & Identity Matrices',
    mode: 'display',
    tex: [
      'R(\\theta) = \\begin{pmatrix}',
      '  \\cos\\theta & -\\sin\\theta \\\\',
      '  \\sin\\theta & \\cos\\theta',
      '\\end{pmatrix}, \\qquad',
      'I_4 = \\begin{pmatrix}',
      '  1 & 0 & 0 & 0 \\\\',
      '  0 & 1 & 0 & 0 \\\\',
      '  0 & 0 & 1 & 0 \\\\',
      '  0 & 0 & 0 & 1',
      '\\end{pmatrix}',
    ].join('\n'),
  },
  {
    id: 'bump-cases',
    group: 'Display Math',
    label: 'Smooth Bump Function',
    mode: 'display',
    tex: [
      '\\psi(x) = \\varphi(x)\\,\\varphi(1-x) = \\begin{cases}',
      '  \\exp\\left(-\\dfrac{1}{x^2} - \\dfrac{1}{(1-x)^2}\\right) & \\text{if } 0 < x < 1, \\\\',
      '  0 & \\text{otherwise.}',
      '\\end{cases}',
    ].join('\n'),
  },
  {
    id: 'aligned-maxwell',
    group: 'Display Math',
    label: 'Maxwell Equations',
    mode: 'display',
    tex: [
      '\\begin{aligned}',
      '  \\nabla \\cdot \\mathbf{E} &= \\frac{\\rho}{\\varepsilon_0} \\\\',
      '  \\nabla \\times \\mathbf{B} &= \\mu_0 \\mathbf{J} + \\mu_0 \\varepsilon_0 \\frac{\\partial \\mathbf{E}}{\\partial t}',
      '\\end{aligned}',
    ].join('\n'),
  },
  {
    id: 'series-accents',
    group: 'Display Math',
    label: 'Series, Roots & Accents',
    mode: 'display',
    tex: '\\hat{f}(x) = \\sum_{n=0}^{\\infty} \\frac{f^{(n)}(\\bar{x})}{n!}(x - \\bar{x})^n, \\quad \\tilde{r} = \\sqrt[3]{\\prod_{k=1}^{3} \\lambda_k}',
  },
  {
    id: 'error-demo',
    group: 'Display Math',
    label: 'Parse Error Demo (UTF-8)',
    mode: 'display',
    tex: '\\text{Euler — } e^{i\\pi} + \\frac{1}{2',
  },
  {
    id: 'inline-euler',
    group: 'Inline Math',
    label: "Euler's Identity",
    mode: 'inline',
    tex: 'e^{i\\pi} + 1 = 0',
  },
  {
    id: 'inline-quadratic',
    group: 'Inline Math',
    label: 'Quadratic Formula',
    mode: 'inline',
    tex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
  },
  {
    id: 'inline-limit',
    group: 'Inline Math',
    label: 'Exponential Limit',
    mode: 'inline',
    tex: '\\lim_{n \\to \\infty} \\left(1 + \\frac{1}{n}\\right)^n = e',
  },
  {
    id: 'inline-norm',
    group: 'Inline Math',
    label: 'Euclidean Norm',
    mode: 'inline',
    tex: '\\|\\mathbf{v}\\|_2 = \\sqrt{\\sum_{k=1}^{n} v_k^2}',
  },
  {
    id: 'article-full',
    group: 'Articles',
    label: 'Gaussian & Fourier Paper (article.tex)',
    mode: 'article',
    loadUrl: '/article.tex',
  },
  {
    id: 'article-compact',
    group: 'Articles',
    label: 'Compact Quadratic Note',
    mode: 'article',
    tex: COMPACT_ARTICLE_TEX,
  },
];

const BENCH_PROFILES = {
  quick: { rounds: 5, warmupMs: 30, targetMs: 10 },
  standard: { rounds: 11, warmupMs: 70, targetMs: 20 },
};

const state = {
  mode: 'display',
  editorBoundMode: 'display',
  view: 'rendered',
  zoom: 1.15,
  tabEscaped: false,
  lastOutput: '',
  lastOutputMode: 'display',
  lastValidRendered: false,
  lastError: null,
  renderSeq: 0,
  modeSwitchSeq: 0,
  debounceTimer: null,
  toastTimer: null,
  articleCache: null,
  articleFetchPromise: null,
  articleDraftInitialized: false,
  articleUserEdited: false,
  stixFontCssPromise: null,
  engineKind: 'initializing',
  worker: null,
  workerFailures: 0,
  workerDisabled: false,
  workerMsgId: 0,
  workerPending: new Map(),
  fallbackEnginePromise: null,
  benchRunning: false,
  benchRunSeq: 0,
  benchWorker: null,
  benchWorkerReject: null,
  benchMsgId: null,
  benchResult: null,
  benchContext: null,
  benchInputChangedDuringRun: false,
  drafts: {
    inline: 'e^{i\\pi} + 1 = 0',
    display: DEFAULT_DISPLAY_TEX,
    article: '',
  },
};

const els = {
  workspace: document.getElementById('workspace'),
  splitter: document.getElementById('splitter'),
  modeTabs: Array.from(document.querySelectorAll('.mode-tab')),
  mobileTabs: Array.from(document.querySelectorAll('.mobile-tab')),
  viewTabs: Array.from(document.querySelectorAll('.subtab')),
  exampleSelect: document.getElementById('example-select'),
  activeExampleBadge: document.getElementById('active-example-badge'),
  themeToggle: document.getElementById('theme-toggle'),
  shortcutsBtn: document.getElementById('shortcuts-btn'),
  shortcutsDialog: document.getElementById('shortcuts-dialog'),
  shortcutsClose: document.getElementById('shortcuts-close'),
  wrapToggle: document.getElementById('wrap-toggle'),
  clearBtn: document.getElementById('clear-btn'),
  lineGutter: document.getElementById('line-gutter'),
  texInput: document.getElementById('tex-input'),
  tabModeHint: document.getElementById('tab-mode-hint'),
  cursorPos: document.getElementById('cursor-pos'),
  staleBadge: document.getElementById('stale-badge'),
  previewActions: document.getElementById('preview-actions'),
  zoomControls: document.getElementById('zoom-controls'),
  zoomOut: document.getElementById('zoom-out'),
  zoomIn: document.getElementById('zoom-in'),
  zoomLabel: document.getElementById('zoom-label'),
  copyBtn: document.getElementById('copy-btn'),
  downloadBtn: document.getElementById('download-btn'),
  errorBanner: document.getElementById('error-banner'),
  errorTitle: document.getElementById('error-title'),
  errorMeta: document.getElementById('error-meta'),
  errorMessage: document.getElementById('error-message'),
  errorSnippet: document.getElementById('error-snippet'),
  jumpErrorBtn: document.getElementById('jump-error-btn'),
  renderedPanel: document.getElementById('rendered-panel'),
  codePanel: document.getElementById('code-panel'),
  benchPanel: document.getElementById('bench-panel'),
  benchProfile: document.getElementById('bench-profile'),
  benchRunBtn: document.getElementById('bench-run-btn'),
  benchCancelBtn: document.getElementById('bench-cancel-btn'),
  benchCopyBtn: document.getElementById('bench-copy-btn'),
  benchProgress: document.getElementById('bench-progress'),
  benchProgressLabel: document.getElementById('bench-progress-label'),
  benchProgressPct: document.getElementById('bench-progress-pct'),
  benchProgressBarWrap: document.getElementById('bench-progress-bar-wrap'),
  benchProgressBar: document.getElementById('bench-progress-bar'),
  benchError: document.getElementById('bench-error'),
  benchStaleNotice: document.getElementById('bench-stale-notice'),
  benchIntro: document.getElementById('bench-intro'),
  benchResults: document.getElementById('bench-results'),
  emptyState: document.getElementById('empty-state'),
  mathStage: document.getElementById('math-stage'),
  inlineProse: document.getElementById('inline-prose'),
  inlineMathSlot: document.getElementById('inline-math-slot'),
  displayMathSlot: document.getElementById('display-math-slot'),
  articleFrame: document.getElementById('article-frame'),
  outputCode: document.getElementById('output-code'),
  statusDot: document.getElementById('status-dot'),
  statusText: document.getElementById('status-text'),
  engineCall: document.getElementById('engine-call'),
  renderTime: document.getElementById('render-time'),
  outputSize: document.getElementById('output-size'),
  inputStats: document.getElementById('input-stats'),
  toast: document.getElementById('toast'),
};

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

function safeStorageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  if (ms < 100) return `${ms.toFixed(1)} ms`;
  return `${Math.round(ms)} ms`;
}

function formatUs(us) {
  if (typeof us !== 'number' || !Number.isFinite(us)) return '—';
  if (us < 100) return `${us.toFixed(1)} µs`;
  if (us < 1000) return `${Math.round(us)} µs`;
  return `${(us / 1000).toFixed(2)} ms`;
}

function formatRate(rate) {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '—';
  if (rate >= 1000) return `${Math.round(rate).toLocaleString()}/s`;
  if (rate >= 100) return `${rate.toFixed(0)}/s`;
  if (rate >= 10) return `${rate.toFixed(1)}/s`;
  return `${rate.toFixed(2)}/s`;
}

function formatRatioText(ratio) {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0) return '—';
  if (ratio >= 1.05) return `Blood ${ratio.toFixed(2)}× faster`;
  if (ratio <= 1 / 1.05) return `KaTeX ${(1 / ratio).toFixed(2)}× faster`;
  return `Within 5% (${ratio.toFixed(2)}×)`;
}

function formatRatioShort(ratio) {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0) return '—';
  if (ratio >= 1) return `${ratio.toFixed(2)}×`;
  return `1/${(1 / ratio).toFixed(2)}×`;
}

function formatPct(fraction) {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return '—';
  return `±${(fraction * 100).toFixed(1)}%`;
}

function utf8OffsetToPosition(source, byteOffset) {
  const bytes = utf8Encoder.encode(source);
  let clamped = Math.min(Math.max(0, Math.floor(byteOffset)), bytes.length);
  while (clamped > 0 && clamped < bytes.length && (bytes[clamped] & 0xc0) === 0x80) {
    clamped -= 1;
  }
  const prefix = utf8Decoder.decode(bytes.subarray(0, clamped));
  const lines = prefix.split('\n');
  return {
    clampedByteOffset: clamped,
    charOffset: prefix.length,
    line: lines.length,
    column: Array.from(lines[lines.length - 1]).length + 1,
  };
}

function validateDocumentOutput(source, output) {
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
  return { ok: true };
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunks = [];
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

// Cached same-origin fetch of STIX Two Math + OFL license CSS for sandboxed iframe previews
// and self-contained article HTML downloads. Never mutates state.lastOutput or raw stats.
function getEmbeddedStixFontCss() {
  if (!state.stixFontCssPromise) {
    state.stixFontCssPromise = Promise.all([
      fetch('/assets/stix-two-math.woff2').then((res) => (res.ok ? res.arrayBuffer() : null)),
      fetch('/assets/OFL.txt').then((res) => (res.ok ? res.text() : '')),
    ])
      .then(([fontBuf, licenseText]) => {
        if (!fontBuf || fontBuf.byteLength === 0) return '';
        const b64 = arrayBufferToBase64(fontBuf);
        const safeLicense = (licenseText || 'STIX Two Math — SIL Open Font License 1.1')
          .replace(/\*\//g, '* /')
          .trim();
        return `/*\n${safeLicense}\n*/\n@font-face{font-family:"STIX Two Math";font-style:normal;font-weight:400;src:url("data:font/woff2;base64,${b64}") format("woff2");}`;
      })
      .catch(() => '');
  }
  return state.stixFontCssPromise;
}

function injectHeadNodes(html, { metaCsp = '', fontCss = '' } = {}) {
  if (!metaCsp && !fontCss) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let head = doc.head;
  if (!head) {
    head = doc.createElement('head');
    doc.documentElement.insertBefore(head, doc.documentElement.firstChild);
  }
  // Keep <meta charset> / Content-Type first (within HTML's 1024-byte sniff window).
  let insertAfter = null;
  for (const child of Array.from(head.children)) {
    if (child.tagName === 'META') {
      const httpEquiv = (child.getAttribute('http-equiv') || '').toLowerCase();
      if (child.hasAttribute('charset') || httpEquiv === 'content-type') {
        insertAfter = child;
      }
    }
  }
  if (metaCsp) {
    const metaEl = doc.createElement('meta');
    metaEl.setAttribute('http-equiv', 'Content-Security-Policy');
    metaEl.setAttribute('content', metaCsp);
    if (insertAfter) {
      head.insertBefore(metaEl, insertAfter.nextSibling);
    } else {
      head.insertBefore(metaEl, head.firstChild);
    }
    insertAfter = metaEl;
  }
  if (fontCss) {
    const styleEl = doc.createElement('style');
    styleEl.setAttribute('data-blatex-font', 'stix-two-math');
    styleEl.textContent = fontCss;
    head.appendChild(styleEl);
  }
  return `<!doctype html>\n${doc.documentElement.outerHTML}`;
}

// Defensive inner CSP + self-contained STIX Two Math injected only into the sandboxed
// iframe preview copy. state.lastOutput remains untouched for Output tab and Copy.
function buildPreviewSrcdoc(html, embeddedFontCss = '') {
  const metaCsp =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none';";
  return injectHeadNodes(html, { metaCsp, fontCss: embeddedFontCss });
}

const MAX_WORKER_FAILURES = 2;

function rejectPendingWorker(reason) {
  for (const [, entry] of state.workerPending) {
    entry.reject(new Error(reason));
  }
  state.workerPending.clear();
}

function createRenderWorker() {
  if (typeof Worker !== 'function' || state.workerDisabled) {
    return null;
  }
  try {
    const worker = new Worker('/worker.js', { type: 'module' });
    worker.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      state.workerFailures = 0;
      const pending = state.workerPending.get(msg.id);
      if (!pending) return;
      state.workerPending.delete(msg.id);
      pending.resolve(msg);
    });
    worker.addEventListener('error', () => {
      if (state.worker === worker) {
        state.worker = null;
        state.workerFailures += 1;
        if (state.workerFailures >= MAX_WORKER_FAILURES) {
          state.workerDisabled = true;
        }
        rejectPendingWorker('Web Worker stopped unexpectedly.');
      }
    });
    return worker;
  } catch {
    state.workerDisabled = true;
    return null;
  }
}

function ensureWorker() {
  if (state.workerDisabled) return null;
  if (!state.worker) {
    state.worker = createRenderWorker();
  }
  return state.worker;
}

function postToWorker(payload) {
  const worker = ensureWorker();
  if (!worker) {
    return Promise.reject(new Error('Web Worker is unavailable in this browser.'));
  }
  const id = ++state.workerMsgId;
  return new Promise((resolve, reject) => {
    state.workerPending.set(id, { resolve, reject });
    try {
      worker.postMessage({ ...payload, id });
    } catch (err) {
      state.workerPending.delete(id);
      reject(err);
    }
  });
}

async function getFallbackEngine() {
  if (!state.fallbackEnginePromise) {
    state.fallbackEnginePromise = import('/browser.mjs').then(({ load }) => load('/dist/blatex.wasm'));
  }
  return state.fallbackEnginePromise;
}

async function renderLocally(tex, mode) {
  if (ensureWorker()) {
    try {
      const res = await postToWorker({ type: 'render', tex, mode });
      state.engineKind = 'worker';
      return res;
    } catch {
      // Fall back to direct main-thread Wasm if the worker crashes or cannot load.
    }
  }

  const engine = await getFallbackEngine();
  state.engineKind = 'main';
  const t0 = performance.now();
  try {
    const output = mode === 'article'
      ? engine.renderDocument(tex)
      : engine.renderToString(tex, { displayMode: mode === 'display' });
    const durationMs = performance.now() - t0;

    if (mode === 'article') {
      const check = validateDocumentOutput(tex, output);
      if (!check.ok) {
        return {
          ok: false,
          mode,
          error: { message: check.message, code: check.code, offset: null },
          durationMs,
        };
      }
    }

    return {
      ok: true,
      mode,
      output,
      bytes: utf8Encoder.encode(output).length,
      durationMs,
    };
  } catch (err) {
    const durationMs = performance.now() - t0;
    const message = err?.message || 'Render failed.';
    const hasOffset = typeof err?.offset === 'number' && Number.isFinite(err.offset) && err.offset >= 0;
    if (hasOffset) {
      const offset = Math.floor(err.offset);
      const pos = utf8OffsetToPosition(tex, offset);
      return {
        ok: false,
        mode,
        error: { message, offset, charOffset: pos.charOffset, line: pos.line, column: pos.column },
        durationMs,
      };
    }
    return { ok: false, mode, error: { message, offset: null }, durationMs };
  }
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2000);
}

function setStatus(kind, text) {
  els.statusDot.className = `status-dot is-${kind}`;
  els.statusText.textContent = text;
}

function updateEngineSignature() {
  if (state.mode === 'article') {
    els.engineCall.textContent = 'renderDocument(tex)';
  } else if (state.mode === 'display') {
    els.engineCall.textContent = 'renderToString(tex, { displayMode: true })';
  } else {
    els.engineCall.textContent = 'renderToString(tex, { displayMode: false })';
  }
}

function updateInputStats() {
  const value = els.texInput.value;
  const bytes = utf8Encoder.encode(value).length;
  els.inputStats.textContent = `${value.length} chars · ${formatBytes(bytes)}`;
}

function updateCursorPosition() {
  const value = els.texInput.value;
  const pos = els.texInput.selectionStart || 0;
  const prefix = value.slice(0, pos);
  const lines = prefix.split('\n');
  const line = lines.length;
  const col = lines[lines.length - 1].length + 1;
  els.cursorPos.textContent = `Ln ${line}, Col ${col}`;
}

function updateLineGutter(errorLine = null) {
  const lines = els.texInput.value.split('\n');
  const count = Math.max(1, lines.length);
  const frag = document.createDocumentFragment();

  for (let i = 1; i <= count; i += 1) {
    const span = document.createElement('span');
    span.className = errorLine === i ? 'line-num is-error' : 'line-num';
    span.textContent = String(i);
    frag.appendChild(span);
  }

  els.lineGutter.replaceChildren(frag);
  els.lineGutter.scrollTop = els.texInput.scrollTop;
}

function sanitizeInlineStyle(rawStyle) {
  if (typeof rawStyle !== 'string' || !rawStyle.trim()) return '';
  if (/[\\<>@]|url\s*\(|image-set\s*\(|expression\s*\(/i.test(rawStyle)) {
    return '';
  }

  const safeParts = [];
  for (const decl of rawStyle.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!ALLOWED_STYLE_PROPS.has(prop) || !val) continue;
    safeParts.push(`${prop}: ${val}`);
  }
  return safeParts.join('; ');
}

function cloneSafeMathNode(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    return document.createTextNode(node.nodeValue || '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const tag = node.localName.toLowerCase();
  if (!ALLOWED_MATHML_TAGS.has(tag)) {
    return null;
  }

  const el = document.createElementNS(MATHML_NS, tag);
  for (const attr of node.attributes) {
    const name = attr.name.toLowerCase();
    if (!ALLOWED_MATHML_ATTRS.has(name)) continue;
    if (name === 'style') {
      const cleaned = sanitizeInlineStyle(attr.value);
      if (cleaned) el.setAttribute('style', cleaned);
      continue;
    }
    el.setAttribute(name, attr.value);
  }

  for (const child of node.childNodes) {
    const clonedChild = cloneSafeMathNode(child);
    if (clonedChild) el.appendChild(clonedChild);
  }
  return el;
}

function parseMathMLSafely(markup) {
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(markup, 'application/xml');
  let mathEl = null;

  if (!xmlDoc.querySelector('parsererror')) {
    const root = xmlDoc.documentElement;
    if (root && root.localName && root.localName.toLowerCase() === 'math') {
      mathEl = root;
    }
  }

  if (!mathEl) {
    const htmlDoc = parser.parseFromString(markup, 'text/html');
    mathEl = htmlDoc.querySelector('math');
  }

  if (!mathEl) return null;
  return cloneSafeMathNode(mathEl);
}

function buildErrorSnippet(source, line, column) {
  if (!line || !column) return null;
  const lines = source.split('\n');
  const textLine = lines[line - 1];
  if (textLine === undefined) return null;

  const prefix = `${line} | `;
  const caretPad = ' '.repeat(prefix.length + Math.max(0, column - 1));
  return `${prefix}${textLine}\n${caretPad}^`;
}

function clearErrorBanner() {
  state.lastError = null;
  els.errorBanner.hidden = true;
  els.staleBadge.hidden = true;
  els.renderedPanel.classList.remove('is-stale');
  updateLineGutter(null);
}

function resetRenderedOutput() {
  state.lastOutput = '';
  state.lastValidRendered = false;
  els.outputCode.textContent = '';
  els.outputSize.textContent = '—';
  els.mathStage.hidden = true;
  els.articleFrame.hidden = true;
  els.articleFrame.srcdoc = '';
  els.emptyState.hidden = true;
  updateOutputActionState();
}

function showErrorBanner(source, error, mode) {
  state.lastError = error;

  // Never keep stale output from a different mode (e.g. Display MathML under Article mode).
  if (state.lastOutputMode !== mode) {
    resetRenderedOutput();
  }

  const isDocUnavailable =
    error.code === 'ECHO_DOCUMENT_OUTPUT' ||
    error.code === 'RAW_TEX_DOCUMENT_OUTPUT' ||
    error.code === 'EMPTY_DOCUMENT_OUTPUT' ||
    error.code === 'INVALID_DOCUMENT_OUTPUT';

  els.errorTitle.textContent = isDocUnavailable
    ? 'Article output unavailable'
    : typeof error.offset === 'number'
      ? 'Parse error'
      : 'Render error';

  els.errorMessage.textContent = error.message || 'Parse error.';

  const metaParts = [];
  if (typeof error.offset === 'number') {
    metaParts.push(`byte ${error.offset}`);
  }
  if (typeof error.line === 'number' && typeof error.column === 'number') {
    metaParts.push(`line ${error.line}, col ${error.column}`);
  }
  els.errorMeta.textContent = metaParts.join(' · ');

  const canJump = typeof error.charOffset === 'number';
  els.jumpErrorBtn.hidden = !canJump;

  const snippet = buildErrorSnippet(source, error.line, error.column);
  if (snippet) {
    els.errorSnippet.textContent = snippet;
    els.errorSnippet.hidden = false;
  } else {
    els.errorSnippet.hidden = true;
  }

  els.errorBanner.hidden = false;
  if (state.lastValidRendered && state.lastOutputMode === mode) {
    els.staleBadge.hidden = false;
    els.renderedPanel.classList.add('is-stale');
  } else {
    els.staleBadge.hidden = true;
    els.renderedPanel.classList.remove('is-stale');
  }
  updateLineGutter(error.line || null);
}

function updatePreviewActionVisibility() {
  const isBench = state.view === 'benchmark';
  els.previewActions.hidden = isBench;
  els.zoomControls.hidden = isBench || state.view !== 'rendered' || state.mode === 'article';
}

function updateOutputActionState() {
  const hasOutput = state.lastOutput.length > 0;
  els.copyBtn.disabled = !hasOutput;
  els.downloadBtn.disabled = !hasOutput;
}

async function renderOutputSuccess(mode, source, output, bytes, durationMs, seq) {
  if (mode === 'article') {
    const check = validateDocumentOutput(source, output);
    if (!check.ok) {
      showErrorBanner(source, { message: check.message, code: check.code, offset: null }, mode);
      setStatus('error', 'Article unavailable');
      return;
    }
  }

  state.lastOutput = output;
  state.lastOutputMode = mode;
  state.lastValidRendered = true;
  els.outputCode.textContent = output;
  els.outputSize.textContent = formatBytes(bytes);
  els.renderTime.textContent = formatMs(durationMs);
  clearErrorBanner();
  updateOutputActionState();

  els.emptyState.hidden = true;

  if (mode === 'article') {
    els.mathStage.hidden = true;
    els.articleFrame.hidden = false;
    const embeddedFontCss = await getEmbeddedStixFontCss();
    if (seq !== state.renderSeq) return;
    els.articleFrame.srcdoc = buildPreviewSrcdoc(output, embeddedFontCss);
    return;
  }

  els.articleFrame.hidden = true;
  els.mathStage.hidden = false;
  const safeMath = parseMathMLSafely(output);

  if (!safeMath) {
    els.inlineProse.hidden = true;
    els.displayMathSlot.hidden = false;
    const notice = document.createElement('p');
    notice.textContent = 'Engine output did not contain a valid <math> element. Switch to Output to inspect raw markup.';
    els.displayMathSlot.replaceChildren(notice);
    return;
  }

  if (mode === 'inline') {
    els.mathStage.classList.remove('is-display');
    els.mathStage.classList.add('is-inline');
    els.displayMathSlot.hidden = true;
    els.inlineProse.hidden = false;
    els.inlineMathSlot.replaceChildren(safeMath);
  } else {
    els.mathStage.classList.remove('is-inline');
    els.mathStage.classList.add('is-display');
    els.inlineProse.hidden = true;
    els.displayMathSlot.hidden = false;
    els.displayMathSlot.replaceChildren(safeMath);
  }
}

function showEmptyState() {
  resetRenderedOutput();
  els.renderTime.textContent = '—';
  els.emptyState.hidden = false;
  clearErrorBanner();
  setStatus('idle', 'Empty input');
}

async function performRender({ immediate = false } = {}) {
  clearTimeout(state.debounceTimer);
  const tex = els.texInput.value;
  const mode = state.mode;
  state.drafts[mode] = tex;

  if (!tex.trim()) {
    state.renderSeq += 1;
    showEmptyState();
    return;
  }

  const run = async () => {
    const seq = ++state.renderSeq;
    setStatus('busy', 'Rendering…');

    try {
      const data = await renderLocally(tex, mode);
      if (seq !== state.renderSeq) return;

      updateEngineSignature();
      if (data && data.ok) {
        await renderOutputSuccess(mode, tex, data.output, data.bytes, data.durationMs, seq);
        if (seq !== state.renderSeq) return;
        if (!state.lastError) {
          setStatus('ok', state.engineKind === 'worker' ? 'Rendered (Wasm)' : 'Rendered');
        }
        return;
      }

      const err = (data && data.error) || { message: 'Render failed.' };
      if (data && typeof data.durationMs === 'number') {
        els.renderTime.textContent = formatMs(data.durationMs);
      }
      showErrorBanner(tex, err, mode);
      setStatus(
        'error',
        err.code === 'ECHO_DOCUMENT_OUTPUT' || err.code === 'INVALID_DOCUMENT_OUTPUT'
          ? 'Article unavailable'
          : typeof err.offset === 'number'
            ? 'Parse error'
            : 'Render error',
      );
    } catch (err) {
      if (seq !== state.renderSeq) return;
      showErrorBanner(tex, { message: err?.message || 'Unable to load Blood WebAssembly.' }, mode);
      setStatus('error', 'Wasm load error');
    }
  };

  if (immediate) {
    await run();
  } else {
    state.debounceTimer = setTimeout(run, DEBOUNCE_MS);
  }
}

async function setMode(nextMode, { loadDraft = true, badge = null } = {}) {
  const seq = ++state.modeSwitchSeq;

  if (state.editorBoundMode !== null && state.editorBoundMode !== nextMode) {
    state.drafts[state.editorBoundMode] = els.texInput.value;
  }
  state.mode = nextMode;

  for (const tab of els.modeTabs) {
    const active = tab.dataset.mode === nextMode;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  }

  updatePreviewActionVisibility();
  updateEngineSignature();

  if (loadDraft) {
    if (nextMode === 'article' && !state.articleDraftInitialized && !state.drafts.article) {
      state.editorBoundMode = null;
      els.texInput.value = '';
      updateInputStats();
      updateCursorPosition();
      updateLineGutter(null);
      els.activeExampleBadge.textContent = 'Loading article.tex…';
      if (!state.articleFetchPromise) {
        state.articleFetchPromise = fetchExampleArticle().finally(() => {
          state.articleFetchPromise = null;
        });
      }
      try {
        const fetched = await state.articleFetchPromise;
        if (!state.articleUserEdited && !state.drafts.article) {
          state.drafts.article = fetched;
        }
        state.articleDraftInitialized = true;
        if (state.mode !== 'article' || seq !== state.modeSwitchSeq) return;
        badge = badge || 'article.tex';
      } catch {
        if (!state.articleUserEdited && !state.drafts.article) {
          state.drafts.article = COMPACT_ARTICLE_TEX;
        }
        state.articleDraftInitialized = true;
        if (state.mode !== 'article' || seq !== state.modeSwitchSeq) return;
        badge = badge || 'Compact Quadratic Note';
      }
    }

    if (state.mode !== nextMode || seq !== state.modeSwitchSeq) return;
    els.texInput.value = state.drafts[nextMode] || '';
    state.editorBoundMode = nextMode;
    if (badge) {
      els.activeExampleBadge.textContent = badge;
    } else if (nextMode === 'inline') {
      els.activeExampleBadge.textContent = 'Inline draft';
    } else if (nextMode === 'display') {
      els.activeExampleBadge.textContent = 'Display draft';
    } else {
      els.activeExampleBadge.textContent = 'Article draft';
    }
    updateInputStats();
    updateCursorPosition();
    updateLineGutter(null);
  }

  onSourceChangedForBenchmark();
  performRender({ immediate: true });
}

function setView(nextView) {
  state.view = nextView;
  for (const tab of els.viewTabs) {
    const active = tab.dataset.view === nextView;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  els.renderedPanel.hidden = nextView !== 'rendered';
  els.codePanel.hidden = nextView !== 'code';
  els.benchPanel.hidden = nextView !== 'benchmark';
  updatePreviewActionVisibility();
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function updateBenchProgress(step, totalSteps, label) {
  const pct = totalSteps > 0 ? Math.min(100, Math.max(0, Math.round((step / totalSteps) * 100))) : 0;
  els.benchProgressLabel.textContent = label || 'Running benchmark…';
  els.benchProgressPct.textContent = `${pct}%`;
  els.benchProgressBar.style.width = `${pct}%`;
  els.benchProgressBarWrap.setAttribute('aria-valuenow', String(pct));
}

function setBenchRunning(running) {
  state.benchRunning = running;
  els.benchRunBtn.disabled = running;
  els.benchProfile.disabled = running;
  els.benchCancelBtn.hidden = !running;
  els.benchProgress.hidden = !running;
}

function doesBenchmarkMatchCurrentInput(result) {
  if (!result || !result.sourceSnapshot) return false;
  return (
    result.sourceSnapshot.mode === state.mode &&
    result.sourceSnapshot.tex === els.texInput.value
  );
}

function onSourceChangedForBenchmark() {
  if (state.benchRunning && state.benchContext) {
    if (state.benchContext.mode !== state.mode || state.benchContext.tex !== els.texInput.value) {
      state.benchInputChangedDuringRun = true;
    }
  }
  if (state.benchResult) {
    const matches = doesBenchmarkMatchCurrentInput(state.benchResult);
    if (!matches) {
      renderBenchmarkResults(state.benchResult, { suppressInputScoped: true });
    }
  }
}

function makeRatioPill(ratioObj, katexAvailable) {
  if (!ratioObj) {
    return el('span', 'bench-ratio-pill', katexAvailable ? 'No baseline' : 'Blood only');
  }
  const cls = ratioObj.median >= 1.05
    ? 'bench-ratio-pill is-blood'
    : ratioObj.median <= 1 / 1.05
      ? 'bench-ratio-pill is-katex'
      : 'bench-ratio-pill';
  return el('span', cls, formatRatioText(ratioObj.median));
}

function makeBars(bloodData, katexData) {
  const wrap = el('div', 'bench-bars');
  const bloodRate = bloodData.formulasPerSec;
  const katexRate = katexData ? katexData.formulasPerSec : null;
  const maxRate = Math.max(bloodRate || 0, katexRate || 0, 1);

  const addRow = (name, data, fillClass) => {
    const row = el('div', 'bench-bar-row');
    row.appendChild(el('span', 'bench-bar-name', name));
    const track = el('div', 'bench-bar-track');
    const fill = el('div', `bench-bar-fill ${fillClass}`);
    fill.style.width = `${Math.max(2, Math.round((data.formulasPerSec / maxRate) * 100))}%`;
    track.appendChild(fill);
    row.appendChild(track);
    row.appendChild(el('span', 'bench-bar-metric', `${formatRate(data.formulasPerSec)} · ${formatUs(data.usPerFormula)}`));
    wrap.appendChild(row);
  };

  addRow('Blood Wasm', bloodData, 'is-blood');
  if (katexData) {
    addRow('KaTeX MathML', katexData, 'is-katex');
  }
  return wrap;
}

function makeMathSection(result, subtitleText, katexAvailable) {
  const section = el('section', 'bench-section');
  const head = el('div', 'bench-section-head');
  const titleWrap = el('div');
  titleWrap.appendChild(el('h3', 'bench-section-title', result.label));
  head.appendChild(titleWrap);
  head.appendChild(makeRatioPill(result.ratio, katexAvailable));
  section.appendChild(head);

  const body = el('div', 'bench-section-body');
  if (subtitleText) {
    body.appendChild(el('p', 'bench-note', subtitleText));
  }

  body.appendChild(makeBars(result.blood, result.katex || null));

  const tableWrap = el('div', 'bench-table-wrap');
  const table = el('table', 'bench-table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  ['Engine', 'Rate', 'Median', 'MAD', 'Bytes', 'OK'].forEach((label, idx) => {
    const th = el('th', idx > 0 ? 'num' : '', label);
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  const addEngineRow = (name, data) => {
    const tr = document.createElement('tr');
    tr.appendChild(el('td', '', name));
    tr.appendChild(el('td', 'num', `${formatRate(data.formulasPerSec)}`));
    tr.appendChild(el('td', 'num', formatUs(data.usPerFormula)));
    tr.appendChild(el('td', 'num', formatPct(data.statsUsPerPass.madPct)));
    tr.appendChild(el('td', 'num', formatBytes(data.outputBytesPerPass)));
    tr.appendChild(el('td', 'num', `${data.verifiedCount}/${result.count}`));
    tbody.appendChild(tr);
  };

  addEngineRow('Blood (Wasm)', result.blood);
  if (result.katex) {
    addEngineRow('KaTeX (MathML)', result.katex);
  }
  table.appendChild(tbody);
  tableWrap.appendChild(table);
  body.appendChild(tableWrap);

  if (result.ratio) {
    const rangeNote = `Paired round ratio (KaTeX ÷ Blood; > 1 means Blood faster): median ${result.ratio.median.toFixed(2)}× across ${result.ratio.pairedCount} interleaved rounds (range ${result.ratio.min.toFixed(2)}× – ${result.ratio.max.toFixed(2)}×).`;
    body.appendChild(el('p', 'bench-note', rangeNote));
  } else if (result.katexError) {
    body.appendChild(el('p', 'bench-note is-warn', `KaTeX baseline skipped: ${result.katexError}`));
  }

  section.appendChild(body);
  return section;
}

function renderBenchmarkResults(data, { suppressInputScoped = false } = {}) {
  state.benchResult = data;
  els.benchCopyBtn.disabled = false;
  els.benchIntro.hidden = true;
  els.benchResults.hidden = false;

  const inputMatches = !suppressInputScoped && doesBenchmarkMatchCurrentInput(data);
  const katexAvailable = Boolean(data.config && data.config.katexAvailable);

  if (!inputMatches) {
    els.benchStaleNotice.textContent =
      'Editor input or mode changed since this benchmark ran. Stale expression results are hidden — run again to measure the current input.';
    els.benchStaleNotice.hidden = false;
  } else {
    els.benchStaleNotice.hidden = true;
    els.benchStaleNotice.textContent = '';
  }

  const frag = document.createDocumentFragment();

  // Summary strip
  const strip = el('div', 'bench-summary-strip');
  const addCard = (label, value, sub, highlight = false) => {
    const card = el('div', highlight ? 'bench-stat-card is-highlight' : 'bench-stat-card');
    card.appendChild(el('div', 'bench-stat-label', label));
    card.appendChild(el('div', 'bench-stat-value', value));
    card.appendChild(el('div', 'bench-stat-sub', sub));
    strip.appendChild(card);
  };

  if (data.mixedSuite) {
    if (data.mixedSuite.ratio) {
      addCard(
        'Mixed suite ratio',
        formatRatioShort(data.mixedSuite.ratio.median),
        formatRatioText(data.mixedSuite.ratio.median),
        true,
      );
    }
    addCard(
      'Blood mixed suite',
      formatRate(data.mixedSuite.blood.formulasPerSec),
      `${formatUs(data.mixedSuite.blood.usPerFormula)} / formula`,
      !data.mixedSuite.ratio,
    );
    if (data.mixedSuite.katex) {
      addCard(
        'KaTeX MathML suite',
        formatRate(data.mixedSuite.katex.formulasPerSec),
        `${formatUs(data.mixedSuite.katex.usPerFormula)} / formula`,
      );
    }
  }

  const showArticleCard = Boolean(
    data.article &&
    data.article.hasHtmlDoc &&
    (inputMatches || data.sourceSnapshot?.mode !== 'article'),
  );
  if (showArticleCard) {
    addCard(
      'Article throughput',
      formatRate(data.article.docsPerSec),
      `${formatMs(data.article.msPerDoc)} / doc (Blood only)`,
    );
  }
  frag.appendChild(strip);

  // Current expression (suppressed if editor input or mode changed)
  if (inputMatches) {
    if (data.currentExpression) {
      const preview = data.currentExpression.tex.length > 90
        ? `${data.currentExpression.tex.slice(0, 90)}…`
        : data.currentExpression.tex;
      const curSection = makeMathSection(
        data.currentExpression,
        `Current editor expression (${data.currentExpression.mode}): ${preview}`,
        katexAvailable,
      );
      curSection.dataset.benchScope = 'current';
      frag.appendChild(curSection);
    } else if (data.currentExpressionError) {
      const errSection = el('section', 'bench-section');
      errSection.dataset.benchScope = 'current';
      const head = el('div', 'bench-section-head');
      head.appendChild(el('h3', 'bench-section-title', 'Current expression'));
      errSection.appendChild(head);
      const body = el('div', 'bench-section-body');
      body.appendChild(el('p', 'bench-note is-warn', `Skipped current expression: ${data.currentExpressionError}`));
      errSection.appendChild(body);
      frag.appendChild(errSection);
    }
  }

  // Mixed suite
  if (data.mixedSuite) {
    frag.appendChild(
      makeMathSection(
        data.mixedSuite,
        `All ${data.config.formulaCount} formulas from bench/corpus.mjs in their natural inline or display modes. Output is validated before timing.`,
        katexAvailable,
      ),
    );
  }

  // Categories table
  if (Array.isArray(data.categories) && data.categories.length > 0) {
    const catSec = el('section', 'bench-section');
    const head = el('div', 'bench-section-head');
    head.appendChild(el('h3', 'bench-section-title', 'Corpus breakdown by category'));
    catSec.appendChild(head);

    const body = el('div', 'bench-section-body');
    const tableWrap = el('div', 'bench-table-wrap');
    const table = el('table', 'bench-table');
    const thead = document.createElement('thead');
    const hrow = document.createElement('tr');
    const cols = katexAvailable
      ? ['Category', 'Formulas', 'Blood', 'KaTeX MathML', 'Ratio (K/B)']
      : ['Category', 'Formulas', 'Blood'];
    cols.forEach((label, idx) => {
      hrow.appendChild(el('th', idx > 0 ? 'num' : '', label));
    });
    thead.appendChild(hrow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const cat of data.categories) {
      const tr = document.createElement('tr');
      tr.appendChild(el('td', '', cat.label));
      tr.appendChild(el('td', 'num', String(cat.count)));
      tr.appendChild(el('td', 'num', formatRate(cat.blood.formulasPerSec)));
      if (katexAvailable) {
        tr.appendChild(el('td', 'num', cat.katex ? formatRate(cat.katex.formulasPerSec) : '—'));
        tr.appendChild(el('td', 'num', cat.ratio ? formatRatioText(cat.ratio.median) : '—'));
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    tableWrap.appendChild(table);
    body.appendChild(tableWrap);
    catSec.appendChild(body);
    frag.appendChild(catSec);
  }

  // Article throughput — strictly honest: only shown when compiled HTML+MathML verified
  if (showArticleCard || data.articleError) {
    const artSec = el('section', 'bench-section');
    const head = el('div', 'bench-section-head');
    head.appendChild(el('h3', 'bench-section-title', 'Article throughput (Blood only)'));
    head.appendChild(el('span', 'bench-ratio-pill', showArticleCard ? 'Documents/sec' : 'Skipped'));
    artSec.appendChild(head);

    const body = el('div', 'bench-section-body');
    if (showArticleCard) {
      const tableWrap = el('div', 'bench-table-wrap');
      const table = el('table', 'bench-table');
      const thead = document.createElement('thead');
      const hrow = document.createElement('tr');
      ['Document', 'Throughput', 'Median / doc', 'Spread (MAD)', 'Input', 'Output'].forEach((label, idx) => {
        hrow.appendChild(el('th', idx > 0 ? 'num' : '', label));
      });
      thead.appendChild(hrow);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      const tr = document.createElement('tr');
      tr.appendChild(el('td', '', data.article.name));
      tr.appendChild(el('td', 'num', formatRate(data.article.docsPerSec)));
      tr.appendChild(el('td', 'num', formatMs(data.article.msPerDoc)));
      tr.appendChild(el('td', 'num', formatPct(data.article.statsUsPerDoc.madPct)));
      tr.appendChild(el('td', 'num', formatBytes(data.article.inputBytes)));
      tr.appendChild(el('td', 'num', formatBytes(data.article.outputBytes)));
      tbody.appendChild(tr);
      table.appendChild(tbody);
      tableWrap.appendChild(table);
      body.appendChild(tableWrap);

      body.appendChild(
        el(
          'p',
          'bench-note',
          `Verified HTML output with ${data.article.mathCount} <math> element${data.article.mathCount === 1 ? '' : 's'}. KaTeX has no LaTeX article parser.`,
        ),
      );
    } else if (data.articleError) {
      body.appendChild(el('p', 'bench-note is-warn', `Article benchmark refused: ${data.articleError}`));
    }
    artSec.appendChild(body);
    frag.appendChild(artSec);
  }

  // Scope & conditions footer
  const cfg = data.config;
  const cores = data.environment && data.environment.hardwareConcurrency
    ? `${data.environment.hardwareConcurrency} logical cores`
    : 'unknown core count';
  const baselineText = cfg.katexAvailable
    ? `KaTeX v${cfg.katexVersion} (output: "${cfg.katexOutputMode}")`
    : 'KaTeX baseline unavailable (Blood-only run)';
  const metaText = [
    `Measured ${new Date(data.timestamp).toLocaleTimeString()} in a Web Worker (${cores})`,
    baselineText,
    `${cfg.rounds} rounds after ${cfg.warmupMs} ms warmup (~${cfg.targetMs} ms/sample).`,
  ].join(' · ');
  frag.appendChild(el('p', 'bench-meta-list', metaText));

  els.benchResults.replaceChildren(frag);
}

function runBenchmarkInDedicatedWorker(payload) {
  if (typeof Worker !== 'function') {
    return Promise.reject(new Error('Web Worker is unavailable in this browser.'));
  }
  const id = ++state.workerMsgId;
  state.benchMsgId = id;
  let worker;
  try {
    worker = new Worker('/worker.js', { type: 'module' });
  } catch (err) {
    return Promise.reject(err);
  }
  state.benchWorker = worker;

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      if (state.benchWorker === worker) {
        state.benchWorker = null;
      }
      if (state.benchWorkerReject === abort) {
        state.benchWorkerReject = null;
      }
      try {
        worker.terminate();
      } catch {
        // ignore termination error
      }
    };
    const abort = (reason) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(reason));
    };
    state.benchWorkerReject = abort;

    worker.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'bench-progress') {
        if (state.benchRunning && msg.id === id) {
          updateBenchProgress(msg.step, msg.totalSteps, msg.label);
        }
        return;
      }
      if (msg.id !== id || settled) return;
      settled = true;
      cleanup();
      resolve(msg);
    });
    worker.addEventListener('error', () => {
      abort('Benchmark Web Worker stopped unexpectedly.');
    });

    try {
      worker.postMessage({ ...payload, id });
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    }
  });
}

async function runBenchmark() {
  if (state.benchRunning) return;
  const runSeq = ++state.benchRunSeq;
  setBenchRunning(true);
  setView('benchmark');
  setMobilePane('preview');

  els.benchError.hidden = true;
  els.benchError.textContent = '';
  els.benchStaleNotice.hidden = true;
  els.benchStaleNotice.textContent = '';
  updateBenchProgress(0, 1, 'Preparing Web Worker…');

  try {
    const profileKey = els.benchProfile.value === 'quick' ? 'quick' : 'standard';
    const profile = BENCH_PROFILES[profileKey];

    const snapshotTex = els.texInput.value;
    const snapshotMode = state.mode;
    let articleTex = '';
    let articleName = 'example/article.tex';
    if (snapshotMode === 'article' && snapshotTex.trim()) {
      articleTex = snapshotTex;
      articleName = els.activeExampleBadge.textContent || 'Current article';
    } else {
      try {
        articleTex = await fetchExampleArticle();
      } catch {
        articleTex = '';
      }
    }

    if (runSeq !== state.benchRunSeq || !state.benchRunning) return;

    state.benchContext = { mode: snapshotMode, tex: snapshotTex, articleTex };
    state.benchInputChangedDuringRun = false;

    if (typeof Worker !== 'function') {
      els.benchError.textContent = 'Web Worker is unavailable in this browser; cannot run the isolated benchmark.';
      els.benchError.hidden = false;
      return;
    }

    const res = await runBenchmarkInDedicatedWorker({
      type: 'benchmark',
      tex: snapshotTex,
      mode: snapshotMode,
      articleTex,
      articleName,
      rounds: profile.rounds,
      warmupMs: profile.warmupMs,
      targetMs: profile.targetMs,
    });

    if (runSeq !== state.benchRunSeq || !state.benchRunning) return;
    if (res && res.ok && res.result) {
      const suppress = state.benchInputChangedDuringRun || !doesBenchmarkMatchCurrentInput(res.result);
      renderBenchmarkResults(res.result, { suppressInputScoped: suppress });
      showToast(suppress ? 'Benchmark complete (stale input hidden)' : 'Benchmark complete');
    } else {
      els.benchError.textContent = (res && res.error) || 'Benchmark failed.';
      els.benchError.hidden = false;
    }
  } catch (err) {
    if (runSeq !== state.benchRunSeq || !state.benchRunning) return;
    els.benchError.textContent = err?.message || 'Benchmark was interrupted.';
    els.benchError.hidden = false;
  } finally {
    if (runSeq === state.benchRunSeq) {
      state.benchMsgId = null;
      setBenchRunning(false);
    }
  }
}

function cancelBenchmark() {
  if (!state.benchRunning) return;
  state.benchRunSeq += 1;
  state.benchMsgId = null;
  state.benchContext = null;
  state.benchInputChangedDuringRun = false;
  setBenchRunning(false);
  if (state.benchWorkerReject) {
    state.benchWorkerReject('Benchmark cancelled.');
  } else if (state.benchWorker) {
    state.benchWorker.terminate();
    state.benchWorker = null;
  }
  showToast('Benchmark cancelled');
}

async function copyBenchmarkJson() {
  if (!state.benchResult) return;
  const payload = doesBenchmarkMatchCurrentInput(state.benchResult)
    ? state.benchResult
    : { ...state.benchResult, currentExpression: null, staleForCurrentEditor: true };
  const text = JSON.stringify(payload, null, 2);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const temp = document.createElement('textarea');
      temp.value = text;
      temp.style.position = 'fixed';
      temp.style.left = '-9999px';
      document.body.appendChild(temp);
      temp.select();
      document.execCommand('copy');
      temp.remove();
    }
    showToast('Copied benchmark JSON');
  } catch {
    showToast('Clipboard copy failed');
  }
}

function setMobilePane(pane) {
  els.workspace.dataset.activePane = pane;
  for (const tab of els.mobileTabs) {
    const active = tab.dataset.pane === pane;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  }
}

function setZoom(nextZoom) {
  const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(nextZoom * 100) / 100));
  state.zoom = clamped;
  document.documentElement.style.setProperty('--math-scale', String(clamped));
  els.zoomLabel.textContent = `${Math.round(clamped * 100)}%`;
}

function setTheme(theme) {
  const isDark = theme === 'dark';
  if (isDark) {
    document.documentElement.dataset.theme = 'dark';
  } else {
    delete document.documentElement.dataset.theme;
  }
  const label = isDark ? 'Switch to light theme' : 'Switch to dark theme';
  els.themeToggle.setAttribute('aria-label', label);
  els.themeToggle.setAttribute('title', label);
  els.themeToggle.setAttribute('aria-pressed', String(isDark));
  safeStorageSet('blatex-theme', theme);
}

function populateExamples() {
  const groups = new Map();
  for (const ex of EXAMPLES) {
    if (!groups.has(ex.group)) {
      const optgroup = document.createElement('optgroup');
      optgroup.label = ex.group;
      groups.set(ex.group, optgroup);
      els.exampleSelect.appendChild(optgroup);
    }
    const option = document.createElement('option');
    option.value = ex.id;
    option.textContent = ex.label;
    groups.get(ex.group).appendChild(option);
  }
}

async function fetchExampleArticle() {
  if (state.articleCache !== null) return state.articleCache;
  const response = await fetch('/article.tex');
  if (!response.ok) {
    throw new Error(`Unable to load /article.tex (HTTP ${response.status})`);
  }
  const text = await response.text();
  state.articleCache = text;
  return text;
}

async function loadExample(exampleId) {
  const ex = EXAMPLES.find((item) => item.id === exampleId);
  if (!ex) return;

  try {
    const tex = ex.loadUrl ? await fetchExampleArticle() : ex.tex;
    if (ex.mode === 'article') {
      state.articleDraftInitialized = true;
      state.articleUserEdited = true;
    }
    state.drafts[ex.mode] = tex;
    await setMode(ex.mode, { loadDraft: true, badge: ex.label });
    setView('rendered');
    setMobilePane('preview');
  } catch (err) {
    showToast(err?.message || 'Failed to load example');
  } finally {
    els.exampleSelect.value = '';
  }
}

async function copyOutput() {
  if (!state.lastOutput) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(state.lastOutput);
    } else {
      const temp = document.createElement('textarea');
      temp.value = state.lastOutput;
      temp.style.position = 'fixed';
      temp.style.left = '-9999px';
      document.body.appendChild(temp);
      temp.select();
      document.execCommand('copy');
      temp.remove();
    }
    showToast(state.lastOutputMode === 'article' ? 'Copied HTML output' : 'Copied MathML output');
  } catch {
    showToast('Clipboard copy failed');
  }
}

async function downloadOutput() {
  if (!state.lastOutput) return;
  const isArticle = state.lastOutputMode === 'article';
  const filename = isArticle ? 'blatex-article.html' : `blatex-${state.lastOutputMode}.mml`;
  const mime = isArticle ? 'text/html;charset=utf-8' : 'application/mathml+xml;charset=utf-8';

  let content = state.lastOutput;
  if (isArticle) {
    const embeddedFontCss = await getEmbeddedStixFontCss();
    content = injectHeadNodes(content, { fontCss: embeddedFontCss });
  }

  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Downloaded ${filename}`);
}

function handleEditorIndent(shiftKey) {
  const input = els.texInput;
  const start = input.selectionStart;
  const end = input.selectionEnd;
  const value = input.value;

  if (start === end && !shiftKey) {
    input.setRangeText('  ', start, end, 'end');
    input.dispatchEvent(new Event('input'));
    return;
  }

  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  const lineEndIndex = value.indexOf('\n', end);
  const blockEnd = lineEndIndex === -1 ? value.length : lineEndIndex;
  const block = value.slice(lineStart, blockEnd);
  const lines = block.split('\n');

  let updated;
  if (shiftKey) {
    updated = lines.map((line) => {
      if (line.startsWith('  ')) return line.slice(2);
      if (line.startsWith('\t')) return line.slice(1);
      if (line.startsWith(' ')) return line.slice(1);
      return line;
    });
  } else {
    updated = lines.map((line) => `  ${line}`);
  }

  const replacement = updated.join('\n');
  input.setRangeText(replacement, lineStart, blockEnd, 'preserve');
  input.dispatchEvent(new Event('input'));
}

function bindTablistArrows(tabs, onSelect) {
  tabs.forEach((tab, index) => {
    tab.addEventListener('keydown', (event) => {
      let nextIndex = -1;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = tabs.length - 1;
      if (nextIndex === -1) return;

      event.preventDefault();
      tabs[nextIndex].focus();
      onSelect(tabs[nextIndex]);
    });
  });
}

function setupSplitter() {
  let dragging = false;

  const applySplitPercent = (percent) => {
    const clamped = Math.min(75, Math.max(25, Math.round(percent)));
    document.documentElement.style.setProperty('--split-left', `${clamped}%`);
    els.splitter.setAttribute('aria-valuenow', String(clamped));
  };

  els.splitter.addEventListener('pointerdown', (event) => {
    dragging = true;
    els.workspace.classList.add('is-dragging');
    els.splitter.setPointerCapture(event.pointerId);
  });

  els.splitter.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const rect = els.workspace.getBoundingClientRect();
    const percent = ((event.clientX - rect.left) / rect.width) * 100;
    applySplitPercent(percent);
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    els.workspace.classList.remove('is-dragging');
  };

  els.splitter.addEventListener('pointerup', endDrag);
  els.splitter.addEventListener('pointercancel', endDrag);

  els.splitter.addEventListener('keydown', (event) => {
    const current = Number(els.splitter.getAttribute('aria-valuenow') || 50);
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      applySplitPercent(current - 3);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      applySplitPercent(current + 3);
    }
  });
}

function bindEvents() {
  els.modeTabs.forEach((tab) => {
    tab.addEventListener('click', () => setMode(tab.dataset.mode));
  });
  bindTablistArrows(els.modeTabs, (tab) => setMode(tab.dataset.mode));

  els.viewTabs.forEach((tab) => {
    tab.addEventListener('click', () => setView(tab.dataset.view));
  });
  bindTablistArrows(els.viewTabs, (tab) => setView(tab.dataset.view));

  els.benchRunBtn.addEventListener('click', runBenchmark);
  els.benchCancelBtn.addEventListener('click', cancelBenchmark);
  els.benchCopyBtn.addEventListener('click', copyBenchmarkJson);

  els.mobileTabs.forEach((tab) => {
    tab.addEventListener('click', () => setMobilePane(tab.dataset.pane));
  });

  els.exampleSelect.addEventListener('change', (event) => {
    if (event.target.value) loadExample(event.target.value);
  });

  els.clearBtn.addEventListener('click', () => {
    if (state.mode === 'article') {
      state.articleUserEdited = true;
    }
    els.texInput.value = '';
    state.editorBoundMode = state.mode;
    state.drafts[state.mode] = '';
    els.activeExampleBadge.textContent = 'Custom';
    updateInputStats();
    updateCursorPosition();
    updateLineGutter(null);
    onSourceChangedForBenchmark();
    performRender({ immediate: true });
    els.texInput.focus();
  });

  els.wrapToggle.addEventListener('click', () => {
    const next = els.wrapToggle.getAttribute('aria-pressed') !== 'true';
    els.wrapToggle.setAttribute('aria-pressed', String(next));
    els.texInput.classList.toggle('is-wrapped', next);
    els.texInput.setAttribute('wrap', next ? 'soft' : 'off');
    els.lineGutter.classList.toggle('is-hidden', next);
  });

  els.themeToggle.addEventListener('click', () => {
    const isDark = document.documentElement.dataset.theme === 'dark';
    setTheme(isDark ? 'light' : 'dark');
  });

  els.shortcutsBtn.addEventListener('click', () => {
    if (typeof els.shortcutsDialog.showModal === 'function') {
      els.shortcutsDialog.showModal();
    }
  });

  els.shortcutsClose.addEventListener('click', () => els.shortcutsDialog.close());
  els.shortcutsDialog.addEventListener('click', (event) => {
    if (event.target === els.shortcutsDialog) els.shortcutsDialog.close();
  });

  els.zoomOut.addEventListener('click', () => setZoom(state.zoom - ZOOM_STEP));
  els.zoomIn.addEventListener('click', () => setZoom(state.zoom + ZOOM_STEP));

  els.copyBtn.addEventListener('click', copyOutput);
  els.downloadBtn.addEventListener('click', downloadOutput);

  els.jumpErrorBtn.addEventListener('click', () => {
    if (!state.lastError || typeof state.lastError.charOffset !== 'number') return;
    setMobilePane('source');
    const offset = Math.min(Math.max(0, state.lastError.charOffset), els.texInput.value.length);
    els.texInput.focus();
    els.texInput.setSelectionRange(offset, offset);
    updateCursorPosition();
    if (typeof state.lastError.line === 'number') {
      const lineHeight = parseFloat(getComputedStyle(els.texInput).lineHeight) || 22;
      els.texInput.scrollTop = Math.max(0, (state.lastError.line - 4) * lineHeight);
      els.lineGutter.scrollTop = els.texInput.scrollTop;
    }
  });

  els.texInput.addEventListener('input', () => {
    state.editorBoundMode = state.mode;
    state.drafts[state.mode] = els.texInput.value;
    if (state.mode === 'article') {
      state.articleUserEdited = true;
    }
    updateInputStats();
    updateCursorPosition();
    updateLineGutter(null);
    onSourceChangedForBenchmark();
    performRender();
  });

  els.texInput.addEventListener('scroll', () => {
    els.lineGutter.scrollTop = els.texInput.scrollTop;
  });

  ['click', 'keyup', 'select'].forEach((evt) => {
    els.texInput.addEventListener(evt, updateCursorPosition);
  });

  els.texInput.addEventListener('focus', () => {
    state.tabEscaped = false;
    els.tabModeHint.textContent = 'Tab indents · Esc releases focus';
  });

  els.texInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      state.tabEscaped = true;
      els.tabModeHint.textContent = 'Tab moves focus · type to edit';
      return;
    }
    if (event.key === 'Tab' && !state.tabEscaped && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      handleEditorIndent(event.shiftKey);
      return;
    }
    if (state.tabEscaped && event.key.length === 1) {
      state.tabEscaped = false;
      els.tabModeHint.textContent = 'Tab indents · Esc releases focus';
    }
  });

  window.addEventListener('keydown', (event) => {
    const mod = event.ctrlKey || event.metaKey;

    if (mod && event.key === 'Enter') {
      event.preventDefault();
      performRender({ immediate: true });
      return;
    }

    if (mod && event.key.toLowerCase() === 's') {
      event.preventDefault();
      downloadOutput();
      return;
    }

    if (event.altKey && !mod && !event.shiftKey) {
      if (event.key === '1') {
        event.preventDefault();
        setMode('inline');
      } else if (event.key === '2') {
        event.preventDefault();
        setMode('display');
      } else if (event.key === '3') {
        event.preventDefault();
        setMode('article');
      }
      return;
    }

    if (
      event.key === '?' &&
      !mod &&
      !event.altKey &&
      document.activeElement !== els.texInput &&
      document.activeElement?.tagName !== 'INPUT' &&
      !els.shortcutsDialog.open
    ) {
      event.preventDefault();
      if (typeof els.shortcutsDialog.showModal === 'function') {
        els.shortcutsDialog.showModal();
      }
    }
  });

  setupSplitter();
}

function init() {
  const savedTheme = safeStorageGet('blatex-theme');
  setTheme(savedTheme === 'dark' ? 'dark' : 'light');

  populateExamples();
  setZoom(state.zoom);
  updatePreviewActionVisibility();
  updateEngineSignature();
  bindEvents();

  els.texInput.value = EXAMPLES[0].tex;
  els.activeExampleBadge.textContent = EXAMPLES[0].label;
  updateInputStats();
  updateCursorPosition();
  updateLineGutter(null);
  performRender({ immediate: true });
}

init();
