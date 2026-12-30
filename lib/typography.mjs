import fs from 'node:fs';

const FONT_URL = new URL('../assets/stix-two-math.woff2', import.meta.url);
const LICENSE_URL = new URL('../assets/OFL.txt', import.meta.url);

export const MATH_FONT_FAMILY = 'STIX Two Math';

const EMBEDDED_MARKER = 'data-blatex-font="stix-two-math"';
const EXISTING_FONT_FACE_RE =
  /@font-face\s*\{[^}]*\bfont-family\s*:\s*(?:'STIX Two Math'|"STIX Two Math"|STIX Two Math)\s*(?:;|})/i;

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
  return html.includes(EMBEDDED_MARKER) || EXISTING_FONT_FACE_RE.test(html);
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

  const headClose = /<\/head\s*>/i.exec(html);
  if (headClose) {
    return html.slice(0, headClose.index) + styleTag + html.slice(headClose.index);
  }

  const headOpen = /<head\b[^>]*>/i.exec(html);
  if (headOpen) {
    const insertAt = headOpen.index + headOpen[0].length;
    return html.slice(0, insertAt) + styleTag + html.slice(insertAt);
  }

  const htmlOpen = /<html\b[^>]*>/i.exec(html);
  if (htmlOpen) {
    const insertAt = htmlOpen.index + htmlOpen[0].length;
    return html.slice(0, insertAt) + `<head>${styleTag}</head>` + html.slice(insertAt);
  }

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${styleTag}</head><body>${html}</body></html>`;
}
