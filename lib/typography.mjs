import fs from 'node:fs';

const FONT_URL = new URL('../assets/stix-two-math.woff2', import.meta.url);
const LICENSE_URL = new URL('../assets/OFL.txt', import.meta.url);

export const MATH_FONT_FAMILY = 'STIX Two Math';

const EMBEDDED_MARKER = 'data-blatex-font="stix-two-math"';
const RAW_TEXT_TAGS = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'noframes',
  'noembed',
  'plaintext',
]);
const NON_STYLE_RAW_TAGS = new Set([
  'script',
  'textarea',
  'title',
  'xmp',
  'noframes',
  'noembed',
  'plaintext',
]);
const FOREIGN_ROOT_TAGS = new Set(['svg', 'math']);

function isAsciiWs(ch) {
  return ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d || ch === 0x0c;
}

function isHexDigit(ch) {
  return (
    (ch >= 0x30 && ch <= 0x39) ||
    (ch >= 0x41 && ch <= 0x46) ||
    (ch >= 0x61 && ch <= 0x66)
  );
}

function isCssIdentChar(ch) {
  return (
    (ch >= 0x41 && ch <= 0x5a) ||
    (ch >= 0x61 && ch <= 0x7a) ||
    (ch >= 0x30 && ch <= 0x39) ||
    ch === 0x2d ||
    ch === 0x5f ||
    ch >= 0x80
  );
}

/**
 * Skip an HTML5 comment starting at `<!--`, handling abrupt endings (`<!-->`,
 * `<!--->`) and end-bang (`--!>`) as well as standard `-->`.
 */
function skipHtmlComment(html, start) {
  const len = html.length;
  const bodyStart = start + 4;
  if (bodyStart < len && html.charCodeAt(bodyStart) === 0x3e) {
    return bodyStart + 1; // <!-->
  }
  if (
    bodyStart + 1 < len &&
    html.charCodeAt(bodyStart) === 0x2d &&
    html.charCodeAt(bodyStart + 1) === 0x3e
  ) {
    return bodyStart + 2; // <!--->
  }
  let pos = bodyStart;
  while (pos < len) {
    const dash = html.indexOf('--', pos);
    if (dash === -1) return len;
    const after = dash + 2;
    if (after < len && html.charCodeAt(after) === 0x3e) {
      return after + 1; // -->
    }
    if (
      after + 1 < len &&
      html.charCodeAt(after) === 0x21 &&
      html.charCodeAt(after + 1) === 0x3e
    ) {
      return after + 2; // --!>
    }
    pos = dash + 1;
  }
  return len;
}

/**
 * Scan from right after a tag name to its closing `>`.
 * Only enters quoted attribute mode immediately after `=` (and optional
 * whitespace), matching HTML5 so quotes inside unquoted attributes (e.g.
 * `<div title=a"b>`) do not swallow subsequent tags.
 */
function scanHtmlTagEnd(html, start) {
  const len = html.length;
  let j = start;
  let quote = 0;
  let expectAttrValue = false;
  let lastNonWsBeforeGt = 0;

  while (j < len) {
    const ch = html.charCodeAt(j);
    if (quote !== 0) {
      if (ch === quote) {
        quote = 0;
        lastNonWsBeforeGt = ch;
      }
    } else if (ch === 0x3e) {
      return { end: j + 1, selfClosing: lastNonWsBeforeGt === 0x2f };
    } else if (ch === 0x3d) {
      expectAttrValue = true;
      lastNonWsBeforeGt = ch;
    } else if (isAsciiWs(ch)) {
      // Keep expectAttrValue unchanged across whitespace after '='.
    } else if (expectAttrValue && (ch === 0x22 || ch === 0x27)) {
      quote = ch;
      expectAttrValue = false;
      lastNonWsBeforeGt = ch;
    } else {
      expectAttrValue = false;
      lastNonWsBeforeGt = ch;
    }
    j++;
  }
  return null;
}

