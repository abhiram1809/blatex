// Validation helpers for the benchmark harness. Pure functions, no timing.
// Every check throws an Error with a descriptive message; the runner treats any
// throw as fatal (no fallback, no skipping).

import { createHash } from 'node:crypto';

export const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';

const VOID = new Set([
  'br', 'hr', 'img', 'input', 'meta', 'link', 'wbr',
  'area', 'base', 'col', 'embed', 'param', 'source', 'track',
]);

const INVISIBLE_ENTITIES = new Map([
  ['ApplyFunction', '\u2061'],
  ['InvisibleTimes', '\u2062'],
  ['InvisibleComma', '\u2063'],
  ['InvisiblePlus', '\u2064'],
]);

function findTagEnd(s, start) {
  let quote = 0;
  for (let i = start; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) quote = 0;
    } else if (ch === 0x22 || ch === 0x27) {
      quote = ch;
    } else if (ch === 0x3e) {
      return i;
    }
  }
  return -1;
}

function skipRawElement(s, afterOpen, tagLower) {
  let pos = afterOpen;
  while (pos < s.length) {
    const idx = s.indexOf('</', pos);
    if (idx === -1) return -1;
    const candStart = idx + 2;
    const candEnd = candStart + tagLower.length;
    if (candEnd <= s.length && s.slice(candStart, candEnd).toLowerCase() === tagLower) {
      let k = candEnd;
      while (k < s.length && /\s/.test(s[k])) k++;
      if (k < s.length && s.charCodeAt(k) === 0x3e) {
        return k + 1;
      }
    }
    pos = idx + 2;
  }
  return -1;
}

function skipHeadElement(s, afterOpen) {
  let i = afterOpen;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) return -1;
    i = lt;
    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      if (end === -1) return -1;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      const end = s.indexOf(']]>', i + 9);
      if (end === -1) return -1;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', i)) {
      const end = s.indexOf('?>', i + 2);
      if (end === -1) return -1;
      i = end + 2;
      continue;
    }
    if (s.startsWith('<!', i)) {
      const end = s.indexOf('>', i + 2);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    const isClose = i + 1 < s.length && s.charCodeAt(i + 1) === 0x2f;
    const nameStart = isClose ? i + 2 : i + 1;
    let j = nameStart;
    while (j < s.length && /[\w:.-]/.test(s[j])) j++;
    if (j === nameStart) {
      i++;
      continue;
    }
    const lower = s.slice(nameStart, j).toLowerCase();
    const endIdx = findTagEnd(s, j);
    if (endIdx === -1) return -1;
    const selfClose = !isClose && endIdx > nameStart && s.charCodeAt(endIdx - 1) === 0x2f;
    if (isClose && lower === 'head') return endIdx + 1;
    if (!isClose && !selfClose && (lower === 'script' || lower === 'style')) {
      const next = skipRawElement(s, endIdx + 1, lower);
      if (next === -1) return -1;
      i = next;
      continue;
    }
    i = endIdx + 1;
  }
  return -1;
}

function hasClassToken(tag, token) {
  const cls = parseStartTagAttrs(tag).get('class');
  if (!cls) return false;
  return cls.trim().split(/\s+/).includes(token);
}

function parseStartTagAttrs(tag) {
  const attrs = new Map();
  if (!tag.startsWith('<') || !tag.endsWith('>')) return attrs;
  let i = 1;
  const end = tag.endsWith('/>') ? tag.length - 2 : tag.length - 1;
  while (i < end && !/\s/.test(tag[i])) i++;
  while (i < end) {
    while (i < end && /\s/.test(tag[i])) i++;
    if (i >= end) break;
    const nameStart = i;
    while (i < end && !/\s/.test(tag[i]) && tag[i] !== '=') i++;
    const name = tag.slice(nameStart, i).toLowerCase();
    while (i < end && /\s/.test(tag[i])) i++;
    let value = '';
    if (i < end && tag[i] === '=') {
      i++;
      while (i < end && /\s/.test(tag[i])) i++;
      if (i < end && (tag[i] === '"' || tag[i] === "'")) {
        const q = tag[i++];
        const vStart = i;
        while (i < end && tag[i] !== q) i++;
        value = tag.slice(vStart, i);
        if (i < end) i++;
      } else {
        const vStart = i;
        while (i < end && !/\s/.test(tag[i])) i++;
        value = tag.slice(vStart, i);
      }
    }
    if (name) attrs.set(name, value);
  }
  return attrs;
}

