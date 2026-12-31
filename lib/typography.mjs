import fs from 'node:fs';

const FONT_URL = new URL('../assets/stix-two-math.woff2', import.meta.url);
const LICENSE_URL = new URL('../assets/OFL.txt', import.meta.url);

export const MATH_FONT_FAMILY = 'STIX Two Math';

const EMBEDDED_MARKER = 'data-blatex-font="stix-two-math"';
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp']);
const NON_STYLE_RAW_TAGS = new Set(['script', 'textarea', 'title', 'xmp']);
const FONT_FAMILY_STIX_RE =
  /\bfont-family\s*:\s*(?:'STIX Two Math'|"STIX Two Math"|STIX Two Math)\s*(?:;|$)/i;

function findClosingRawTag(html, start, tagName) {
  const len = html.length;
  let search = start;
  while (search < len) {
    const nextClose = html.indexOf('</', search);
    if (nextClose === -1) return null;
    const candStart = nextClose + 2;
    const candEnd = candStart + tagName.length;
    if (candEnd <= len && html.slice(candStart, candEnd).toLowerCase() === tagName) {
      let k = candEnd;
      while (k < len) {
        const c = html.charCodeAt(k);
        if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c) k++;
        else break;
      }
      if (k < len && html.charCodeAt(k) === 0x3e) {
        return { start: nextClose, end: k + 1 };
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

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    i = lt;

    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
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
      if (
        after !== 0x3e &&
        after !== 0x2f &&
        after !== 0x20 &&
        after !== 0x09 &&
        after !== 0x0a &&
        after !== 0x0d &&
        after !== 0x0c
      ) {
        i = lt + 1;
        continue;
      }
    }

    let quote = 0;
    while (j < len) {
      const ch = html.charCodeAt(j);
      if (quote !== 0) {
        if (ch === quote) quote = 0;
      } else if (ch === 0x22 || ch === 0x27) {
        quote = ch;
      } else if (ch === 0x3e) {
        break;
      }
      j++;
    }
    if (j >= len) break;
    const tagEnd = j + 1;

    if (!isClose) {
      if (tagName === 'style') {
        const closeTag = findClosingRawTag(html, tagEnd, 'style');
        if (!closeTag) break;
        blocks.push({
          openTag: html.slice(lt, tagEnd),
          css: html.slice(tagEnd, closeTag.start),
        });
        i = closeTag.end;
        continue;
      }
      if (NON_STYLE_RAW_TAGS.has(tagName)) {
        const closeTag = findClosingRawTag(html, tagEnd, tagName);
        i = closeTag ? closeTag.end : len;
        continue;
      }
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

function stripCssComments(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const start = css.indexOf('/*', i);
    if (start === -1) {
      out += css.slice(i);
      break;
    }
    out += css.slice(i, start);
    const end = css.indexOf('*/', start + 2);
    if (end === -1) break;
    out += ' ';
    i = end + 2;
  }
  return out;
}

function findCssBlockEnd(css, openBraceIdx) {
  let quote = 0;
  for (let i = openBraceIdx + 1; i < css.length; i++) {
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
    } else if (ch === 0x7d) {
      return i;
    }
  }
  return -1;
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
    if (ch === 0x40) {
      // '@'
      if (css.slice(i + 1, i + 10).toLowerCase() === 'font-face') {
        let j = i + 10;
        const next = j < len ? css.charCodeAt(j) : 0;
        const isIdentChar =
          (next >= 0x41 && next <= 0x5a) ||
          (next >= 0x61 && next <= 0x7a) ||
          (next >= 0x30 && next <= 0x39) ||
          next === 0x2d ||
          next === 0x5f;
        if (!isIdentChar) {
          while (j < len) {
            const c = css.charCodeAt(j);
            if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c) {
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
            const body = stripCssComments(css.slice(j + 1, closeIdx));
            if (FONT_FAMILY_STIX_RE.test(body)) return true;
            i = closeIdx + 1;
            continue;
          }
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
 * quoted attribute values, and raw-text elements (`<script>`, `<style>`,
 * `<textarea>`, `<title>`, `<xmp>`).
 */
export function findHtmlTagBounds(html) {
  const len = html.length;
  let headOpen = null;
  let headClose = null;
  let htmlOpen = null;
  let bodyOpen = null;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    i = lt;

    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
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
      if (
        after !== 0x3e && // '>'
        after !== 0x2f && // '/'
        after !== 0x20 &&
        after !== 0x09 &&
        after !== 0x0a &&
        after !== 0x0d &&
        after !== 0x0c
      ) {
        i = lt + 1;
        continue;
      }
    }

    let quote = 0;
    while (j < len) {
      const ch = html.charCodeAt(j);
      if (quote !== 0) {
        if (ch === quote) quote = 0;
      } else if (ch === 0x22 || ch === 0x27) {
        quote = ch;
      } else if (ch === 0x3e) {
        break;
      }
      j++;
    }
    if (j >= len) break;
    const tagEnd = j + 1;

    if (!isClose) {
      if (tagName === 'html' && htmlOpen === null) {
        htmlOpen = { start: lt, end: tagEnd };
      } else if (tagName === 'head' && headOpen === null) {
        headOpen = { start: lt, end: tagEnd };
      } else if (tagName === 'body' && bodyOpen === null) {
        bodyOpen = { start: lt, end: tagEnd };
      } else if (RAW_TEXT_TAGS.has(tagName)) {
        let search = tagEnd;
        let closedAt = len;
        while (search < len) {
          const nextClose = html.indexOf('</', search);
          if (nextClose === -1) break;
          const candStart = nextClose + 2;
          const candEnd = candStart + tagName.length;
          if (candEnd <= len && html.slice(candStart, candEnd).toLowerCase() === tagName) {
            let k = candEnd;
            while (k < len) {
              const c = html.charCodeAt(k);
              if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c) k++;
              else break;
            }
            if (k < len && html.charCodeAt(k) === 0x3e) {
              closedAt = k + 1;
              break;
            }
          }
          search = nextClose + 2;
        }
        i = closedAt;
        continue;
      }
    } else if (tagName === 'head' && headClose === null) {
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

  if (bounds.headClose) {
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