function findClosingRawTag(html, start, tagName) {
  const len = html.length;
  let search = start;
  while (search < len) {
    const nextClose = html.indexOf('</', search);
    if (nextClose === -1) return null;
    const candStart = nextClose + 2;
    const candEnd = candStart + tagName.length;
    if (candEnd <= len && html.slice(candStart, candEnd).toLowerCase() === tagName) {
      if (candEnd < len) {
        const after = html.charCodeAt(candEnd);
        if (after === 0x3e) {
          return { start: nextClose, end: candEnd + 1 };
        }
        if (after === 0x2f || isAsciiWs(after)) {
          const closed = scanHtmlTagEnd(html, candEnd);
          if (closed) {
            return { start: nextClose, end: closed.end };
          }
          return null;
        }
      }
    }
    search = nextClose + 2;
  }
  return null;
}

/**
 * Single-pass linear-time extractor for real `<style>...</style>` elements.
 * Skips HTML comments, declarations, processing instructions, quoted attribute
 * values, and non-style raw-text elements.
 */
export function extractStyleBlocks(html) {
  const blocks = [];
  const len = html.length;
  let i = 0;
  let foreignDepth = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    i = lt;

    if (html.startsWith('<!--', i)) {
      i = skipHtmlComment(html, i);
      continue;
    }
    if (html.startsWith('<?', i)) {
      const end = html.indexOf('?>', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (html.startsWith('<!', i)) {
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    let j = i + 1;
    const isClose = j < len && html.charCodeAt(j) === 0x2f;
    if (isClose) j++;

    const nameStart = j;
    while (j < len) {
      const ch = html.charCodeAt(j);
      if (
        (ch >= 0x41 && ch <= 0x5a) ||
        (ch >= 0x61 && ch <= 0x7a) ||
        (ch >= 0x30 && ch <= 0x39) ||
        ch === 0x2d
      ) {
        j++;
      } else {
        break;
      }
    }
    if (j === nameStart) {
      i = lt + 1;
      continue;
    }
    const tagName = html.slice(nameStart, j).toLowerCase();

    if (j < len) {
      const after = html.charCodeAt(j);
      if (after !== 0x3e && after !== 0x2f && !isAsciiWs(after)) {
        i = lt + 1;
        continue;
      }
    }

    const tagInfo = scanHtmlTagEnd(html, j);
    if (!tagInfo) break;
    const tagEnd = tagInfo.end;

    if (!isClose) {
      if (FOREIGN_ROOT_TAGS.has(tagName) && !tagInfo.selfClosing) {
        foreignDepth += 1;
      } else if (tagName === 'style') {
        if (foreignDepth > 0 && tagInfo.selfClosing) {
          i = tagEnd;
          continue;
        }
        const closeTag = findClosingRawTag(html, tagEnd, 'style');
        if (!closeTag) break;
        blocks.push({
          openTag: html.slice(lt, tagEnd),
          css: html.slice(tagEnd, closeTag.start),
        });
        i = closeTag.end;
        continue;
      } else if (NON_STYLE_RAW_TAGS.has(tagName)) {
        if (foreignDepth > 0 && tagInfo.selfClosing) {
          i = tagEnd;
          continue;
        }
        if (tagName === 'plaintext') {
          i = len;
          break;
        }
        const closeTag = findClosingRawTag(html, tagEnd, tagName);
        i = closeTag ? closeTag.end : len;
        continue;
      }
    } else if (FOREIGN_ROOT_TAGS.has(tagName) && foreignDepth > 0) {
      foreignDepth -= 1;
    }

    i = tagEnd;
  }

  return blocks;
}

function hasStyleFontMarker(openTag) {
  let i = 1;
  const end = openTag.endsWith('/>') ? openTag.length - 2 : openTag.length - 1;
  while (i < end && !/\s/.test(openTag[i])) i++;
  while (i < end) {
    while (i < end && /\s/.test(openTag[i])) i++;
    if (i >= end) break;
    const nameStart = i;
    while (i < end && !/\s/.test(openTag[i]) && openTag[i] !== '=') i++;
    const name = openTag.slice(nameStart, i).toLowerCase();
    while (i < end && /\s/.test(openTag[i])) i++;
    let value = '';
    if (i < end && openTag[i] === '=') {
      i++;
      while (i < end && /\s/.test(openTag[i])) i++;
      if (i < end && (openTag[i] === '"' || openTag[i] === "'")) {
        const q = openTag[i++];
        const vStart = i;
        while (i < end && openTag[i] !== q) i++;
        value = openTag.slice(vStart, i);
        if (i < end) i++;
      } else {
        const vStart = i;
        while (i < end && !/\s/.test(openTag[i])) i++;
        value = openTag.slice(vStart, i);
      }
    }
    if (name === 'data-blatex-font' && value.toLowerCase() === 'stix-two-math') {
      return true;
    }
  }
  return false;
}

/**
 * Decode CSS escape sequences (`\HHHHHH ` and `\c`) per CSS Syntax Level 3.
 */
export function decodeCssEscapes(text, { inString = false } = {}) {
  if (!text.includes('\\')) return text;
  let out = '';
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const ch = text.charCodeAt(i);
    if (ch !== 0x5c) {
      out += text[i];
      continue;
    }
    if (i + 1 >= len) {
      out += '\uFFFD';
      break;
    }
    const next = text.charCodeAt(i + 1);
    if (inString && (next === 0x0a || next === 0x0d || next === 0x0c)) {
      i++;
      if (next === 0x0d && i + 1 < len && text.charCodeAt(i + 1) === 0x0a) i++;
      continue;
    }
    if (isHexDigit(next)) {
      let end = i + 1;
      while (end < len && end - (i + 1) < 6 && isHexDigit(text.charCodeAt(end))) {
        end++;
      }
      const cp = parseInt(text.slice(i + 1, end), 16);
      if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        out += '\uFFFD';
      } else {
        out += String.fromCodePoint(cp);
      }
      i = end - 1;
      if (end < len && isAsciiWs(text.charCodeAt(end))) {
        if (
          text.charCodeAt(end) === 0x0d &&
          end + 1 < len &&
          text.charCodeAt(end + 1) === 0x0a
        ) {
          i = end + 1;
        } else {
          i = end;
        }
      }
    } else {
      out += text[i + 1];
      i++;
    }
  }
  return out;
}