/** Throws if tags are not properly nested/balanced. Returns the number of tags. */
export function assertBalancedTags(
  s,
  label = 'output',
  { allowHtmlVoid = true, singleRoot = false } = {},
) {
  const stack = [];
  let count = 0;
  let rootCount = 0;
  let i = 0;

  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) break;
    i = lt;

    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      if (end === -1) throw new Error(`${label}: unclosed HTML comment at offset ${i}`);
      i = end + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      const end = s.indexOf(']]>', i + 9);
      if (end === -1) throw new Error(`${label}: unclosed CDATA section at offset ${i}`);
      i = end + 3;
      continue;
    }
    if (s.startsWith('<!', i)) {
      const end = s.indexOf('>', i + 2);
      if (end === -1) throw new Error(`${label}: unclosed declaration at offset ${i}`);
      i = end + 1;
      continue;
    }
    if (s.startsWith('<?', i)) {
      const end = s.indexOf('?>', i + 2);
      if (end === -1) throw new Error(`${label}: unclosed processing instruction at offset ${i}`);
      i = end + 2;
      continue;
    }

    const tagStart = i;
    i++;
    const isClose = i < s.length && s.charCodeAt(i) === 0x2f;
    if (isClose) i++;

    const nameStart = i;
    if (i < s.length && /[A-Za-z]/.test(s[i])) {
      i++;
      while (i < s.length && /[\w:.-]/.test(s[i])) i++;
    }
    if (i === nameStart) {
      throw new Error(`${label}: invalid '<' at offset ${tagStart}`);
    }
    const name = s.slice(nameStart, i);

    const endIdx = findTagEnd(s, i);
    if (endIdx === -1) {
      throw new Error(`${label}: unclosed tag <${name}> starting at offset ${tagStart}`);
    }
    const selfClose = !isClose && endIdx > nameStart && s.charCodeAt(endIdx - 1) === 0x2f;
    i = endIdx + 1;
    count++;

    if (!isClose && stack.length === 0) {
      rootCount++;
      if (singleRoot && rootCount > 1) {
        throw new Error(`${label}: multiple root elements detected near offset ${tagStart}`);
      }
    }

    if (selfClose || (allowHtmlVoid && VOID.has(name.toLowerCase()))) continue;
    if (!isClose) {
      const lower = name.toLowerCase();
      if (allowHtmlVoid && (lower === 'script' || lower === 'style')) {
        const nextI = skipRawElement(s, i, lower);
        if (nextI === -1) {
          throw new Error(`${label}: unclosed raw element <${name}> starting at offset ${tagStart}`);
        }
        i = nextI;
        count++;
        continue;
      }
      stack.push(name);
    } else {
      const top = stack.pop();
      if (top !== name) {
        throw new Error(`${label}: mismatched tag </${name}> (expected </${top}>) near offset ${tagStart}`);
      }
    }
  }
  if (stack.length) throw new Error(`${label}: unclosed tag <${stack[stack.length - 1]}>`);
  if (count === 0) throw new Error(`${label}: contains no tags`);
  return count;
}

function firstMathTag(s) {
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) return null;
    i = lt;
    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      if (end === -1) return null;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      const end = s.indexOf(']]>', i + 9);
      if (end === -1) return null;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', i)) {
      const end = s.indexOf('?>', i + 2);
      if (end === -1) return null;
      i = end + 2;
      continue;
    }
    if (s.startsWith('<!', i)) {
      const end = s.indexOf('>', i + 2);
      if (end === -1) return null;
      i = end + 1;
      continue;
    }
    const isClose = i + 1 < s.length && s.charCodeAt(i + 1) === 0x2f;
    const nameStart = isClose ? i + 2 : i + 1;
    let j = nameStart;
    while (j < s.length && /[\w:.-]/.test(s[j])) j++;
    if (j === nameStart) {
      i++;
      continue;
    }
    const name = s.slice(nameStart, j);
    const endIdx = findTagEnd(s, j);
    if (endIdx === -1) return null;
    if (!isClose && name === 'math') {
      return s.slice(i, endIdx + 1);
    }
    i = endIdx + 1;
  }
  return null;
}

