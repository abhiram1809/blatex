import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderDocument, ParseError } from '../index.mjs';
import {
  ARTICLE_PRESETS,
  generateArticle,
  articleToLatex,
  articleExpectations,
} from '../bench/corpus.mjs';
import { assertBalancedTags, assertDocumentOutput } from '../bench/validate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function stripDoctype(html) {
  return html.replace(/<!doctype[^>]*>/i, '');
}

describe('renderDocument: example/article.tex and generated articles', () => {
  test('renders example/article.tex completely and deterministically', () => {
    const tex = fs.readFileSync(path.join(ROOT, 'example', 'article.tex'), 'utf8');
    const html = renderDocument(tex);
    const again = renderDocument(tex);
    assert.equal(again, html, 'renderDocument must be deterministic');

    assert.ok(html.startsWith('<!doctype html><html lang="en">'));
    assert.ok(html.endsWith('</article></body></html>'));
    assert.doesNotMatch(html, /<merror[\s>]/);
    assertBalancedTags(stripDoctype(html), 'example/article.tex');

    // Header, title, and abstract
    assert.match(html, /<title>The Gaussian Integral and Fourier Duality<\/title>/);
    assert.match(html, /<header><h1>The Gaussian Integral and Fourier Duality<\/h1>/);
    assert.match(html, /<p class="author">blatex Typesetting Notes<\/p>/);
    assert.match(html, /<p class="date">December 2026<\/p><\/header>/);
    assert.match(html, /<section class="abstract"><h2>Abstract<\/h2>/);

    // 4 numbered sections
    assert.match(html, /<h2 id="sec-1"><span class="secnum">1<\/span>The Gaussian Integral<\/h2>/);
    assert.match(html, /<h2 id="sec-2"><span class="secnum">2<\/span>Normal Distribution and Moments<\/h2>/);
    assert.match(html, /<h2 id="sec-3"><span class="secnum">3<\/span>Fourier Transform and Self-Duality<\/h2>/);
    assert.match(html, /<h2 id="sec-4"><span class="secnum">4<\/span>Gaussian Decay and Smooth Bump Functions<\/h2>/);

    // 7 numbered equations (6 equation + 1 align) + 1 \[...\] + 1 align* = 9 block equations
    for (let i = 1; i <= 7; i++) {
      assert.match(html, new RegExp(`<div class="display numbered" id="eq-${i}">`));
      assert.match(html, new RegExp(`<span class="eqnum">\\(${i}\\)</span></div>`));
    }
    const blockMaths = html.match(/<math[^>]*\sdisplay="block"/g) || [];
    assert.equal(blockMaths.length, 9, '7 numbered equations + 1 \\[...\\] + 1 align*');

    // Resolved cross-references (\eqref and \ref)
    assert.match(html, /<a href="#eq-1">\(1\)<\/a>/);
    assert.match(html, /<a href="#eq-2">\(2\)<\/a>/);
    assert.match(html, /<a href="#eq-4">\(4\)<\/a>/);
    assert.match(html, /<a href="#eq-5">\(5\)<\/a>/);
    assert.match(html, /<a href="#eq-7">\(7\)<\/a>/);
    assert.match(html, /<a href="#sec-3">3<\/a>/);

    // Inline formatting and compactly supported bump function
    assert.match(html, /<em>self-dual<\/em>/);
    assert.match(html, /<em>not<\/em>/);
  });

  test('renders and validates all generated benchmark articles (with and without title)', () => {
    for (const [name, preset] of Object.entries(ARTICLE_PRESETS)) {
      const article = generateArticle(preset);
      for (const includeTitle of [true, false]) {
        const exp = articleExpectations(article, { includeTitle });
        const latex = articleToLatex(article, { includeTitle });
        const html = renderDocument(latex);
        assertDocumentOutput(html, exp, { kind: `blood:${name}:${includeTitle}`, strictBlocks: true, source: latex });
        if (includeTitle) {
          assert.match(html, /<header><h1>/);
        } else {
          assert.doesNotMatch(html, /<header>/);
        }
      }
    }
  });
});

