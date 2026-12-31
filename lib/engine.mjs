// The only shared state is the module and its I/O buffers. Each invocation
// enters a fresh Blood parser, with no memoization or ambient TeX definitions.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const lossyDecoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });
const MAX_INPUT = 4 * 1024 * 1024;
const MATH_MAX_INPUT = 65536;
const MAX_OUTPUT = 32 * 1024 * 1024;
const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const MOZ_PARSERERROR_NS = 'http://www.mozilla.org/newlayout/xml/parsererror.dtd';
const ANNOTATION_OPEN = '<annotation encoding="application/x-tex">';
const ANNOTATION_CLOSE = '</annotation></semantics></math>';
const MACRO_EXPANSION_ERROR_PREFIX = 'Macro expansion failed';

const DEFAULT_DELIMITERS = Object.freeze([
  Object.freeze({ left: '$$', right: '$$', display: true }),
  Object.freeze({ left: '\\[', right: '\\]', display: true }),
  Object.freeze({ left: '$', right: '$', display: false }),
  Object.freeze({ left: '\\(', right: '\\)', display: false }),
]);

const DEFAULT_IGNORED_TAGS = Object.freeze([
  'script', 'noscript', 'style', 'textarea', 'pre', 'code', 'option', 'math', 'svg', 'title',
]);

function utf8ByteLength(str) {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function decodeErrorMessage(bytes) {
  try {
    return decoder.decode(bytes);
  } catch {
    return lossyDecoder.decode(bytes);
  }
}

/**
 * Error thrown when Blood fails to parse TeX input.
 *
 * - `offset` is a UTF-8 byte offset in the original source, clamped to
 *   `[0, byteLength]` and snapped backward to a UTF-8 scalar boundary.
 * - `position` is the corresponding UTF-16 code unit index in the source.
 * - `line` and `column` are 1-based (`column` counts Unicode code points).
 * - `approximate` is true when the raw Wasm offset came from macro-expanded
 *   text, fell outside the original source bounds, or landed mid-character.
 */
export class ParseError extends SyntaxError {
  constructor(message, source, offset = 0, { approximate = false } = {}) {
    const src = typeof source === 'string' ? source : String(source ?? '');
    const srcBytes = encoder.encode(src);
    const rawOffset = Number.isFinite(offset) ? Math.trunc(offset) : 0;
    let clamped = Math.max(0, Math.min(rawOffset, srcBytes.length));
    const outOfBounds = rawOffset !== clamped;
    let snapped = false;
    while (clamped > 0 && clamped < srcBytes.length && (srcBytes[clamped] & 0xc0) === 0x80) {
      clamped -= 1;
      snapped = true;
    }
    const prefix = lossyDecoder.decode(srcBytes.subarray(0, clamped));
    const lines = prefix.split(/\r\n?|\n/);
    const line = lines.length;
    const column = [...lines[line - 1]].length + 1;
    const approx = Boolean(approximate || outOfBounds || snapped);
    const baseMessage = String(message ?? 'Parse error');
    super(baseMessage + (approx ? ' (approx.)' : '') + ' at line ' + line + ', column ' + column);
    this.name = 'ParseError';
    this.offset = clamped;
    this.position = prefix.length;
    this.line = line;
    this.column = column;
    this.approximate = approx;
  }
}

function validateMacroChar(name, ch) {
  if (ch < 32 && ch !== 0x09 && ch !== 0x0a && ch !== 0x0d) {
    throw new TypeError(`Macro ${name} contains an invalid control character`);
  }
  if (ch === 0xfffe || ch === 0xffff) {
    throw new TypeError(`Macro ${name} contains an invalid XML character`);
  }
}

function validateMacroBody(name, body) {
  let depth = 0;
  let arity = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body.charCodeAt(i);
    validateMacroChar(name, ch);
    if (ch === 0x5c) { // '\'
      if (i + 1 === body.length) {
        throw new TypeError(`Macro ${name} ends with a trailing backslash`);
      }
      validateMacroChar(name, body.charCodeAt(i + 1));
      i++;
      continue;
    }
    if (ch === 0x25) { // '%'
      while (i + 1 < body.length && body.charCodeAt(i + 1) !== 0x0a && body.charCodeAt(i + 1) !== 0x0d) {
        i++;
        validateMacroChar(name, body.charCodeAt(i));
      }
      if (i + 1 === body.length) {
        throw new TypeError(`Macro ${name} ends with an unclosed comment`);
      }
      continue;
    }
    if (ch === 0x23) { // '#'
      if (i + 1 < body.length) {
        const next = body.charCodeAt(i + 1);
        if (next === 0x23) {
          i++;
          continue;
        }
        if (next >= 0x31 && next <= 0x39) {
          arity = Math.max(arity, next - 0x30);
          i++;
          continue;
        }
      }
      continue;
    }
    if (ch === 0x7b) { // '{'
      depth++;
    } else if (ch === 0x7d) { // '}'
      depth--;
      if (depth < 0) {
        throw new TypeError(`Macro ${name} has an unmatched closing brace`);
      }
    }
  }
  if (depth !== 0) {
    throw new TypeError(`Macro ${name} has an unclosed brace`);
  }
  return arity;
}

