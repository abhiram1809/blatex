// Automated DOM equivalence, strict validation, and harness fairness tests.
// Uses @xmldom/xmldom to parse and verify all 40 hand-written + 500 generated
// formulas across Blood, KaTeX (mathml), and Rust math-core (Wasm).
//
//   node --test bench/dom-equivalence.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import katex from 'katex';
import { LatexToMathML } from 'math-core';

import * as blood from '../index.mjs';
import {
  FORMULAS,
  generateVariableFormulas,
  generateArticle,
  articleToLatex,
  articleToHtml,
  articleExpectations,
  ARTICLE_PRESETS,
} from './corpus.mjs';
import {
  MATHML_NS,
  assertMathOutput,
  assertDocumentOutput,
  normalizeMathText,
  mathTextContent,
  mathTextContentWithNotes,
  xmlSafeMathML,
  extractMathElement,
} from './validate.mjs';
import { MATH_CORE_OPTIONS, buildRoundSchedule } from './run.mjs';

const STRUCTURAL_TAGS = new Set([
  'mfrac',
  'msqrt',
  'mroot',
  'msub',
  'msup',
  'msubsup',
  'munder',
  'mover',
  'munderover',
  'mtable',
  'mtr',
  'mtd',
  'merror',
]);

const EXPECTED_ARITY = Object.freeze({
  mfrac: 2,
  mroot: 2,
  msub: 2,
  msup: 2,
  msubsup: 3,
  munder: 2,
  mover: 2,
  munderover: 3,
});

const TOKEN_TAGS = new Set(['mi', 'mn', 'mo', 'mtext', 'ms']);

const ALL_FORMULAS = [...FORMULAS, ...generateVariableFormulas(500, 1)];

function parseStrictXml(xmlString, label) {
  const errors = [];
  const parser = new DOMParser({
    onError: (level, msg) => errors.push(`${level}: ${msg}`),
  });
  const doc = parser.parseFromString(xmlString, 'application/xml');
  assert.equal(errors.length, 0, `${label}: XML parse errors:\n${errors.join('\n')}`);
  assert.ok(doc && doc.documentElement, `${label}: missing documentElement`);
  return doc;
}

function directElementChildren(node) {
  const out = [];
  for (let i = 0; i < node.childNodes.length; i++) {
    const ch = node.childNodes[i];
    if (ch.nodeType === 1) out.push(ch);
  }
  return out;
}

function presentationRoot(doc) {
  const math = doc.documentElement;
  const children = directElementChildren(math);
  const sem = children.find((c) => (c.localName || c.tagName) === 'semantics');
  return sem ? directElementChildren(sem)[0] : math;
}

function inspectDom(doc, { label, allowScriptVS1 = false }) {
  const math = doc.documentElement;
  assert.equal(math.localName || math.tagName, 'math', `${label}: root element must be <math>`);
  assert.equal(math.getAttribute('xmlns'), MATHML_NS, `${label}: missing MathML xmlns`);

  const annotations = doc.getElementsByTagName('annotation');
  assert.equal(annotations.length, 1, `${label}: expected exactly 1 <annotation>`);
  assert.equal(
    annotations[0].getAttribute('encoding'),
    'application/x-tex',
    `${label}: unexpected annotation encoding`,
  );

  const root = presentationRoot(doc);
  assert.ok(root, `${label}: missing presentation root`);

  const structCounts = {};
  const tokens = [];
  const tableShapes = [];

  function walk(node) {
    if (node.nodeType !== 1) return;
    const tag = node.localName || node.tagName;
    if (tag === 'annotation' || tag === 'annotation-xml') return;

    if (STRUCTURAL_TAGS.has(tag)) {
      structCounts[tag] = (structCounts[tag] || 0) + 1;
      const kids = directElementChildren(node);
      if (tag in EXPECTED_ARITY) {
        assert.equal(
          kids.length,
          EXPECTED_ARITY[tag],
          `${label}: <${tag}> expected ${EXPECTED_ARITY[tag]} children, got ${kids.length}`,
        );
      }
      if (tag === 'mtable') {
        const rows = kids.filter((k) => (k.localName || k.tagName) === 'mtr');
        const colCounts = rows.map(
          (r) => directElementChildren(r).filter((c) => (c.localName || c.tagName) === 'mtd').length,
        );
        tableShapes.push(colCounts);
      }
    }

    if (TOKEN_TAGS.has(tag)) {
      const raw = node.textContent || '';
      const text = allowScriptVS1
        ? normalizeMathText(raw.replace(/([\u{1D49C}-\u{1D4CF}])\uFE00/gu, '$1'))
        : normalizeMathText(raw);
      // Skip empty/invisible-only spacer tokens (e.g., KaTeX <mtext></mtext>, <mo>&#x2061;</mo>).
      if (text.length > 0) tokens.push([tag, text]);
      return;
    }

    for (let i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i]);
  }

  walk(root);
  const flatText = tokens.map(([, t]) => t).join('');
  return {
    annotation: annotations[0].textContent,
    structCounts,
    tableShapes,
    tokens,
    flatText,
    display: math.getAttribute('display') || null,
  };
}