describe('renderDocument: paragraphs, comments, snippets, headings, refs', () => {
  test('handles plain snippets, empty input, blank lines, CRLF, \\par, and comments', () => {
    const empty = renderDocument('');
    assertBalancedTags(stripDoctype(empty), 'empty');
    assert.match(empty, /<article><\/article>/);

    const src = [
      '% leading comment',
      'Line one',
      'line two.',
      '',
      'CRLF para\r',
      'still crlf.\r',
      '\r',
      '   \t  ',
      'Before% glued',
      'After',
      '% comment mid-para',
      'continues.',
      '% comment before blank',
      '',
      'Para A\\par Para B',
    ].join('\n');
    const html = renderDocument(src);
    assertBalancedTags(stripDoctype(html), 'paragraphs');
    assert.match(html, /<p>Line one line two\.<\/p>/);
    assert.match(html, /<p>CRLF para still crlf\.<\/p>/);
    assert.match(html, /<p>BeforeAfter continues\.<\/p>/);
    assert.match(html, /<p>Para A<\/p><p>Para B<\/p>/);
    assert.doesNotMatch(html, /leading comment|glued|mid-para|before blank/);
  });

  test('renders headings with numbering, resets, stars, optional short titles, and inline math', () => {
    const src = String.raw`\section[Short]{Main $L^2$ Space}
\subsection{Sub One}
\subsubsection{Deep One}
\subsubsection*{Deep Star}
\subsection*{Sub Star}
\section*{Main Star}
\section{Second}
\subsection{Second Sub}`;
    const html = renderDocument(src);
    assertBalancedTags(stripDoctype(html), 'headings');
    assert.match(html, /<h2 id="sec-1"><span class="secnum">1<\/span>Main <math/);
    assert.match(html, /<h3 id="sec-1-1"><span class="secnum">1\.1<\/span>Sub One<\/h3>/);
    assert.match(html, /<h4 id="sec-1-1-1"><span class="secnum">1\.1\.1<\/span>Deep One<\/h4>/);
    assert.match(html, /<h4>Deep Star<\/h4>/);
    assert.match(html, /<h3>Sub Star<\/h3>/);
    assert.match(html, /<h2>Main Star<\/h2>/);
    assert.match(html, /<h2 id="sec-2"><span class="secnum">2<\/span>Second<\/h2>/);
    assert.match(html, /<h3 id="sec-2-1"><span class="secnum">2\.1<\/span>Second Sub<\/h3>/);
  });

  test('resolves forward and backward labels with \\ref and \\eqref using safe generated IDs', () => {
    const src = String.raw`Forward: \ref{sec:"quoted"}, \eqref{eq:a}, \ref{eq:b}, \ref{eq:c}.

\section{Intro}
\label{sec:"quoted"}

\begin{equation}
  a + b = c \label{eq:a}
\end{equation}

\begin{align}
  x &= 1 \\
  y &= 2 \label{eq:b}
\end{align}

\begin{gather}
  p = q \\
  r = s \label{eq:c}
\end{gather}

Backward: \ref{sec:"quoted"} and \eqref{eq:c}.`;
    const html = renderDocument(src);
    assertBalancedTags(stripDoctype(html), 'refs');
    assert.doesNotMatch(html, /quoted/, 'raw TeX label key must never leak into HTML');
    assert.match(html, /Forward: <a href="#sec-1">1<\/a>, <a href="#eq-1">\(1\)<\/a>, <a href="#eq-2">2<\/a>, <a href="#eq-3">3<\/a>\./);
    assert.match(html, /Backward: <a href="#sec-1">1<\/a> and <a href="#eq-3">\(3\)<\/a>\./);
  });
});