function macroPrefix(macros) {
  if (macros === null || typeof macros !== 'object' || Array.isArray(macros)) {
    throw new TypeError('macros must be a map of command names to TeX strings');
  }
  const proto = Object.getPrototypeOf(macros);
  if (proto !== null && proto !== Object.prototype) {
    throw new TypeError('macros must be a plain object mapping command names to TeX strings');
  }
  let prefix = '';
  for (const [name, body] of Object.entries(macros)) {
    if (!/^\\[a-zA-Z]+$/.test(name) || typeof body !== 'string') {
      throw new TypeError('Expected a macro such as {"\\\\R":"\\\\mathbb{R}"}');
    }
    const arity = validateMacroBody(name, body);
    prefix += '\\newcommand{' + name + '}[' + arity + ']{' + body + '}\n';
  }
  return prefix;
}

/**
 * Escape text safely for XML 1.0 element content, replacing illegal control
 * characters, U+FFFE/U+FFFF, and lone UTF-16 surrogates with U+FFFD.
 */
function sanitizeXmlText(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i++;
        continue;
      }
    }
    if (
      (code >= 0xd800 && code <= 0xdfff) ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      out += '\uFFFD';
    } else if (code === 0x26) out += '&amp;';
    else if (code === 0x3c) out += '&lt;';
    else if (code === 0x3e) out += '&gt;';
    else if (code === 0x22) out += '&quot;';
    else if (code === 0x27) out += '&#39;';
    else out += text[i];
  }
  return out;
}

function stripMacroAnnotation(mathml, prefix, source) {
  if (!mathml.endsWith(ANNOTATION_CLOSE)) return mathml;
  const idx = mathml.lastIndexOf(ANNOTATION_OPEN);
  if (idx === -1) return mathml;
  const bodyStart = idx + ANNOTATION_OPEN.length;
  const bodyEnd = mathml.length - ANNOTATION_CLOSE.length;
  const body = mathml.slice(bodyStart, bodyEnd);
  const escapedPrefix = sanitizeXmlText(prefix);
  if (body.startsWith(escapedPrefix)) {
    return mathml.slice(0, bodyStart) + body.slice(escapedPrefix.length) + ANNOTATION_CLOSE;
  }
  return mathml.slice(0, bodyStart) + sanitizeXmlText(source) + ANNOTATION_CLOSE;
}

function errorMath(source, display) {
  const escaped = sanitizeXmlText(source);
  return '<math xmlns="' + MATHML_NS + '"' + (display ? ' display="block"' : '') +
    '><merror><mtext>' + escaped + '</mtext></merror></math>';
}

function getDomParser(doc) {
  const Parser = doc.defaultView?.DOMParser ?? globalThis.DOMParser;
  if (typeof Parser !== 'function') {
    throw new TypeError('DOMParser is required for DOM rendering');
  }
  return Parser;
}