export function decodeEntities(s) {
  return s.replace(
    /&(?:(ApplyFunction|InvisibleTimes|InvisibleComma|InvisiblePlus)|#[xX]([0-9a-fA-F]+)|#(\d+)|(lt|gt|quot|apos|amp));/g,
    (match, inv, hex, dec, named) => {
      if (inv) return INVISIBLE_ENTITIES.get(inv);
      if (hex !== undefined) {
        const cp = parseInt(hex, 16);
        return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
      }
      if (dec !== undefined) {
        const cp = parseInt(dec, 10);
        return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
      }
      if (named === 'lt') return '<';
      if (named === 'gt') return '>';
      if (named === 'quot') return '"';
      if (named === 'apos') return "'";
      if (named === 'amp') return '&';
      return match;
    },
  );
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
  let i = 0;
  let mathStart = -1;
  let depth = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) return null;
    i = lt;
    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      if (end === -1) return null;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      const end = s.indexOf(']]>', i + 9);
      if (end === -1) return null;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', i)) {
      const end = s.indexOf('?>', i + 2);
      if (end === -1) return null;
      i = end + 2;
      continue;
    }
    if (s.startsWith('<!', i)) {
      const end = s.indexOf('>', i + 2);
      if (end === -1) return null;
      i = end + 1;
      continue;
    }
    const isClose = i + 1 < s.length && s.charCodeAt(i + 1) === 0x2f;
    const nameStart = isClose ? i + 2 : i + 1;
    let j = nameStart;
    while (j < s.length && /[\w:.-]/.test(s[j])) j++;
    if (j === nameStart) {
      i++;
      continue;
    }
    const name = s.slice(nameStart, j);
    const endIdx = findTagEnd(s, j);
    if (endIdx === -1) return null;
    const selfClose = !isClose && endIdx > nameStart && s.charCodeAt(endIdx - 1) === 0x2f;
    if (name === 'math') {
      if (!isClose) {
        if (depth === 0) mathStart = i;
        if (selfClose) {
          if (depth === 0) return s.slice(mathStart, endIdx + 1);
        } else {
          depth++;
        }
      } else if (depth > 0) {
        depth--;
        if (depth === 0) return s.slice(mathStart, endIdx + 1);
      }
    }
    i = endIdx + 1;
  }
  return null;
}

function findClosingTagStart(s, start, tagName) {
  let i = start;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) return -1;
    i = lt;
    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      if (end === -1) return -1;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      const end = s.indexOf(']]>', i + 9);
      if (end === -1) return -1;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', i)) {
      const end = s.indexOf('?>', i + 2);
      if (end === -1) return -1;
      i = end + 2;
      continue;
    }
    if (s.startsWith('</', i)) {
      const candStart = i + 2;
      const candEnd = candStart + tagName.length;
      if (candEnd <= s.length && s.slice(candStart, candEnd) === tagName) {
        let k = candEnd;
        while (k < s.length && /\s/.test(s[k])) k++;
        if (k < s.length && s.charCodeAt(k) === 0x3e) return i;
      }
    }
    i++;
  }
  return -1;
}

/** Extract decoded text of <annotation encoding="application/x-tex">...</annotation>. */
export function extractAnnotation(s) {
  const math = extractMathElement(s);
  if (!math) return null;
  let i = 0;
  while (i < math.length) {
    const lt = math.indexOf('<', i);
    if (lt === -1) return null;
    i = lt;
    if (math.startsWith('<!--', i)) {
      const end = math.indexOf('-->', i + 4);
      if (end === -1) return null;
      i = end + 3;
      continue;
    }
    if (math.startsWith('<![CDATA[', i)) {
      const end = math.indexOf(']]>', i + 9);
      if (end === -1) return null;
      i = end + 3;
      continue;
    }
    if (math.startsWith('<?', i)) {
      const end = math.indexOf('?>', i + 2);
      if (end === -1) return null;
      i = end + 2;
      continue;
    }
    if (math.startsWith('<!', i)) {
      const end = math.indexOf('>', i + 2);
      if (end === -1) return null;
      i = end + 1;
      continue;
    }
    const isClose = i + 1 < math.length && math.charCodeAt(i + 1) === 0x2f;
    const nameStart = isClose ? i + 2 : i + 1;
    let j = nameStart;
    while (j < math.length && /[\w:.-]/.test(math[j])) j++;
    if (j === nameStart) {
      i++;
      continue;
    }
    const name = math.slice(nameStart, j);
    const endIdx = findTagEnd(math, j);
    if (endIdx === -1) return null;
    const selfClose = !isClose && endIdx > nameStart && math.charCodeAt(endIdx - 1) === 0x2f;
    if (!isClose && name === 'annotation') {
      const attrs = parseStartTagAttrs(math.slice(i, endIdx + 1));
      const encoding = attrs.has('encoding') ? attrs.get('encoding') : null;
      if (selfClose) return { encoding, text: '' };
      const closeStart = findClosingTagStart(math, endIdx + 1, 'annotation');
      if (closeStart === -1) return null;
      return {
        encoding,
        text: decodeEntities(math.slice(endIdx + 1, closeStart)),
      };
    }
    i = endIdx + 1;
  }
  return null;
}