function sortedEntries(obj) {
  return Object.entries(obj).sort(([a], [b]) => a.localeCompare(b));
}

test('normalizeMathText handles NFKC, U+2061..2064, whitespace, and ∣/∥/ˆ unification without hiding mismatches', () => {
  assert.equal(normalizeMathText('𝑥² \u2061+\u2062 y\u2063²\u2064'), 'x2+y2');
  assert.equal(normalizeMathText('P(A∣B)'), normalizeMathText('P(A|B)'));
  assert.equal(normalizeMathText('p∥q'), normalizeMathText('p‖q'));
  assert.equal(normalizeMathText('Hˆ'), normalizeMathText('H^'));
  // Material mismatches MUST remain distinct.
  assert.notEqual(normalizeMathText('x+y'), normalizeMathText('x-y'));
  assert.notEqual(normalizeMathText('a^2'), normalizeMathText('a^3'));
  assert.notEqual(normalizeMathText('sin(x)'), normalizeMathText('cos(x)'));
  assert.notEqual(normalizeMathText('1'), normalizeMathText('2'));
});

test('Blood vs KaTeX: all 40+500 formulas match DOM structure, tokens, text, namespace, and annotation', () => {
  assert.equal(ALL_FORMULAS.length, 540);
  const kmInline = { displayMode: false, output: 'mathml', throwOnError: true };
  const kmDisplay = { displayMode: true, output: 'mathml', throwOnError: true };

  for (const f of ALL_FORMULAS) {
    const label = `${f.id} (${f.display ? 'display' : 'inline'})`;
    const bOut = blood.renderToString(f.tex, { displayMode: f.display });
    const kOut = katex.renderToString(f.tex, f.display ? kmDisplay : kmInline);

    assertMathOutput(bOut, { tex: f.tex, display: f.display, kind: 'blood' });
    assertMathOutput(kOut, { tex: f.tex, display: f.display, kind: 'katex-mathml' });

    // Strict XML parsing with zero entity substitution for both Blood and KaTeX.
    const bDoc = parseStrictXml(bOut, `blood ${label}`);
    const kDoc = parseStrictXml(extractMathElement(kOut), `katex-mathml ${label}`);

    const bInfo = inspectDom(bDoc, { label: `blood ${label}` });
    const kInfo = inspectDom(kDoc, { label: `katex-mathml ${label}` });

    assert.equal(bInfo.display, f.display ? 'block' : null, `blood display attr on ${label}`);
    assert.equal(kInfo.display, f.display ? 'block' : null, `katex display attr on ${label}`);
    assert.equal(bInfo.annotation, f.tex, `blood annotation on ${label}`);
    assert.equal(kInfo.annotation, f.tex, `katex annotation on ${label}`);
    assert.equal(bInfo.structCounts.merror || 0, 0, `blood merror on ${label}`);
    assert.equal(kInfo.structCounts.merror || 0, 0, `katex merror on ${label}`);

    // Exact structural tag counts and table dimensions.
    assert.deepEqual(
      sortedEntries(bInfo.structCounts),
      sortedEntries(kInfo.structCounts),
      `structural element mismatch on ${label}`,
    );
    assert.deepEqual(bInfo.tableShapes, kInfo.tableShapes, `table shape mismatch on ${label}`);

    // Exact normalized token value sequence (same non-empty tokens in order).
    assert.deepEqual(
      bInfo.tokens.map(([, t]) => t),
      kInfo.tokens.map(([, t]) => t),
      `token text sequence mismatch on ${label}`,
    );

    // Exact normalized presentation text.
    assert.equal(bInfo.flatText, kInfo.flatText, `flat text mismatch on ${label}`);
    assert.equal(mathTextContent(bOut), mathTextContent(kOut), `mathTextContent mismatch on ${label}`);

    // Important numeric/identifier/text token tag preservation: for tokens
    // outside the explicitly documented MathML tag conventions below, token
    // categories must match exactly:
    //  - named operators (sin/cos/log/lim/det/exp): Blood <mo>, KaTeX <mi>
    //  - vertical ellipsis (\vdots, U+22EE) and | in |x|: Blood <mo>, KaTeX <mi>
    assert.equal(bInfo.tokens.length, kInfo.tokens.length, `token count mismatch on ${label}`);
    const bloodMoKatexMi = new Set(['sin', 'cos', 'log', 'lim', 'det', 'exp', '\u22EE', '|']);
    for (let i = 0; i < bInfo.tokens.length; i++) {
      const [bt, bv] = bInfo.tokens[i];
      const [kt, kv] = kInfo.tokens[i];
      assert.equal(bv, kv, `token[${i}] value mismatch on ${label}`);
      if (bloodMoKatexMi.has(bv) && bt === 'mo' && kt === 'mi') continue;
      assert.equal(bt, kt, `token[${i}] (${JSON.stringify(bv)}) tag mismatch on ${label}: blood=<${bt}> katex=<${kt}>`);
    }
  }
});