function parseMathNode(doc, mathml, Parser = getDomParser(doc)) {
  const xml = new Parser().parseFromString(mathml, 'application/xml');
  const root = xml.documentElement;
  if (
    !root ||
    root.localName !== 'math' ||
    root.namespaceURI !== MATHML_NS ||
    xml.getElementsByTagNameNS(XHTML_NS, 'parsererror').length > 0 ||
    xml.getElementsByTagNameNS(MOZ_PARSERERROR_NS, 'parsererror').length > 0 ||
    xml.getElementsByTagNameNS('', 'parsererror').length > 0
  ) {
    throw new Error('Invalid MathML from Blood');
  }
  return doc.importNode(root, true);
}

function isEscaped(text, index) {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text.charCodeAt(i) === 0x5c; i--) {
    backslashes++;
  }
  return (backslashes & 1) === 1;
}

function findEndOfMath(delimiter, text, startIndex) {
  const len = delimiter.length;
  const startsWithBackslash = delimiter.charCodeAt(0) === 0x5c;
  for (let i = startIndex; i <= text.length - len; i++) {
    if (startsWithBackslash && text.startsWith(delimiter, i) && !isEscaped(text, i)) {
      return i;
    }
    if (text.charCodeAt(i) === 0x5c) {
      i++;
      continue;
    }
    if (text.startsWith(delimiter, i)) {
      return i;
    }
  }
  return -1;
}

function splitAtDelimiters(text, delimiters) {
  const segments = [];
  let cursor = 0;
  let i = 0;
  while (i < text.length) {
    let matched = null;
    for (let d = 0; d < delimiters.length; d++) {
      const delim = delimiters[d];
      if (text.startsWith(delim.left, i) && !isEscaped(text, i)) {
        matched = delim;
        break;
      }
    }
    if (!matched) {
      i++;
      continue;
    }
    const contentStart = i + matched.left.length;
    const end = findEndOfMath(matched.right, text, contentStart);
    if (end === -1) {
      // No closing delimiter: leave opener as plain text and continue.
      i = contentStart;
      continue;
    }
    const rawMath = text.slice(contentStart, end);
    if (rawMath.trim().length === 0) {
      i = end + matched.right.length;
      continue;
    }
    if (i > cursor) {
      segments.push({ type: 'text', data: text.slice(cursor, i) });
    }
    segments.push({ type: 'math', data: rawMath, display: matched.display });
    i = end + matched.right.length;
    cursor = i;
  }
  if (cursor === 0) return null;
  if (cursor < text.length) {
    segments.push({ type: 'text', data: text.slice(cursor) });
  }
  return segments;
}

function normalizeDelimiters(delimiters) {
  const list = delimiters ?? DEFAULT_DELIMITERS;
  if (!Array.isArray(list)) {
    throw new TypeError('delimiters must be an array of { left, right, display } objects');
  }
  const normalized = list.map((d) => {
    if (!d || typeof d.left !== 'string' || d.left.length === 0 || typeof d.right !== 'string' || d.right.length === 0) {
      throw new TypeError('Each delimiter must have non-empty string left and right properties');
    }
    return { left: d.left, right: d.right, display: Boolean(d.display) };
  });
  normalized.sort((a, b) => b.left.length - a.left.length);
  return normalized;
}

function hasIgnoredClass(element, ignoredClasses) {
  if (ignoredClasses.size === 0 || !element.classList) return false;
  for (const cls of ignoredClasses) {
    if (element.classList.contains(cls)) return true;
  }
  return false;
}