function hasErrorNode(s, { skipHtmlRaw = false } = {}) {
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) return false;
    i = lt;
    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      if (end === -1) return false;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      const end = s.indexOf(']]>', i + 9);
      if (end === -1) return false;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', i)) {
      const end = s.indexOf('?>', i + 2);
      if (end === -1) return false;
      i = end + 2;
      continue;
    }
    if (s.startsWith('<!', i)) {
      const end = s.indexOf('>', i + 2);
      if (end === -1) return false;
      i = end + 1;
      continue;
    }
    const isClose = i + 1 < s.length && s.charCodeAt(i + 1) === 0x2f;
    const nameStart = isClose ? i + 2 : i + 1;
    let j = nameStart;
    while (j < s.length && /[\w:.-]/.test(s[j])) j++;
    if (j === nameStart) {
      i++;
      continue;
    }
    const name = s.slice(nameStart, j);
    const lower = name.toLowerCase();
    const endIdx = findTagEnd(s, j);
    if (endIdx === -1) return false;
    const selfClose = !isClose && endIdx > nameStart && s.charCodeAt(endIdx - 1) === 0x2f;
    const tag = s.slice(i, endIdx + 1);
    if (!isClose) {
      if (skipHtmlRaw && !selfClose) {
        if (lower === 'head') {
          const next = skipHeadElement(s, endIdx + 1);
          i = next === -1 ? s.length : next;
          continue;
        }
        if (lower === 'script' || lower === 'style') {
          const next = skipRawElement(s, endIdx + 1, lower);
          i = next === -1 ? s.length : next;
          continue;
        }
      }
      if (
        name === 'merror' ||
        hasClassToken(tag, 'katex-error') ||
        hasClassToken(tag, 'math-core-error')
      ) {
        return true;
      }
    }
    i = endIdx + 1;
  }
  return false;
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
  if (hasErrorNode(out, { skipHtmlRaw: false })) {
    throw new Error(`${label}: output contains an error node`);
  }
  assertBalancedTags(out, label, {
    allowHtmlVoid: kind !== 'blood' && kind !== 'rust-wasm',
    singleRoot: kind === 'blood' || kind === 'rust-wasm',
  });
  const tag = firstMathTag(out);
  if (!tag) throw new Error(`${label}: no <math> start tag`);
  const attrs = parseStartTagAttrs(tag);
  if (requireNamespace) {
    if (attrs.get('xmlns') !== MATHML_NS) {
      throw new Error(`${label}: <math> lacks xmlns="${MATHML_NS}": ${tag}`);
    }
  }
  const isBlock = attrs.get('display') === 'block';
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
  let i = 0;
  while (i < out.length) {
    const lt = out.indexOf('<', i);
    if (lt === -1) break;
    i = lt;
    if (out.startsWith('<!--', i)) {
      const end = out.indexOf('-->', i + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (out.startsWith('<![CDATA[', i)) {
      const end = out.indexOf(']]>', i + 9);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (out.startsWith('<?', i)) {
      const end = out.indexOf('?>', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (out.startsWith('<!', i)) {
      const end = out.indexOf('>', i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    const isClose = i + 1 < out.length && out.charCodeAt(i + 1) === 0x2f;
    const nameStart = isClose ? i + 2 : i + 1;
    let j = nameStart;
    while (j < out.length && /[\w:.-]/.test(out[j])) j++;
    if (j === nameStart) {
      i++;
      continue;
    }
    const lower = out.slice(nameStart, j).toLowerCase();
    const endIdx = findTagEnd(out, j);
    if (endIdx === -1) break;
    const selfClose = !isClose && endIdx > nameStart && out.charCodeAt(endIdx - 1) === 0x2f;
    if (!isClose && !selfClose) {
      if (lower === 'head') {
        const next = skipHeadElement(out, endIdx + 1);
        i = next === -1 ? out.length : next;
        continue;
      }
      if (lower === 'script' || lower === 'style') {
        const next = skipRawElement(out, endIdx + 1, lower);
        i = next === -1 ? out.length : next;
        continue;
      }
    }
    if (!isClose && lower === 'body') {
      return out.slice(i);
    }
    i = endIdx + 1;
  }
  return out;
}

function findBodyTitleViolation(body) {
  let i = 0;
  while (i < body.length) {
    const lt = body.indexOf('<', i);
    if (lt === -1) return null;
    i = lt;
    if (body.startsWith('<!--', i)) {
      const end = body.indexOf('-->', i + 4);
      if (end === -1) return null;
      i = end + 3;
      continue;
    }
    if (body.startsWith('<![CDATA[', i)) {
      const end = body.indexOf(']]>', i + 9);
      if (end === -1) return null;
      i = end + 3;
      continue;
    }
    if (body.startsWith('<?', i)) {
      const end = body.indexOf('?>', i + 2);
      if (end === -1) return null;
      i = end + 2;
      continue;
    }
    if (body.startsWith('<!', i)) {
      const end = body.indexOf('>', i + 2);
      if (end === -1) return null;
      i = end + 1;
      continue;
    }
    const isClose = i + 1 < body.length && body.charCodeAt(i + 1) === 0x2f;
    const nameStart = isClose ? i + 2 : i + 1;
    let j = nameStart;
    while (j < body.length && /[\w:.-]/.test(body[j])) j++;
    if (j === nameStart) {
      i++;
      continue;
    }
    const lower = body.slice(nameStart, j).toLowerCase();
    const endIdx = findTagEnd(body, j);
    if (endIdx === -1) return null;
    const selfClose = !isClose && endIdx > nameStart && body.charCodeAt(endIdx - 1) === 0x2f;
    const tag = body.slice(i, endIdx + 1);
    if (!isClose) {
      if (!selfClose && lower === 'head') {
        const next = skipHeadElement(body, endIdx + 1);
        i = next === -1 ? body.length : next;
        continue;
      }
      if (!selfClose && (lower === 'script' || lower === 'style')) {
        const next = skipRawElement(body, endIdx + 1, lower);
        i = next === -1 ? body.length : next;
        continue;
      }
      if (lower === 'h1') return '<h1>';
      if (hasClassToken(tag, 'author')) return 'class="author"';
    }
    i = endIdx + 1;
  }
  return null;
}

function countMathTags(out) {
  let opens = 0;
  let closes = 0;
  let blocks = 0;
  let i = 0;
  while (i < out.length) {
    const lt = out.indexOf('<', i);
    if (lt === -1) break;
    i = lt;
    if (out.startsWith('<!--', i)) {
      const end = out.indexOf('-->', i + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (out.startsWith('<![CDATA[', i)) {
      const end = out.indexOf(']]>', i + 9);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (out.startsWith('<?', i)) {
      const end = out.indexOf('?>', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (out.startsWith('<!', i)) {
      const end = out.indexOf('>', i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    const isClose = i + 1 < out.length && out.charCodeAt(i + 1) === 0x2f;
    const nameStart = isClose ? i + 2 : i + 1;
    let j = nameStart;
    while (j < out.length && /[\w:.-]/.test(out[j])) j++;
    if (j === nameStart) {
      i++;
      continue;
    }
    const name = out.slice(nameStart, j);
    const endIdx = findTagEnd(out, j);
    if (endIdx === -1) break;
    const selfClose = !isClose && endIdx > nameStart && out.charCodeAt(endIdx - 1) === 0x2f;
    const lower = name.toLowerCase();
    if (!isClose) {
      if (!selfClose && lower === 'head') {
        const next = skipHeadElement(out, endIdx + 1);
        i = next === -1 ? out.length : next;
        continue;
      }
      if (!selfClose && (lower === 'script' || lower === 'style')) {
        const next = skipRawElement(out, endIdx + 1, lower);
        i = next === -1 ? out.length : next;
        continue;
      }
      if (name === 'math') {
        opens++;
        const attrs = parseStartTagAttrs(out.slice(i, endIdx + 1));
        if (attrs.get('display') === 'block') blocks++;
        if (selfClose) closes++;
      }
    } else if (name === 'math') {
      closes++;
    }
    i = endIdx + 1;
  }
  return { opens, closes, blocks };
}

function stripTagsQuoteAware(html) {
  let out = '';
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    if (lt > i) out += html.slice(i, lt);
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end === -1) break;
      out += ' ';
      i = end + 3;
      continue;
    }
    if (html.startsWith('<![CDATA[', lt)) {
      const end = html.indexOf(']]>', lt + 9);
      if (end === -1) break;
      out += html.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (html.startsWith('<?', lt)) {
      const end = html.indexOf('?>', lt + 2);
      if (end === -1) break;
      out += ' ';
      i = end + 2;
      continue;
    }
    if (html.startsWith('<!', lt)) {
      const end = html.indexOf('>', lt + 2);
      if (end === -1) break;
      out += ' ';
      i = end + 1;
      continue;
    }
    const isClose = lt + 1 < html.length && html.charCodeAt(lt + 1) === 0x2f;
    const nameStart = isClose ? lt + 2 : lt + 1;
    let j = nameStart;
    while (j < html.length && /[\w:.-]/.test(html[j])) j++;
    const lower = html.slice(nameStart, j).toLowerCase();
    const endIdx = findTagEnd(html, j);
    if (endIdx === -1) break;
    const selfClose = !isClose && endIdx > nameStart && html.charCodeAt(endIdx - 1) === 0x2f;
    out += ' ';
    if (!isClose && !selfClose && lower === 'head') {
      const next = skipHeadElement(html, endIdx + 1);
      i = next === -1 ? html.length : next;
    } else if (!isClose && !selfClose && (lower === 'script' || lower === 'style')) {
      const next = skipRawElement(html, endIdx + 1, lower);
      i = next === -1 ? html.length : next;
    } else {
      i = endIdx + 1;
    }
  }
  return out;
}

/**
 * Validate a rendered document against its article model expectations
 * (see corpus.articleExpectations).
 */
export function assertDocumentOutput(out, exp, { kind, strictBlocks = true, source = null }) {
  const label = `${kind} document`;
  if (typeof out !== 'string') throw new Error(`${label}: expected string, got ${typeof out}`);
  if (out.length === 0) throw new Error(`${label}: empty output`);
  if (hasErrorNode(out, { skipHtmlRaw: true })) {
    throw new Error(`${label}: output contains an error node`);
  }
  if (source !== null && exp.includeTitle === false) {
    for (const macro of ['\\title', '\\author', '\\maketitle']) {
      if (source.includes(macro)) {
        throw new Error(`${label}: --no-title requested but LaTeX source still contains ${macro}`);
      }
    }
  }
  const { opens: maths, closes, blocks } = countMathTags(out);
  if (maths !== exp.equations || closes !== exp.equations) {
    throw new Error(`${label}: expected ${exp.equations} <math> elements, found ${maths} open / ${closes} close`);
  }
  if (strictBlocks) {
    if (blocks !== exp.display) {
      throw new Error(`${label}: expected ${exp.display} display="block" equations, found ${blocks}`);
    }
  }
  const body = bodyHtml(out);
  const bodyText = decodeEntities(stripTagsQuoteAware(body)).replace(/\s+/g, ' ');
  if (exp.includeTitle === true) {
    if (exp.title && !bodyText.includes(exp.title)) {
      throw new Error(`${label}: document title missing from body: ${JSON.stringify(exp.title)}`);
    }
    if (exp.author && !bodyText.includes(exp.author)) {
      throw new Error(`${label}: document author missing from body: ${JSON.stringify(exp.author)}`);
    }
  } else if (exp.includeTitle === false) {
    if (exp.title && bodyText.includes(exp.title)) {
      throw new Error(`${label}: --no-title requested but title appears in body: ${JSON.stringify(exp.title)}`);
    }
    if (exp.author && bodyText.includes(exp.author)) {
      throw new Error(`${label}: --no-title requested but author appears in body: ${JSON.stringify(exp.author)}`);
    }
    const violation = findBodyTitleViolation(body);
    if (violation) {
      throw new Error(`${label}: --no-title requested but body contains ${violation}`);
    }
  }
  for (const t of exp.titles) {
    if (!bodyText.includes(t)) throw new Error(`${label}: section title missing: ${JSON.stringify(t)}`);
  }
  for (const lead of exp.leads) {
    if (!bodyText.includes(lead)) throw new Error(`${label}: paragraph text missing: ${JSON.stringify(lead)}`);
  }
  // Structural balance (only for documents; HTML void elements are tolerated).
  assertBalancedTags(out, label, { allowHtmlVoid: true, singleRoot: false });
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