test('Rust math-core 0.9.1 Wasm: all 40+500 formulas pass namespace, annotation, XML structure, and text equivalence', () => {
  const converter = new LatexToMathML({ ...MATH_CORE_OPTIONS });
  const vs1Notes = [];

  for (const f of ALL_FORMULAS) {
    const label = `rust-wasm ${f.id} (${f.display ? 'display' : 'inline'})`;
    const rOut = converter.convert_with_local_state(f.tex, f.display);
    const bOut = blood.renderToString(f.tex, { displayMode: f.display });

    assertMathOutput(rOut, { tex: f.tex, display: f.display, kind: 'rust-wasm' });

    // Convert HTML5 named invisible-operator entities (e.g. &ApplyFunction;) to
    // numeric XML character references for strict XML parsing.
    const rDoc = parseStrictXml(xmlSafeMathML(rOut), label);
    const bDoc = parseStrictXml(bOut, `blood ${f.id}`);

    const rInfo = inspectDom(rDoc, { label, allowScriptVS1: true });
    const bInfo = inspectDom(bDoc, { label: `blood ${f.id}` });

    assert.equal(rInfo.display, f.display ? 'block' : null, `display attr on ${label}`);
    assert.equal(rInfo.annotation, f.tex, `annotation on ${label}`);
    assert.equal(rInfo.structCounts.merror || 0, 0, `merror on ${label}`);
    assert.deepEqual(rInfo.tableShapes, bInfo.tableShapes, `table shape mismatch on ${label}`);

    // Structural counts match except MathML Core's movablelimits choice
    // (<munderover> vs <msubsup> on inline \sum/\prod).
    const coreKeys = new Set([...Object.keys(rInfo.structCounts), ...Object.keys(bInfo.structCounts)]);
    for (const k of coreKeys) {
      if (k === 'msubsup' || k === 'munderover') continue;
      assert.equal(rInfo.structCounts[k] || 0, bInfo.structCounts[k] || 0, `structural <${k}> mismatch on ${label}`);
    }
    const rBigOp = (rInfo.structCounts.msubsup || 0) + (rInfo.structCounts.munderover || 0);
    const bBigOp = (bInfo.structCounts.msubsup || 0) + (bInfo.structCounts.munderover || 0);
    assert.equal(rBigOp, bBigOp, `total msubsup+munderover count mismatch on ${label}`);

    const rNote = mathTextContentWithNotes(rOut);
    const bNote = mathTextContentWithNotes(bOut);
    assert.equal(rNote.text, bNote.text, `normalized text mismatch on ${label}`);
    assert.equal(rInfo.flatText, bInfo.flatText, `DOM flat text mismatch on ${label}`);
    if (rNote.scriptVS1Stripped > 0) vs1Notes.push(f.id);
  }

  // Explicitly assert the only expected VS1 difference is cross-entropy (\mathcal{X}).
  assert.deepEqual(vs1Notes, ['cross-entropy']);
});

