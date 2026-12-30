// Validation helpers for the benchmark harness. Pure functions, no timing.
// Every check throws an Error with a descriptive message; the runner treats any
// throw as fatal (no fallback, no skipping).

import { createHash } from 'node:crypto';

export const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'wbr']);
const TAG_RE = /<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;

const INVISIBLE_ENTITIES = new Map([
  ['ApplyFunction', '\u2061'],
  ['InvisibleTimes', '\u2062'],
  ['InvisibleComma', '\u2063'],
  ['InvisiblePlus', '\u2064'],
]);

/** Throws if tags are not properly nested/balanced. Returns the number of tags. */
export function assertBalancedTags(s, label = 'output') {
  const stack = [];
  let count = 0;
  TAG_RE.lastIndex = 0;
  let m;
  while ((m = TAG_RE.exec(s)) !== null) {
    const [, close, name, , selfClose] = m;
    count++;
    if (selfClose || VOID.has(name.toLowerCase())) continue;
    if (!close) {
      stack.push(name);
    } else {
      const top = stack.pop();
      if (top !== name) {
        throw new Error(`${label}: mismatched tag </${name}> (expected </${top}>) near offset ${m.index}`);
      }
    }
  }
  if (stack.length) throw new Error(`${label}: unclosed tag <${stack[stack.length - 1]}>`);
  if (count === 0) throw new Error(`${label}: contains no tags`);
  return count;
}

function firstMathTag(s) {
  const m = /<math(\s[^>]*)?>/.exec(s);
  return m ? m[0] : null;
}

export function decodeEntities(s) {
  return s
    .replace(/&(ApplyFunction|InvisibleTimes|InvisibleComma|InvisiblePlus);/g, (_, name) => INVISIBLE_ENTITIES.get(name))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Replace HTML5 MathML invisible-operator named entities with numeric XML
 * character references so strict XML parsers like @xmldom/xmldom can parse
 * math-core output without losing the codepoint.
 */
export function xmlSafeMathML(s) {
  return s
    .replace(/&ApplyFunction;/g, '&#x2061;')
    .replace(/&InvisibleTimes;/g, '&#x2062;')
    .replace(/&InvisibleComma;/g, '&#x2063;')
    .replace(/&InvisiblePlus;/g, '&#x2064;');
}

/** Extract the first <math ...>...</math> element from a rendered output string. */
export function extractMathElement(s) {
  const start = s.indexOf('<math');
  if (start === -1) return null;
  const end = s.indexOf('</math>', start);
  if (end === -1) return null;
  return s.slice(start, end + 7);
}

/** Extract decoded text of <annotation encoding="application/x-tex">...</annotation>. */
export function extractAnnotation(s) {
  const math = extractMathElement(s);
  if (!math) return null;
  const m = /<annotation\b([^>]*)>([\s\S]*?)<\/annotation>/.exec(math);
  if (!m) return null;
  const encMatch = /\bencoding\s*=\s*"([^"]*)"/.exec(m[1]);
  return {
    encoding: encMatch ? encMatch[1] : null,
    text: decodeEntities(m[2]),
  };
}

/**
 * Validate the result of rendering one formula.
 * kind: 'blood' | 'rust-wasm' (output must be exactly a <math> element),
 *       'katex-mathml' | 'katex-html' (output wraps a <math> element).
 */
