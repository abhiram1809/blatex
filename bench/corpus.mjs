// Benchmark corpus: formulas, deterministic variable inputs, and LaTeX articles.
//
// Everything here is pure and deterministic (seeded PRNG) so that tests can
// import it and so two benchmark runs see byte-identical inputs.
//
// Only widely supported TeX is used (no \newcommand, no packages beyond what a
// plain `article` provides). Prose never contains TeX-special characters
// (% & # _ ^ ~ \ { } $), so the very same prose can be dropped into LaTeX
// source and into an HTML assembly without any escaping differences.

// ---------------------------------------------------------------------------
// PRNG / helpers
// ---------------------------------------------------------------------------

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(seed) {
  const next = mulberry32(seed);
  return {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), // inclusive
    pick: (arr) => arr[Math.floor(next() * arr.length)],
  };
}

export function escapeHtml(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// Hand-written formula corpus
// ---------------------------------------------------------------------------
// category: simple | medium | complex | matrix
// display : default render mode used by the mixed suites (true = displayMode)

const F = (id, category, display, tex) => Object.freeze({ id, category, display, tex });

export const FORMULAS = Object.freeze([
  // ---- simple -------------------------------------------------------------
  F('pythagoras', 'simple', false, 'x^2+y^2=z^2'),
  F('mass-energy', 'simple', false, 'E=mc^2'),
  F('subscripts', 'simple', false, 'a_i+b_j-c_{ij}'),
  F('greek-sum', 'simple', false, '\\alpha+\\beta=\\gamma'),
  F('fraction', 'simple', false, '\\frac{a}{b}+\\frac{c}{d}'),
  F('euler-identity', 'simple', true, 'e^{i\\pi}+1=0'),
  F('sqrt-two', 'simple', false, '\\sqrt{2}\\approx 1.41421356'),
  F('trig-identity', 'simple', true, '\\sin^2\\theta+\\cos^2\\theta=1'),
  F('inequality', 'simple', false, 'a^2+b^2\\geq 2ab'),
  F('set-membership', 'simple', false, 'x\\in\\mathbb{R},\\ y\\in\\mathbb{Z}'),

  // ---- medium -------------------------------------------------------------
  F('quadratic', 'medium', true, 'x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}'),
  F('basel', 'medium', true, '\\sum_{n=1}^{\\infty}\\frac{1}{n^2}=\\frac{\\pi^2}{6}'),
  F('gaussian-integral', 'medium', true, '\\int_{0}^{\\infty}e^{-x^2}\\,dx=\\frac{\\sqrt{\\pi}}{2}'),
  F('sinc-limit', 'medium', false, '\\lim_{x\\to 0}\\frac{\\sin x}{x}=1'),
  F('binomial', 'medium', false, '\\binom{n}{k}=\\frac{n!}{k!\\,(n-k)!}'),
  F('delimited-power', 'medium', false, '\\left(\\frac{a}{b}\\right)^{n}=\\frac{a^n}{b^n}'),
  F('derivative-def', 'medium', true, "f'(x)=\\lim_{h\\to 0}\\frac{f(x+h)-f(x)}{h}"),
  F('taylor-exp', 'medium', true, 'e^x=\\sum_{k=0}^{\\infty}\\frac{x^k}{k!}'),
  F('bayes', 'medium', true, 'P(A\\mid B)=\\frac{P(B\\mid A)\\,P(A)}{P(B)}'),
  F('log-product', 'medium', false, '\\log(xy)=\\log x+\\log y'),

  // ---- complex ------------------------------------------------------------
  F(
    'maxwell-ampere',
    'complex',
    true,
    '\\nabla\\times\\mathbf{B}=\\mu_0\\mathbf{J}+\\mu_0\\epsilon_0\\frac{\\partial\\mathbf{E}}{\\partial t}',
  ),
  F('schrodinger', 'complex', true, 'i\\hbar\\frac{\\partial}{\\partial t}\\Psi=\\hat{H}\\Psi'),
  F(
    'euler-product',
    'complex',
    true,
    '\\prod_{p}\\frac{1}{1-p^{-s}}=\\sum_{n=1}^{\\infty}\\frac{1}{n^{s}}',
  ),
  F(
    'fourier-transform',
    'complex',
    true,
    '\\hat{f}(\\xi)=\\int_{-\\infty}^{\\infty}f(x)\\,e^{-2\\pi i x\\xi}\\,dx',
  ),
  F(
    'cauchy-integral',
    'complex',
    true,
    'f(a)=\\frac{1}{2\\pi i}\\oint_{\\gamma}\\frac{f(z)}{z-a}\\,dz',
  ),
  F(
    'continued-fraction',
    'complex',
    true,
    '\\varphi=1+\\frac{1}{1+\\frac{1}{1+\\frac{1}{1+\\frac{1}{1+\\cdots}}}}',
  ),
  F(
    'nested-radicals',
    'complex',
    true,
    '\\sqrt{1+\\sqrt{1+\\sqrt{1+\\sqrt{1+\\sqrt{1+x}}}}}',
  ),
  F(
    'normal-density',
    'complex',
    true,
    'f(x)=\\frac{1}{\\sigma\\sqrt{2\\pi}}\\exp\\left(-\\frac{(x-\\mu)^2}{2\\sigma^2}\\right)',
  ),
  F(
    'stirling',
    'complex',
    true,
    'n!\\sim\\sqrt{2\\pi n}\\left(\\frac{n}{e}\\right)^{n}\\left(1+\\frac{1}{12n}+O\\!\\left(\\frac{1}{n^2}\\right)\\right)',
  ),
  F(
    'leibniz-rule',
    'complex',
    true,
    '\\frac{d}{dx}\\int_{a(x)}^{b(x)}f(x,t)\\,dt=f(x,b(x))\\,b\'(x)-f(x,a(x))\\,a\'(x)+\\int_{a(x)}^{b(x)}\\frac{\\partial f}{\\partial x}\\,dt',
  ),
  F(
    'cross-entropy',
    'complex',
    true,
    'H(p,q)=-\\sum_{x\\in\\mathcal{X}}p(x)\\log q(x)=H(p)+D_{\\mathrm{KL}}(p\\parallel q)',
  ),
  F(
    'double-sum-integral',
    'complex',
    true,
    '\\sum_{i=1}^{n}\\sum_{j=1}^{m}\\int_{0}^{1}\\frac{x^{i+j}}{1+x^2}\\,dx\\leq\\frac{nm}{2}',
  ),

  // ---- matrix / array-like ------------------------------------------------
  F('pmatrix-2x2', 'matrix', true, '\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}'),
  F(
    'bmatrix-3x3',
    'matrix',
    true,
    '\\begin{bmatrix}1&0&0\\\\0&\\cos\\theta&-\\sin\\theta\\\\0&\\sin\\theta&\\cos\\theta\\end{bmatrix}',
  ),
  F(
    'determinant-3x3',
    'matrix',
    true,
    '\\det A=\\begin{vmatrix}a&b&c\\\\d&e&f\\\\g&h&i\\end{vmatrix}=a(ei-fh)-b(di-fg)+c(dh-eg)',
  ),
  F(
    'matrix-product',
    'matrix',
    true,
    '\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}\\begin{pmatrix}x\\\\y\\end{pmatrix}=\\begin{pmatrix}ax+by\\\\cx+dy\\end{pmatrix}',
  ),
  F(
    'identity-4x4',
    'matrix',
    true,
    'I_4=\\begin{pmatrix}1&0&0&0\\\\0&1&0&0\\\\0&0&1&0\\\\0&0&0&1\\end{pmatrix}',
  ),
  F(
    'generic-5x5',
    'matrix',
    true,
    'A=\\begin{bmatrix}a_{11}&a_{12}&\\cdots&a_{15}\\\\a_{21}&a_{22}&\\cdots&a_{25}\\\\\\vdots&\\vdots&\\ddots&\\vdots\\\\a_{51}&a_{52}&\\cdots&a_{55}\\end{bmatrix}',
  ),
  F(
    'piecewise',
    'matrix',
    true,
    '|x|=\\begin{cases}x&\\text{if }x\\geq 0\\\\-x&\\text{if }x<0\\end{cases}',
  ),
  F(
    'aligned-system',
    'matrix',
    true,
    '\\begin{aligned}x+y&=10\\\\2x-y&=2\\\\x&=4,\\ y=6\\end{aligned}',
  ),
]);

export const CATEGORIES = Object.freeze(['simple', 'medium', 'complex', 'matrix']);

export function getFormulas({ category } = {}) {
  return category ? FORMULAS.filter((f) => f.category === category) : FORMULAS.slice();
}

/** Formulas suitable for inline use inside prose (short, single-line). */
export function inlineFormulas() {
  return FORMULAS.filter((f) => f.category === 'simple' || f.category === 'medium');
}

// ---------------------------------------------------------------------------
// Variable (generated) inputs
// ---------------------------------------------------------------------------
// Every generated formula is distinct (enforced), so renderers that memoise on
// the input string get no benefit and per-call work varies in size and shape.

const VARIABLE_TEMPLATES = [
  // polynomial
  (r) => {
    const deg = r.int(2, 6);
    const terms = [];
    for (let d = deg; d >= 0; d--) {
      const c = r.int(1, 19);
      const coeff = c === 1 && d > 0 ? '' : String(c);
      terms.push(d === 0 ? String(c) : d === 1 ? `${coeff}x` : `${coeff}x^{${d}}`);
    }
    return `p(x)=${terms.join('+')}`;
  },
  // rational function
  (r) =>
    `\\frac{${r.int(1, 9)}x+${r.int(1, 9)}}{${r.int(1, 9)}x^{2}+${r.int(1, 9)}}=\\frac{${r.int(1, 99)}}{${r.int(1, 99)}}`,
  // series
  (r) => `\\sum_{k=${r.int(0, 3)}}^{${r.int(5, 40)}}\\frac{${r.int(2, 9)}^{k}}{k!}`,
  // definite integral
  (r) => {
    const a = r.int(0, 5);
    const b = a + r.int(1, 8);
    const c = r.int(1, 7);
    return `\\int_{${a}}^{${b}}x^{${c}}\\,dx=\\frac{${b}^{${c + 1}}-${a}^{${c + 1}}}{${c + 1}}`;
  },
  // matrix with numeric entries (variable size)
  (r) => {
    const rows = r.int(2, 5);
    const cols = r.int(2, 5);
    const env = r.pick(['pmatrix', 'bmatrix', 'vmatrix']);
    const body = [];
    for (let i = 0; i < rows; i++) {
      const row = [];
      for (let j = 0; j < cols; j++) row.push(r.int(-9, 99));
      body.push(row.join('&'));
    }
    return `M_{${rows}${cols}}=\\begin{${env}}${body.join('\\\\')}\\end{${env}}`;
  },
  // product-to-sum trig identity
  (r) => {
    const a = r.int(2, 9);
    const b = r.int(1, a - 1);
    return `\\sin(${a}\\theta)\\cos(${b}\\theta)=\\frac{1}{2}\\left[\\sin(${a + b}\\theta)+\\sin(${a - b}\\theta)\\right]`;
  },
  // nested radicals
  (r) => {
    const depth = r.int(2, 6);
    let s = String(r.int(2, 9));
    for (let i = 0; i < depth; i++) s = `\\sqrt{${r.int(1, 9)}+${s}}`;
    return s;
  },
  // greek / sub / superscripts
  (r) =>
    `${r.pick(['\\alpha', '\\beta', '\\gamma', '\\delta', '\\lambda', '\\mu'])}_{${r.int(1, 99)}}^{${r.int(2, 9)}}+${r.pick(['\\sigma', '\\omega', '\\phi', '\\tau'])}_{${r.int(1, 99)}}\\cdot x^{${r.int(2, 12)}}`,
  // piecewise
  (r) =>
    `f(x)=\\begin{cases}x^{${r.int(1, 5)}}+${r.int(1, 9)}&x\\geq ${r.int(0, 5)}\\\\-x^{${r.int(1, 5)}}&x<${r.int(0, 5)}\\end{cases}`,
  // limit
  (r) =>
    `\\lim_{x\\to ${r.int(0, 9)}}\\frac{x^{${r.int(2, 6)}}-${r.int(1, 50)}}{x-${r.int(1, 9)}}`,
  // product
  (r) => `\\prod_{i=1}^{${r.int(3, 30)}}\\left(1+\\frac{1}{i^{${r.int(2, 4)}}}\\right)`,
  // nested fractions
  (r) => {
    const depth = r.int(2, 6);
    let s = String(r.int(1, 9));
    for (let i = 0; i < depth; i++) s = `${r.int(1, 9)}+\\frac{1}{${s}}`;
    return s;
  },
];

/**
 * Deterministically generate `count` distinct formulas of varying shape/size.
 * Returns [{id, category:'variable', display, tex}].
 */
export function generateVariableFormulas(count, seed = 1) {
  const r = makeRng(seed);
  const seen = new Set();
  const out = [];
  let guard = 0;
  while (out.length < count) {
    const tpl = VARIABLE_TEMPLATES[out.length % VARIABLE_TEMPLATES.length];
    let tex = tpl(r);
    if (seen.has(tex)) {
      // Force uniqueness with a distinct trailing index term.
      tex += `+c_{${out.length}}`;
      if (seen.has(tex) || ++guard > count * 20) throw new Error('could not generate unique formula');
    }
    seen.add(tex);
    out.push(Object.freeze({
      id: `var-${out.length}`,
      category: 'variable',
      display: r.next() < 0.5,
      tex,
    }));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Articles
// ---------------------------------------------------------------------------

const SUBJECTS = [
  'the operator', 'the sequence', 'the estimator', 'the boundary term', 'the kernel',
  'the potential', 'the transform', 'the residual', 'the density', 'the functional',
  'the spectrum', 'the gradient', 'the invariant', 'the solution', 'the coefficient',
];
const VERBS = [
  'converges to', 'is bounded by', 'is determined by', 'depends only on', 'can be compared with',
  'is controlled by', 'reduces to', 'is equivalent to', 'is approximated by', 'is dominated by',
];
const OBJECTS = [
  'the leading term', 'a smooth reference profile', 'the average over all samples',
  'a uniform bound on the domain', 'the stationary configuration', 'the dual quantity',
  'an explicit constant', 'the limiting value', 'the corresponding eigenvalue', 'a standard normalisation',
];
const CONNECTIVES = [
  'In particular,', 'Moreover,', 'As a consequence,', 'For comparison,', 'Under mild assumptions,',
  'In the simplest case,', 'By a direct computation,', 'Recall that', 'It follows that', 'Note that',
];
const TOPICS = [
  'Preliminaries', 'Basic Estimates', 'Spectral Analysis', 'Asymptotic Behaviour', 'Numerical Examples',
  'Discrete Models', 'Variational Principles', 'Stability', 'Extensions', 'Applications',
  'Series Expansions', 'Linear Systems', 'Probabilistic Interpretation', 'Special Cases',
];

function sentence(r) {
  return `${r.pick(CONNECTIVES)} ${r.pick(SUBJECTS)} ${r.pick(VERBS)} ${r.pick(OBJECTS)}`;
}

/**
 * Build a deterministic article model.
 *
 * spec: {
 *   seed, title, author,
 *   sections, subsectionsPerSection, paragraphsPerBlock,
 *   inlinePerParagraph, displayPerBlock,
 *   variable: use generated (variable) formulas in addition to the corpus
 * }
 * Model:
 *   { title, author, sections:[{title, blocks:[Block], subsections:[{title, blocks}]}] }
 *   Block = {type:'p', segments:[{t:'text',v}|{t:'math',tex}]} | {type:'display', tex}
 */
export function generateArticle(spec = {}) {
  const {
    seed = 1,
    title = 'Notes on Analytic Estimates',
    author = 'A. Benchmark',
    sections = 5,
    subsectionsPerSection = 1,
    paragraphsPerBlock = 3,
    inlinePerParagraph = 2,
    displayPerBlock = 2,
    variable = true,
  } = spec;

  const r = makeRng(seed);
  const inlinePool = inlineFormulas().map((f) => f.tex);
  const displayPool = FORMULAS.filter((f) => f.display).map((f) => f.tex);
  if (variable) {
    const extra = generateVariableFormulas(64, seed ^ 0x9e3779b9);
    for (const f of extra) (f.display ? displayPool : inlinePool).push(f.tex);
  }

  function makeBlocks() {
    const blocks = [];
    for (let p = 0; p < paragraphsPerBlock; p++) {
      const segments = [];
      segments.push({ t: 'text', v: `${sentence(r)} ` });
      for (let k = 0; k < inlinePerParagraph; k++) {
        segments.push({ t: 'math', tex: r.pick(inlinePool) });
        segments.push({ t: 'text', v: ` ${r.pick(VERBS)} ${r.pick(OBJECTS)}. ${sentence(r)} ` });
      }
      segments.push({ t: 'text', v: `${r.pick(SUBJECTS)} ${r.pick(VERBS)} ${r.pick(OBJECTS)}.` });
      blocks.push({ type: 'p', segments });
      if (p < displayPerBlock) {
        blocks.push({ type: 'display', tex: r.pick(displayPool) });
      }
    }
    // Extra display equations beyond one per paragraph.
    for (let d = paragraphsPerBlock; d < displayPerBlock; d++) {
      blocks.push({ type: 'display', tex: r.pick(displayPool) });
    }
    return blocks;
  }

  const secs = [];
  for (let s = 0; s < sections; s++) {
    const sec = {
      title: `${r.pick(TOPICS)} ${s + 1}`,
      blocks: makeBlocks(),
      subsections: [],
    };
    for (let u = 0; u < subsectionsPerSection; u++) {
      sec.subsections.push({ title: `${r.pick(TOPICS)} ${s + 1}.${u + 1}`, blocks: makeBlocks() });
    }
    secs.push(sec);
  }
  return { title, author, sections: secs };
}

function* allBlocks(article) {
  for (const sec of article.sections) {
    yield* sec.blocks;
    for (const sub of sec.subsections) yield* sub.blocks;
  }
}

/** Counts used for equations/sec accounting and validation. */
export function articleStats(article) {
  let inline = 0;
  let display = 0;
  let paragraphs = 0;
  let sections = 0;
  let subsections = 0;
  for (const sec of article.sections) {
    sections++;
    subsections += sec.subsections.length;
  }
  for (const b of allBlocks(article)) {
    if (b.type === 'display') display++;
    else {
      paragraphs++;
      for (const seg of b.segments) if (seg.t === 'math') inline++;
    }
  }
  return { sections, subsections, paragraphs, inline, display, equations: inline + display };
}

/** Render the article model to LaTeX `article` source. */
export function articleToLatex(article, { includeTitle = true } = {}) {
  const out = [];
  out.push('\\documentclass{article}');
  if (includeTitle) {
    out.push(`\\title{${article.title}}`);
    out.push(`\\author{${article.author}}`);
  }
  out.push('\\begin{document}');
  if (includeTitle) out.push('\\maketitle');
  out.push('');
  const emit = (blocks) => {
    for (const b of blocks) {
      if (b.type === 'display') {
        out.push('\\[');
        out.push(b.tex);
        out.push('\\]');
        out.push('');
      } else {
        let line = '';
        for (const seg of b.segments) line += seg.t === 'text' ? seg.v : `$${seg.tex}$`;
        out.push(line);
        out.push('');
      }
    }
  };
  for (const sec of article.sections) {
    out.push(`\\section{${sec.title}}`);
    out.push('');
    emit(sec.blocks);
    for (const sub of sec.subsections) {
      out.push(`\\subsection{${sub.title}}`);
      out.push('');
      emit(sub.blocks);
    }
  }
  out.push('\\end{document}');
  out.push('');
  return out.join('\n');
}

/**
 * JS HTML assembly of the same article model, using a supplied math renderer
 * `renderMath(tex, displayMode) -> string`. This is NOT a LaTeX parser: the
 * structure is already known. It is the closest "equivalent" a KaTeX user can
 * build without a document parser and, importantly, it gets the parsed
 * structure for free. Prose is HTML-escaped inside the call (a real document
 * converter must do that too).
 */
export function articleToHtml(article, renderMath, { includeTitle = true } = {}) {
  let h = '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>';
  h += escapeHtml(article.title);
  h += '</title></head><body>\n<article>\n';
  if (includeTitle) {
    h += `<h1>${escapeHtml(article.title)}</h1>\n<p class="author">${escapeHtml(article.author)}</p>\n`;
  }
  const emit = (blocks) => {
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.type === 'display') {
        h += '<div class="display">';
        h += renderMath(b.tex, true);
        h += '</div>\n';
      } else {
        h += '<p>';
        const segs = b.segments;
        for (let j = 0; j < segs.length; j++) {
          const seg = segs[j];
          h += seg.t === 'text' ? escapeHtml(seg.v) : renderMath(seg.tex, false);
        }
        h += '</p>\n';
      }
    }
  };
  for (const sec of article.sections) {
    h += `<section>\n<h2>${escapeHtml(sec.title)}</h2>\n`;
    emit(sec.blocks);
    for (const sub of sec.subsections) {
      h += `<h3>${escapeHtml(sub.title)}</h3>\n`;
      emit(sub.blocks);
    }
    h += '</section>\n';
  }
  h += '</article>\n</body></html>\n';
  return h;
}

/** Every distinct piece of text the validator expects to find in a document. */
export function articleExpectations(article, { includeTitle = true } = {}) {
  const titles = [];
  const leads = [];
  const lead = (blocks) => {
    for (const b of blocks) {
      if (b.type === 'p') leads.push(b.segments[0].v.trim().split(/\s+/).slice(0, 4).join(' '));
    }
  };
  for (const sec of article.sections) {
    titles.push(sec.title);
    lead(sec.blocks);
    for (const sub of sec.subsections) {
      titles.push(sub.title);
      lead(sub.blocks);
    }
  }
  return {
    includeTitle,
    title: article.title,
    author: article.author,
    titles,
    leads,
    ...articleStats(article),
  };
}

/** Article size presets (equation counts are exact for a given preset). */
export const ARTICLE_PRESETS = Object.freeze({
  // ~1 page: 3 sections
  small: { seed: 11, sections: 3, subsectionsPerSection: 0, paragraphsPerBlock: 3, inlinePerParagraph: 2, displayPerBlock: 2 },
  // ~10 pages
  medium: { seed: 22, sections: 8, subsectionsPerSection: 2, paragraphsPerBlock: 4, inlinePerParagraph: 3, displayPerBlock: 3 },
  // ~60 pages
  large: { seed: 33, sections: 24, subsectionsPerSection: 3, paragraphsPerBlock: 5, inlinePerParagraph: 4, displayPerBlock: 4 },
  // few words, equation dominated (stress for the math path inside a document)
  'equation-heavy': { seed: 44, sections: 10, subsectionsPerSection: 1, paragraphsPerBlock: 2, inlinePerParagraph: 1, displayPerBlock: 12 },
});

// ---------------------------------------------------------------------------
// Workload definitions
// ---------------------------------------------------------------------------

/**
 * Build the list of benchmark workloads. Pure data; the runner turns them into
 * timed closures.
 *
 * math workload:     {id, group, kind:'math', description, items:[{tex, display}]}
 * document workload: {id, group, kind:'document', description, article, source, stats}
 *
 * options: { quick, seed, variableCount, articles:[preset names], includeTitle }
 */
export function buildWorkloads(options = {}) {
  const { quick = false, seed = 1, includeTitle = true } = options;
  const variableCount = options.variableCount ?? (quick ? 60 : 500);
  const articleNames = options.articles ?? (quick ? ['small', 'medium'] : Object.keys(ARTICLE_PRESETS));
  const workloads = [];
  const asItems = (list, force) =>
    list.map((f) => ({ id: f.id, tex: f.tex, display: force === undefined ? f.display : force }));

  workloads.push({
    id: 'suite/mixed',
    group: 'suite',
    kind: 'math',
    description: `all ${FORMULAS.length} corpus formulas, each in its natural mode (mixed inline/display)`,
    items: asItems(FORMULAS),
  });
  workloads.push({
    id: 'suite/inline',
    group: 'suite',
    kind: 'math',
    description: 'all corpus formulas, displayMode:false',
    items: asItems(FORMULAS, false),
  });
  workloads.push({
    id: 'suite/display',
    group: 'suite',
    kind: 'math',
    description: 'all corpus formulas, displayMode:true',
    items: asItems(FORMULAS, true),
  });
  for (const cat of CATEGORIES) {
    workloads.push({
      id: `category/${cat}`,
      group: 'category',
      kind: 'math',
      description: `corpus formulas of category "${cat}"`,
      items: asItems(getFormulas({ category: cat })),
    });
  }
  const variable = generateVariableFormulas(variableCount, seed);
  workloads.push({
    id: 'variable/generated',
    group: 'variable',
    kind: 'math',
    description: `${variableCount} distinct seeded-random formulas (seed ${seed}); defeats memoisation`,
    items: asItems(variable),
  });
  for (const f of FORMULAS) {
    workloads.push({
      id: `formula/${f.id}`,
      group: 'formula',
      kind: 'math',
      description: `single formula (${f.category}): ${f.tex.length} chars of TeX`,
      items: asItems([f]),
    });
  }
  for (const name of articleNames) {
    const preset = ARTICLE_PRESETS[name];
    if (!preset) throw new Error(`unknown article preset: ${name}`);
    const article = generateArticle(preset);
    const source = articleToLatex(article, { includeTitle });
    workloads.push({
      id: `article/${name}`,
      group: 'article',
      kind: 'document',
      description: `LaTeX article "${name}"${includeTitle ? '' : ' (no title)'}`,
      article,
      source,
      includeTitle,
      stats: articleStats(article),
    });
  }
  return workloads;
}