// Pool just one pair of buffers per JS realm. Recreate all views after any
// Wasm call that might grow memory, since growth detaches the old buffer.
export function createEngine(module) {
  if (!(module instanceof WebAssembly.Module)) module = new WebAssembly.Module(module);
  let wasm, base, inputSize, outputSize, memory;
  function init() {
    wasm = new WebAssembly.Instance(module).exports;
    wasm.__wasm_call_ctors?.();
    base = inputSize = outputSize = 0;
    memory = null;
  }
  init();

  function reserve(input, output) {
    if (input <= inputSize && output <= outputSize) return;
    if (base) wasm.blood_free(base, inputSize + outputSize);
    inputSize = Math.max(4096, inputSize, (input + 15) & ~15);
    outputSize = Math.max(16384, outputSize, (output + 15) & ~15);
    base = wasm.blood_alloc(inputSize + outputSize, 16) >>> 0;
    if (!base) {
      init();
      throw new RangeError('Unable to allocate Blood input/output memory');
    }
    memory = null;
  }

  function bytes() {
    if (memory?.buffer !== wasm.memory.buffer) memory = new Uint8Array(wasm.memory.buffer);
    return memory;
  }

  function run(source, mode, errorSource = source, prefix = '') {
    if (typeof source !== 'string') throw new TypeError('TeX source must be a string');
    if (source.length > MAX_INPUT) throw new RangeError('Input exceeds 4 MiB');
    const byteLen = utf8ByteLength(source);
    if (byteLen > MAX_INPUT) throw new RangeError('Input exceeds 4 MiB');
    if (mode !== 2 && byteLen > MATH_MAX_INPUT) {
      throw new ParseError('Equation exceeds 64 KiB', errorSource, 0, {
        approximate: prefix.length > 0 || errorSource.includes('newcommand'),
      });
    }
    try {
      const initialOut = Math.min(byteLen * 4 + 4096, MAX_OUTPUT);
      reserve(byteLen, initialOut);
      for (;;) {
        const { read, written } = encoder.encodeInto(source, bytes().subarray(base, base + inputSize));
        if (read !== source.length) throw new RangeError('Input exceeds 4 MiB');
        const dest = base + inputSize;
        const n = wasm.blatex_render(base, written, mode, dest, outputSize);
        if (n < 0) {
          const data = bytes().subarray(dest, dest + outputSize);
          const end = data.indexOf(0);
          const msgBytes = end === -1 ? data : data.subarray(0, end);
          const message = decodeErrorMessage(msgBytes);
          let rawOffset = Math.min(-n - 1, written);
          let approximate = errorSource.includes('newcommand');
          if (prefix.length > 0) {
            if (message.startsWith(MACRO_EXPANSION_ERROR_PREFIX)) {
              const prefixBytes = encoder.encode(prefix).length;
              if (rawOffset < prefixBytes) {
                rawOffset = 0;
                approximate = true;
              } else {
                rawOffset -= prefixBytes;
              }
            } else {
              approximate = true;
            }
          }
          throw new ParseError(message, errorSource, rawOffset, { approximate });
        }
        if (n === 0 || n > MAX_OUTPUT) throw new WebAssembly.RuntimeError('Invalid Blood result length');
        if (n <= outputSize) return decoder.decode(bytes().subarray(dest, dest + n));
        reserve(inputSize, n);
      }
    } catch (e) {
      // Blood's runtime latches escaping traps. A normal parse error does not
      // poison the instance and never needs a reset.
      if (e instanceof WebAssembly.RuntimeError) init();
      throw e;
    }
  }

  function renderToString(source, options) {
    if (typeof source !== 'string') throw new TypeError('TeX source must be a string');
    const opts = options ?? {};
    if (typeof opts !== 'object') throw new TypeError('options must be an object');
    const { displayMode = false, throwOnError = true, macros } = opts;
    const prefix = macros != null ? macroPrefix(macros) : '';
    try {
      const output = run(prefix ? prefix + source : source, displayMode ? 1 : 0, source, prefix);
      return prefix ? stripMacroAnnotation(output, prefix, source) : output;
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      if (!throwOnError) return errorMath(source, displayMode);
      throw error;
    }
  }

  function renderDocument(source) { return run(source, 2); }

  function render(source, element, options) {
    if (!element || element.nodeType !== 1 || !element.ownerDocument || typeof element.replaceChildren !== 'function') {
      throw new TypeError('A DOM element is required');
    }
    const doc = element.ownerDocument;
    const node = parseMathNode(doc, renderToString(source, options));
    element.replaceChildren(node);
  }

  function renderMathInElement(root, options) {
    if (!root || (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11)) {
      throw new TypeError('A DOM Element, Document, or DocumentFragment is required');
    }
    const opts = options ?? {};
    if (typeof opts !== 'object') throw new TypeError('options must be an object');
    const {
      delimiters,
      ignoredTags = DEFAULT_IGNORED_TAGS,
      ignoredClasses,
      throwOnError = false,
      errorCallback,
      macros,
    } = opts;

    const normalizedDelimiters = normalizeDelimiters(delimiters);
    if (normalizedDelimiters.length === 0) return;
    if (errorCallback !== undefined && typeof errorCallback !== 'function') {
      throw new TypeError('errorCallback must be a function');
    }

    const resolvedIgnoredTags = ignoredTags ?? DEFAULT_IGNORED_TAGS;
    if (
      typeof resolvedIgnoredTags === 'string' ||
      typeof resolvedIgnoredTags[Symbol.iterator] !== 'function'
    ) {
      throw new TypeError('ignoredTags must be an iterable of tag name strings');
    }
    const ignoredTagSet = new Set();
    for (const tag of resolvedIgnoredTags) {
      if (typeof tag === 'string') ignoredTagSet.add(tag.toLowerCase());
    }
    const ignoredClassSet = new Set();
    if (ignoredClasses != null) {
      if (
        typeof ignoredClasses === 'string' ||
        typeof ignoredClasses[Symbol.iterator] !== 'function'
      ) {
        throw new TypeError('ignoredClasses must be an iterable of class name strings');
      }
      for (const cls of ignoredClasses) {
        if (typeof cls === 'string' && cls.length > 0) ignoredClassSet.add(cls);
      }
    }

    const doc = root.nodeType === 9 ? root : root.ownerDocument;
    if (!doc) throw new TypeError('A DOM node attached to a Document is required');
    const Parser = getDomParser(doc);

    // Pre-validate macros once up front if supplied.
    const prefix = macros != null ? macroPrefix(macros) : '';

    const textNodes = [];
    function collect(node) {
      if (node.nodeType === 3) {
        textNodes.push(node);
        return;
      }
      if (node.nodeType === 1) {
        const tag = (node.localName || node.tagName || '').toLowerCase();
        if (ignoredTagSet.has(tag) || hasIgnoredClass(node, ignoredClassSet)) return;
      } else if (node.nodeType !== 9 && node.nodeType !== 11) {
        return;
      }
      const children = node.childNodes;
      for (let i = 0; i < children.length; i++) {
        collect(children[i]);
      }
    }
    collect(root);

    for (let i = 0; i < textNodes.length; i++) {
      const node = textNodes[i];
      const text = node.nodeValue;
      if (!text) continue;
      const segments = splitAtDelimiters(text, normalizedDelimiters);
      if (!segments) continue;

      const frag = doc.createDocumentFragment();
      for (let s = 0; s < segments.length; s++) {
        const seg = segments[s];
        if (seg.type === 'text') {
          frag.appendChild(doc.createTextNode(seg.data));
          continue;
        }
        try {
          const output = run(prefix ? prefix + seg.data : seg.data, seg.display ? 1 : 0, seg.data, prefix);
          const mathml = prefix ? stripMacroAnnotation(output, prefix, seg.data) : output;
          frag.appendChild(parseMathNode(doc, mathml, Parser));
        } catch (err) {
          if (!(err instanceof ParseError)) throw err;
          if (errorCallback) errorCallback(err, seg.data, seg.display);
          if (throwOnError) throw err;
          frag.appendChild(parseMathNode(doc, errorMath(seg.data, seg.display), Parser));
        }
      }
      node.parentNode?.replaceChild(frag, node);
    }
  }

  return Object.freeze({ renderToString, renderDocument, render, renderMathInElement });
}