export function assertMathOutput(out, { tex, display, kind, requireNamespace = true, requireAnnotation = true }) {
  const label = `${kind} [${display ? 'display' : 'inline'}] ${JSON.stringify(tex.length > 80 ? tex.slice(0, 77) + '...' : tex)}`;
  if (typeof out !== 'string') throw new Error(`${label}: expected string, got ${typeof out}`);
  const trimmed = out.trim();
  if (trimmed.length === 0) throw new Error(`${label}: empty output`);
  if (kind === 'blood' || kind === 'rust-wasm') {
    if (!/^<math[\s>]/.test(trimmed) || !trimmed.endsWith('</math>')) {
      throw new Error(`${label}: output is not a single <math>...</math> element: ${trimmed.slice(0, 80)}`);
    }
  } else if (!out.includes('<math') || !out.includes('</math>')) {
    throw new Error(`${label}: output has no <math> element`);
  }
  if (/<merror[\s>]/.test(out) || /class="katex-error"/.test(out) || /class="math-core-error"/.test(out)) {
    throw new Error(`${label}: output contains an error node`);
  }
  assertBalancedTags(out, label);
  const tag = firstMathTag(out);
  if (!tag) throw new Error(`${label}: no <math> start tag`);
  if (requireNamespace) {
    const nsOk = new RegExp(`\\sxmlns\\s*=\\s*"${MATHML_NS.replace(/\./g, '\\.')}"`).test(tag);
    if (!nsOk) throw new Error(`${label}: <math> lacks xmlns="${MATHML_NS}": ${tag}`);
  }
  const isBlock = /\sdisplay\s*=\s*"block"/.test(tag);
  if (display && !isBlock) throw new Error(`${label}: displayMode:true but <math> lacks display="block": ${tag}`);
  if (!display && isBlock) throw new Error(`${label}: displayMode:false but <math> has display="block"`);
  if (requireAnnotation) {
    const ann = extractAnnotation(out);
    if (!ann) throw new Error(`${label}: missing <annotation> element`);
    if (ann.encoding !== 'application/x-tex') {
      throw new Error(`${label}: expected annotation encoding="application/x-tex", got ${JSON.stringify(ann.encoding)}`);
    }
    if (ann.text !== tex) {
      throw new Error(`${label}: annotation does not match source TeX: got ${JSON.stringify(ann.text)}`);
    }
  }
}

/**
 * Normalize presentation text for cross-engine semantic comparison:
 *  - NFKC (unifies mathematical alphanumeric letters, primes, fullwidth forms)
 *  - strip invisible operators U+2061..U+2064 and whitespace
 *  - unify ∣ (U+2223) -> |, ∥ (U+2225) -> ‖ (U+2016), and ˆ (U+02C6) -> ^
 */
export function normalizeMathText(s) {
  return s
    .normalize('NFKC')
    .replace(/[\u2061-\u2064\s]+/g, '')
    .replace(/\u2223/g, '|')
    .replace(/\u2225/g, '\u2016')
    .replace(/\u02C6/g, '^');
}

/**
 * Strip Unicode VS1 (U+FE00) ONLY when it immediately follows a Mathematical
 * Script letter (U+1D49C..U+1D4CF), where MathML Core / unicode-math uses it
 * to select chancery calligraphic glyphs (e.g., U+1D4B3 U+FE00 for \mathcal{X}).
 * Returns { text, strippedCount } so callers can record the exact count rather
 * than silently discarding differences.
 */
export function stripScriptChanceryVS1(rawDecoded) {
  let strippedCount = 0;
  const text = rawDecoded.replace(/([\u{1D49C}-\u{1D4CF}])\uFE00/gu, (_, ch) => {
    strippedCount++;
    return ch;
  });
  return { text, strippedCount };
}

/** Visible MathML text (annotations removed, decoded, normalized) of the first <math> element. */
export function mathTextContent(s) {
  const math = extractMathElement(s);
  if (!math) return '';
  const stripped = math.replace(/<annotation[\s\S]*?<\/annotation>/g, '').replace(/<[^>]*>/g, '');
  return normalizeMathText(decodeEntities(stripped));
}

/**
 * Visible MathML text with an explicit, counted record of any Mathematical
 * Script chancery VS1 (U+FE00) stripped for cross-engine comparison with
 * MathML Core renderers such as math-core.
 */