/**
 * Scan past a CSS unquoted `url(...)` token starting at `u` if present.
 * Returns the index immediately after the closing `)`, or -1 if this is not
 * an unquoted `url(...)` token.
 */
function scanUnquotedCssUrl(css, start) {
  const len = css.length;
  if (start + 4 > len) return -1;
  if (css.slice(start, start + 4).toLowerCase() !== 'url(') return -1;
  if (start > 0 && isCssIdentChar(css.charCodeAt(start - 1))) return -1;
  let j = start + 4;
  while (j < len && isAsciiWs(css.charCodeAt(j))) j++;
  if (j < len && (css.charCodeAt(j) === 0x22 || css.charCodeAt(j) === 0x27)) {
    return -1; // Quoted url("...") is handled as normal function + string.
  }
  while (j < len) {
    const c = css.charCodeAt(j);
    if (c === 0x5c) {
      j += 2;
      continue;
    }
    if (c === 0x29) return j + 1;
    j++;
  }
  return len;
}

/**
 * Strip CSS comments (`/* ... *\/`) while respecting string literals and
 * unquoted `url(...)` tokens. When `blankStrings` is true, string contents
 * and unquoted URL contents are also blanked so callers searching for CSS
 * tokens (`@page`, `counter(page)`) ignore strings and URLs.
 */