test('all engines enforce strict error handling (throwOnError: true)', () => {
  const converter = new LatexToMathML({ ...MATH_CORE_OPTIONS });
  const badTex = '\\undefinedcommandxyz';
  assert.throws(() => blood.renderToString(badTex, { displayMode: false }));
  assert.throws(() => katex.renderToString(badTex, { displayMode: false, output: 'mathml', throwOnError: true }));
  assert.throws(() => katex.renderToString(badTex, { displayMode: false, throwOnError: true }));
  assert.throws(() => converter.convert_with_local_state(badTex, false));
});

test('assertDocumentOutput validates --no-title on both source and rendered body', () => {
  const art = generateArticle(ARTICLE_PRESETS.small);
  const converter = new LatexToMathML({ ...MATH_CORE_OPTIONS });
  const render = (t, d) => converter.convert_with_local_state(t, d);

  const srcNoTitle = articleToLatex(art, { includeTitle: false });
  const htmlNoTitle = articleToHtml(art, render, { includeTitle: false });
  const expNoTitle = articleExpectations(art, { includeTitle: false });

  assertDocumentOutput(htmlNoTitle, expNoTitle, { kind: 'rust-wasm', source: srcNoTitle });

  // Must fail if source still contains \title/\author/\maketitle.
  const srcWithTitle = articleToLatex(art, { includeTitle: true });
  assert.throws(
    () => assertDocumentOutput(htmlNoTitle, expNoTitle, { kind: 'rust-wasm', source: srcWithTitle }),
    /still contains \\title/,
  );

  // Must fail if rendered body still contains <h1> or author.
  const htmlWithTitle = articleToHtml(art, render, { includeTitle: true });
  assert.throws(
    () => assertDocumentOutput(htmlWithTitle, expNoTitle, { kind: 'rust-wasm', source: srcNoTitle }),
    /--no-title/,
  );
});

test('buildRoundSchedule produces exact position and adjacency balance for 2 and 4 engines', () => {
  for (const n of [2, 4]) {
    const blocks = 6;
    const rounds = n * blocks;
    const sched = buildRoundSchedule(n, rounds, 42);
    assert.equal(sched.length, rounds);

    // Every round is a permutation of [0..n-1].
    for (const row of sched) {
      assert.equal(row.length, n);
      assert.deepEqual(row.slice().sort(), Array.from({ length: n }, (_, i) => i));
    }

    // Check every individual block for strict position AND directed-pair balance.
    for (let b = 0; b < blocks; b++) {
      const slice = sched.slice(b * n, (b + 1) * n);
      const posCounts = Array.from({ length: n }, () => new Array(n).fill(0));
      const pairCounts = Array.from({ length: n }, () => new Array(n).fill(0));
      for (const row of slice) {
        for (let p = 0; p < n; p++) posCounts[row[p]][p]++;
        for (let p = 0; p < n - 1; p++) pairCounts[row[p]][row[p + 1]]++;
      }
      for (let e = 0; e < n; e++) {
        for (let p = 0; p < n; p++) {
          assert.equal(posCounts[e][p], 1, `n=${n} block=${b} engine=${e} pos=${p}`);
        }
        for (let f = 0; f < n; f++) {
          if (e !== f) assert.equal(pairCounts[e][f], 1, `n=${n} block=${b} pair=${e}->${f}`);
        }
      }
    }

    // Adjacent blocks should not be identical fixed sequences.
    const block0 = JSON.stringify(sched.slice(0, n));
    const block1 = JSON.stringify(sched.slice(n, 2 * n));
    assert.ok(n === 2 ? true : block0 !== block1, `n=${n}: consecutive blocks should reshuffle`);
  }
});