describe('renderDocument: math delimiters and environments', () => {
  test('renders $, $$, \\(, \\[, equation, equation*, align, align*, gather, gather*', () => {
    const src = String.raw`Text $x_1$ and \(x_2\) before
$$x_3$$
mid
\[x_4\]
\begin{equation}
  x_5
\end{equation}
\begin{equation*}
  x_6
\end{equation*}
\begin{align}
  a &= b \\
  c &= d
\end{align}
\begin{align*}
  e &= f
\end{align*}
\begin{gather}
  g = h \\
  i = j
\end{gather}
\begin{gather*}
  k = l
\end{gather*}
\begin{equation}
  m = n \tag{*}
\end{equation}`;
    const html = renderDocument(src);
    assertBalancedTags(stripDoctype(html), 'math-envs');
    const inlineOrBlock = html.match(/<math[\s>]/g) || [];
    const blocks = html.match(/<math[^>]*\sdisplay="block"/g) || [];
    assert.equal(inlineOrBlock.length, 11);
    assert.equal(blocks.length, 9);
    const eqnums = html.match(/<span class="eqnum">\([0-9]+\)<\/span>/g) || [];
    assert.equal(eqnums.length, 3, 'equation, align, and gather are automatically numbered (custom \\tag is not)');
    assert.match(html, /<mtext>\(\*\)<\/mtext>/);
  });

  test('renders nested itemize/enumerate, abstract, center, quote, verbatim, newpage, macros', () => {
    const src = String.raw`\documentclass{article}
\usepackage{amsmath}
\newcommand{\R}{\mathbb{R}}
\title{Doc <Test>}
\author{A \and B}
\date{2026}
\begin{document}
\maketitle
\begin{abstract}
Abstract with $x \in \R$.
\end{abstract}
\begin{center}
Centered.
\end{center}
\begin{quote}
Quoted prose.
\end{quote}
\begin{itemize}
  \item[Key:] First item.

  Second paragraph in first item.
  \begin{enumerate}
    \item One
    \item Two
    \begin{itemize}
      \item Deep bullet
    \end{itemize}
  \end{enumerate}
  \item Final item
\end{itemize}
\newpage
\begin{verbatim}
% literal percent & <script>alert(1)</script>
$not math$ \notacommand
\end{verbatim}
\end{document}`;
    const html = renderDocument(src);
    assertBalancedTags(stripDoctype(html), 'environments');
    assert.match(html, /<title>Doc &lt;Test&gt;<\/title>/);
    assert.match(html, /<section class="abstract"><h2>Abstract<\/h2><p>Abstract with <math/);
    assert.match(html, /ℝ/);
    assert.match(html, /<div class="center"><p>Centered\.<\/p><\/div>/);
    assert.match(html, /<blockquote><p>Quoted prose\.<\/p><\/blockquote>/);
    assert.match(html, /<ul><li><p><strong>Key:<\/strong> First item\.<\/p><p>Second paragraph in first item\.<\/p><ol><li><p>One<\/p><\/li><li><p>Two<\/p><ul><li><p>Deep bullet<\/p><\/li><\/ul><\/li><\/ol><\/li><li><p>Final item<\/p><\/li><\/ul>/);
    assert.match(html, /<div class="pagebreak"><\/div>/);
    assert.match(html, /<pre>% literal percent &amp; &lt;script&gt;alert\(1\)&lt;\/script&gt;\n\$not math\$ \\notacommand\n<\/pre>/);
    assert.doesNotMatch(html, /<script>/);
  });
});

describe('renderDocument: malformed inputs, depth limits, UTF-8 byte offsets, recovery', () => {
  test('reports 0-based UTF-8 byte offsets accurately after multibyte UTF-8 characters', () => {
    // "αβγ " = 2+2+2+1 = 7 UTF-8 bytes; "😀 " = 4+1 = 5 UTF-8 bytes
    assert.throws(
      () => renderDocument('αβγ \\unknowncmd'),
      (err) => err instanceof ParseError && err.offset === 7 && err.line === 1 && err.column === 5,
    );
    assert.throws(
      () => renderDocument('line1\n😀 \\unknowncmd'),
      (err) => err instanceof ParseError && err.offset === 11 && err.line === 2 && err.column === 3,
    );
  });

  test('rejects malformed inputs without hanging and recovers cleanly on next call', () => {
    const cases = [
      '\\documentclass{article}\\begin{document}unclosed',
      '\\documentclass{article}missing begin',
      '\\documentclass{article}\\begin{document}ok\\end{document}extra',
      '\\begin{itemize}\\item a',
      '\\begin{itemize}\\item a\\end{enumerate}',
      '\\begin{itemize}text before item\\end{itemize}',
      '\\item outside list',
      '\\end{document}',
      '\\begin{equation}x = 1',
      '\\begin{align}a &= b',
      '\\begin{verbatim}unclosed',
      '$$x + 1',
      '\\[x + 1',
      '$x + 1',
      '\\(x + 1',
      '\\textbf{$$x$$}',
      '\\section{unclosed',
      '\\section*{Star}\\label{bad}',
      '\\section{A}\\label{dup}\\label{dup}',
      'See \\ref{missing}.',
      '\\title{A}\\maketitle\\maketitle',
      '\\begin{nosuchenv}hi\\end{nosuchenv}',
      '\\begin{center}'.repeat(70) + 'x' + '\\end{center}'.repeat(70),
      '\\begin{itemize}\\item '.repeat(70) + 'x' + '\\end{itemize}'.repeat(70),
      '{'.repeat(70) + 'x' + '}'.repeat(70),
      'trailing \\',
      '\\verb|unclosed',
    ];

    for (const bad of cases) {
      assert.throws(
        () => renderDocument(bad),
        (err) => err instanceof ParseError && Number.isInteger(err.offset) && err.offset >= 0,
        `expected ParseError for: ${bad.slice(0, 60)}`,
      );
    }

    // Engine must still work cleanly after all errors
    const ok = renderDocument('\\section{Recovered}\nAll $x^2$ good.');
    assert.match(ok, /<h2 id="sec-1"><span class="secnum">1<\/span>Recovered<\/h2><p>All <math/);
  });
});