export function stripCssComments(css, { blankStrings = false } = {}) {
  const len = css.length;
  let out = '';
  let i = 0;
  while (i < len) {
    const ch = css.charCodeAt(i);
    if (ch === 0x2f && css.charCodeAt(i + 1) === 0x2a) {
      const end = css.indexOf('*/', i + 2);
      out += ' ';
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (ch === 0x22 || ch === 0x27) {
      const q = ch;
      const start = i;
      i++;
      while (i < len) {
        const c = css.charCodeAt(i);
        if (c === 0x5c) {
          i += 2;
        } else if (c === q) {
          i++;
          break;
        } else {
          i++;
        }
      }
      out += blankStrings ? (q === 0x22 ? '""' : "''") : css.slice(start, i);
      continue;
    }
    if (ch === 0x75 || ch === 0x55) {
      const urlEnd = scanUnquotedCssUrl(css, i);
      if (urlEnd !== -1) {
        out += blankStrings ? 'url()' : css.slice(i, urlEnd);
        i = urlEnd;
        continue;
      }
    }
    out += css[i];
    i++;
  }
  return out;
}

function readCssIdent(css, start) {
  const len = css.length;
  let j = start;
  while (j < len) {
    const ch = css.charCodeAt(j);
    if (ch === 0x5c) {
      j++;
      if (j >= len) break;
      if (isHexDigit(css.charCodeAt(j))) {
        let count = 0;
        while (j < len && count < 6 && isHexDigit(css.charCodeAt(j))) {
          j++;
          count++;
        }
        if (j < len && isAsciiWs(css.charCodeAt(j))) {
          if (css.charCodeAt(j) === 0x0d && j + 1 < len && css.charCodeAt(j + 1) === 0x0a) {
            j += 2;
          } else {
            j++;
          }
        }
      } else {
        j++;
      }
    } else if (isCssIdentChar(ch)) {
      j++;
    } else {
      break;
    }
  }
  return { raw: css.slice(start, j), end: j };
}

function findCssBlockEnd(css, openBraceIdx) {
  const len = css.length;
  let quote = 0;
  let depth = 1;
  for (let i = openBraceIdx + 1; i < len; i++) {
    const ch = css.charCodeAt(i);
    if (quote !== 0) {
      if (ch === 0x5c) {
        i++;
      } else if (ch === quote) {
        quote = 0;
      }
      continue;
    }
    if (ch === 0x2f && css.charCodeAt(i + 1) === 0x2a) {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    if (ch === 0x22 || ch === 0x27) {
      quote = ch;
      continue;
    }
    if (ch === 0x75 || ch === 0x55) {
      const urlEnd = scanUnquotedCssUrl(css, i);
      if (urlEnd !== -1) {
        i = urlEnd - 1;
        continue;
      }
    }
    if (ch === 0x7b) {
      depth++;
    } else if (ch === 0x7d) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitCssDeclarations(body) {
  const decls = [];
  const len = body.length;
  let start = 0;
  let quote = 0;
  let parenDepth = 0;
  for (let i = 0; i < len; i++) {
    const ch = body.charCodeAt(i);
    if (quote !== 0) {
      if (ch === 0x5c) i++;
      else if (ch === quote) quote = 0;
      continue;
    }
    if (ch === 0x22 || ch === 0x27) {
      quote = ch;
    } else if (ch === 0x75 || ch === 0x55) {
      const urlEnd = scanUnquotedCssUrl(body, i);
      if (urlEnd !== -1) {
        i = urlEnd - 1;
      }
    } else if (ch === 0x28) {
      parenDepth++;
    } else if (ch === 0x29 && parenDepth > 0) {
      parenDepth--;
    } else if (ch === 0x3b && parenDepth === 0) {
      decls.push(body.slice(start, i));
      start = i + 1;
    }
  }
  if (start < len) decls.push(body.slice(start));
  return decls;
}

function fontFaceBodyHasStixMath(body) {
  const clean = stripCssComments(body);
  for (const decl of splitCssDeclarations(clean)) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decodeCssEscapes(decl.slice(0, colon).trim()).toLowerCase();
    if (prop !== 'font-family') continue;
    let val = decl.slice(colon + 1).trim();
    val = val.replace(/\s*!\s*important\s*$/i, '').trim();
    if (!val) continue;
    let decoded;
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      decoded = decodeCssEscapes(val.slice(1, -1), { inString: true });
    } else {
      decoded = decodeCssEscapes(val).replace(/\s+/g, ' ');
    }
    if (decoded.trim().toLowerCase() === 'stix two math') {
      return true;
    }
  }
  return false;
}

function cssHasStixMathFontFace(css) {
  const len = css.length;
  let i = 0;
  while (i < len) {
    const ch = css.charCodeAt(i);
    if (ch === 0x2f && css.charCodeAt(i + 1) === 0x2a) {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (ch === 0x22 || ch === 0x27) {
      const q = ch;
      i++;
      while (i < len) {
        const c = css.charCodeAt(i);
        if (c === 0x5c) i += 2;
        else if (c === q) {
          i++;
          break;
        } else i++;
      }
      continue;
    }
    if (ch === 0x75 || ch === 0x55) {
      const urlEnd = scanUnquotedCssUrl(css, i);
      if (urlEnd !== -1) {
        i = urlEnd;
        continue;
      }
    }
    if (ch === 0x40) {
      // '@'
      const ident = readCssIdent(css, i + 1);
      if (decodeCssEscapes(ident.raw).toLowerCase() === 'font-face') {
        let j = ident.end;
        while (j < len) {
          const c = css.charCodeAt(j);
          if (isAsciiWs(c)) {
            j++;
          } else if (c === 0x2f && css.charCodeAt(j + 1) === 0x2a) {
            const end = css.indexOf('*/', j + 2);
            if (end === -1) return false;
            j = end + 2;
          } else {
            break;
          }
        }
        if (j < len && css.charCodeAt(j) === 0x7b) {
          const closeIdx = findCssBlockEnd(css, j);
          if (closeIdx === -1) return false;
          if (fontFaceBodyHasStixMath(css.slice(j + 1, closeIdx))) return true;
          i = closeIdx + 1;
          continue;
        }
      }
    }
    i++;
  }
  return false;
}

/**
 * Single-pass HTML-aware tag locator for `<html...>`, `<head...>`, `</head>`,
 * and `<body...>`. Skips HTML comments, declarations, processing instructions,
 * quoted attribute values, foreign-content self-closing tags, and raw-text
 * elements (`<script>`, `<style>`, `<textarea>`, `<title>`, `<xmp>`,
 * `<noframes>`, `<noembed>`, `<plaintext>`).
 */
export function findHtmlTagBounds(html) {
  const len = html.length;
  let headOpen = null;
  let headClose = null;
  let htmlOpen = null;
  let bodyOpen = null;
  let foreignDepth = 0;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    i = lt;

    if (html.startsWith('<!--', i)) {
      i = skipHtmlComment(html, i);
      continue;
    }
    if (html.startsWith('<?', i)) {
      const end = html.indexOf('?>', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (html.startsWith('<!', i)) {
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    let j = i + 1;
    const isClose = j < len && html.charCodeAt(j) === 0x2f; // '/'
    if (isClose) j++;

    const nameStart = j;
    while (j < len) {
      const ch = html.charCodeAt(j);
      if (
        (ch >= 0x41 && ch <= 0x5a) ||
        (ch >= 0x61 && ch <= 0x7a) ||
        (ch >= 0x30 && ch <= 0x39) ||
        ch === 0x2d
      ) {
        j++;
      } else {
        break;
      }
    }
    if (j === nameStart) {
      i = lt + 1;
      continue;
    }
    const tagName = html.slice(nameStart, j).toLowerCase();

    if (j < len) {
      const after = html.charCodeAt(j);
      if (after !== 0x3e && after !== 0x2f && !isAsciiWs(after)) {
        i = lt + 1;
        continue;
      }
    }

    const tagInfo = scanHtmlTagEnd(html, j);
    if (!tagInfo) break;
    const tagEnd = tagInfo.end;

    if (!isClose) {
      if (FOREIGN_ROOT_TAGS.has(tagName) && !tagInfo.selfClosing) {
        foreignDepth += 1;
      } else if (tagName === 'html' && htmlOpen === null) {
        htmlOpen = { start: lt, end: tagEnd };
      } else if (tagName === 'head' && headOpen === null) {
        headOpen = { start: lt, end: tagEnd };
      } else if (tagName === 'body' && bodyOpen === null) {
        bodyOpen = { start: lt, end: tagEnd };
      } else if (RAW_TEXT_TAGS.has(tagName)) {
        if (foreignDepth > 0 && tagInfo.selfClosing) {
          i = tagEnd;
          continue;
        }
        if (tagName === 'plaintext') {
          i = len;
          break;
        }
        const closeTag = findClosingRawTag(html, tagEnd, tagName);
        i = closeTag ? closeTag.end : len;
        continue;
      }
    } else if (FOREIGN_ROOT_TAGS.has(tagName) && foreignDepth > 0) {
      foreignDepth -= 1;
    } else if (
      tagName === 'head' &&
      headClose === null &&
      (headOpen !== null || (htmlOpen !== null && bodyOpen === null))
    ) {
      headClose = { start: lt, end: tagEnd };
      if (headOpen !== null && htmlOpen !== null && bodyOpen !== null) break;
    }

    i = tagEnd;
  }

  return { headOpen, headClose, htmlOpen, bodyOpen };
}

let cachedDataUri = null;
let cachedStyleTag = null;

function sanitizeCssComment(text) {
  return String(text).replace(/\*\//g, '* /').trim();
}

function loadFontDataUri() {
  if (cachedDataUri === null) {
    const fontBytes = fs.readFileSync(FONT_URL);
    cachedDataUri = `data:font/woff2;base64,${fontBytes.toString('base64')}`;
  }
  return cachedDataUri;
}

function loadFontStyleTag() {
  if (cachedStyleTag === null) {
    const license = sanitizeCssComment(fs.readFileSync(LICENSE_URL, 'utf8'));
    const dataUri = loadFontDataUri();
    const css = [
      '/*!',
      ' * STIX Two Math (unmodified files/stix-two-math-math-400-normal.woff2 from @fontsource/stix-two-math@6.0.0)',
      ' * Source: https://github.com/stipub/stixfonts',
      ' *',
      ...license.split(/\r?\n/).map((line) => (line ? ` * ${line}` : ' *')),
      ' */',
      '@font-face {',
      `  font-family: "${MATH_FONT_FAMILY}";`,
      '  font-style: normal;',
      '  font-weight: 400;',
      '  font-display: swap;',
      `  src: url("${dataUri}") format("woff2");`,
      '}',
    ].join('\n');
    cachedStyleTag = `<style ${EMBEDDED_MARKER}>\n${css}\n</style>`;
  }
  return cachedStyleTag;
}

/**
 * Return true when an HTML string already contains an embedded STIX Two Math
 * @font-face declaration (or blatex's data-blatex-font marker).
 */
export function hasEmbeddedMathFont(html) {
  if (typeof html !== 'string' || html.length === 0) return false;
  for (const { openTag, css } of extractStyleBlocks(html)) {
    if (hasStyleFontMarker(openTag) || cssHasStixMathFontFace(css)) {
      return true;
    }
  }
  return false;
}

/**
 * Inject a cached base64 data URI @font-face for STIX Two Math (along with the
 * full SIL OFL 1.1 copyright and license notice) into an HTML document so math
 * typography and delimiter/integral stretching work offline and identically
 * across platforms. Skips injection when already present to avoid duplicates.
 */
export function embedMathFont(html) {
  if (typeof html !== 'string' || html.length === 0) {
    throw new TypeError('HTML input must be a non-empty string');
  }
  if (hasEmbeddedMathFont(html)) return html;

  const styleTag = loadFontStyleTag();
  const bounds = findHtmlTagBounds(html);

  if (
    bounds.headClose &&
    ((bounds.headOpen && bounds.headClose.start >= bounds.headOpen.end) ||
      (!bounds.headOpen && bounds.htmlOpen && bounds.headClose.start >= bounds.htmlOpen.end))
  ) {
    return html.slice(0, bounds.headClose.start) + styleTag + html.slice(bounds.headClose.start);
  }

  if (bounds.headOpen) {
    const insertAt =
      bounds.bodyOpen && bounds.bodyOpen.start >= bounds.headOpen.end
        ? bounds.bodyOpen.start
        : bounds.headOpen.end;
    return html.slice(0, insertAt) + styleTag + html.slice(insertAt);
  }

  if (bounds.htmlOpen) {
    const insertAt = bounds.htmlOpen.end;
    return html.slice(0, insertAt) + `<head>${styleTag}</head>` + html.slice(insertAt);
  }

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${styleTag}</head><body>${html}</body></html>`;
}