export function mathTextContentWithNotes(s) {
  const math = extractMathElement(s);
  if (!math) return { text: '', scriptVS1Stripped: 0 };
  const raw = decodeEntities(math.replace(/<annotation[\s\S]*?<\/annotation>/g, '').replace(/<[^>]*>/g, ''));
  const { text, strippedCount } = stripScriptChanceryVS1(raw);
  return { text: normalizeMathText(text), scriptVS1Stripped: strippedCount };
}

function bodyHtml(out) {
  const bodyIdx = out.search(/<body[\s>]/i);
  const start = bodyIdx >= 0 ? bodyIdx : 0;
  return out
    .slice(start)
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ');
}

/**
 * Validate a rendered document against its article model expectations
 * (see corpus.articleExpectations).
 */
export function assertDocumentOutput(out, exp, { kind, strictBlocks = true, source = null }) {
  const label = `${kind} document`;
  if (typeof out !== 'string') throw new Error(`${label}: expected string, got ${typeof out}`);
  if (out.length === 0) throw new Error(`${label}: empty output`);
  if (/<merror[\s>]/.test(out) || /class="katex-error"/.test(out) || /class="math-core-error"/.test(out)) {
    throw new Error(`${label}: output contains an error node`);
  }
  if (source !== null && exp.includeTitle === false) {
    for (const macro of ['\\title', '\\author', '\\maketitle']) {
      if (source.includes(macro)) {
        throw new Error(`${label}: --no-title requested but LaTeX source still contains ${macro}`);
      }
    }
  }
  const maths = (out.match(/<math[\s>]/g) || []).length;
  const closes = (out.match(/<\/math>/g) || []).length;
  if (maths !== exp.equations || closes !== exp.equations) {
    throw new Error(`${label}: expected ${exp.equations} <math> elements, found ${maths} open / ${closes} close`);
  }
  if (strictBlocks) {
    const blocks = (out.match(/<math[^>]*\sdisplay\s*=\s*"block"/g) || []).length;
    if (blocks !== exp.display) {
      throw new Error(`${label}: expected ${exp.display} display="block" equations, found ${blocks}`);
    }
  }
  const body = bodyHtml(out);
  const bodyText = decodeEntities(body.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ');
  if (exp.includeTitle === true && exp.title && exp.author) {
    if (!bodyText.includes(exp.title)) throw new Error(`${label}: document title missing from body: ${JSON.stringify(exp.title)}`);
    if (!bodyText.includes(exp.author)) throw new Error(`${label}: document author missing from body: ${JSON.stringify(exp.author)}`);
  } else if (exp.includeTitle === false && exp.title && exp.author) {
    if (bodyText.includes(exp.title)) throw new Error(`${label}: --no-title requested but title appears in body: ${JSON.stringify(exp.title)}`);
    if (bodyText.includes(exp.author)) throw new Error(`${label}: --no-title requested but author appears in body: ${JSON.stringify(exp.author)}`);
    if (/<h1[\s>]/i.test(body)) throw new Error(`${label}: --no-title requested but body contains <h1>`);
    if (/class\s*=\s*"author"/i.test(body)) throw new Error(`${label}: --no-title requested but body contains class="author"`);
  }
  for (const t of exp.titles) {
    if (!bodyText.includes(t)) throw new Error(`${label}: section title missing: ${JSON.stringify(t)}`);
  }
  for (const lead of exp.leads) {
    if (!bodyText.includes(lead)) throw new Error(`${label}: paragraph text missing: ${JSON.stringify(lead)}`);
  }
  // Structural balance (only for documents; HTML void elements are tolerated).
  assertBalancedTags(out.replace(/<!DOCTYPE[^>]*>/i, '').replace(/<!--[\s\S]*?-->/g, ''), label);
}

export function checksum(strings) {
  const h = createHash('sha256');
  for (const s of strings) {
    h.update(s);
    h.update('\u0000');
  }
  return h.digest('hex').slice(0, 16);
}

export function sha256File(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function byteLength(strings) {
  let n = 0;
  for (const s of strings) n += Buffer.byteLength(s, 'utf8');
  return n;
}
