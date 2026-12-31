// Sanity tests for the benchmark corpus (no Blood or KaTeX needed).
//   node --test bench/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORMULAS, CATEGORIES, generateVariableFormulas, generateArticle, articleToLatex,
  articleToHtml, articleStats, articleExpectations, ARTICLE_PRESETS, buildWorkloads,
} from './corpus.mjs';
import {
  assertBalancedTags,
  assertDocumentOutput,
  assertMathOutput,
  decodeEntities,
  extractAnnotation,
  extractMathElement,
} from './validate.mjs';

test('formulas are unique and categorised', () => {
  assert.equal(new Set(FORMULAS.map((f) => f.id)).size, FORMULAS.length);
  assert.equal(new Set(FORMULAS.map((f) => f.tex)).size, FORMULAS.length);
  for (const c of CATEGORIES) assert.ok(FORMULAS.some((f) => f.category === c), c);
});

test('variable formulas are deterministic and distinct', () => {
  const a = generateVariableFormulas(300, 7);
  const b = generateVariableFormulas(300, 7);
  assert.deepEqual(a, b);
  assert.equal(new Set(a.map((f) => f.tex)).size, 300);
  assert.notDeepEqual(a, generateVariableFormulas(300, 8));
});

test('articles: deterministic, stats match LaTeX source', () => {
  for (const [name, spec] of Object.entries(ARTICLE_PRESETS)) {
    const art = generateArticle(spec);
    assert.deepEqual(art, generateArticle(spec), name);
    const src = articleToLatex(art);
    const st = articleStats(art);
    const inline = (src.match(/\$[^$]+\$/g) || []).length;
    const display = (src.match(/\\\[/g) || []).length;
    assert.equal(inline, st.inline, name);
    assert.equal(display, st.display, name);
    assert.equal((src.match(/\\section\{/g) || []).length, st.sections, name);
    assert.equal((src.match(/\\subsection\{/g) || []).length, st.subsections, name);
    // Prose contains no TeX specials besides the intended markup.
    for (const seg of art.sections.flatMap((s) => s.blocks).filter((b) => b.type === 'p').flatMap((b) => b.segments)) {
      if (seg.t === 'text') assert.ok(!/[\\{}$%&#_^~]/.test(seg.v), seg.v);
    }
  }
});

test('HTML assembly renders every equation exactly once, in order', () => {
  const art = generateArticle(ARTICLE_PRESETS.small);
  const seen = [];
  const html = articleToHtml(art, (tex, d) => { seen.push([tex, d]); return `<math>${d}</math>`; });
  const st = articleStats(art);
  assert.equal(seen.length, st.equations);
  assert.equal(seen.filter(([, d]) => d).length, st.display);
  assert.equal((html.match(/<math>/g) || []).length, st.equations);
  const exp = articleExpectations(art);
  for (const t of exp.titles) assert.ok(html.includes(t));
});

test('buildWorkloads quick vs full', () => {
  const q = buildWorkloads({ quick: true });
  const f = buildWorkloads({});
  assert.ok(q.length < f.length);
  assert.ok(f.some((w) => w.id === 'article/large'));
  assert.equal(new Set(f.map((w) => w.id)).size, f.length);
});

test('includeTitle: false genuinely removes title/author/maketitle macros and body elements', () => {
  const art = generateArticle(ARTICLE_PRESETS.small);
  const srcWith = articleToLatex(art, { includeTitle: true });
  const srcWithout = articleToLatex(art, { includeTitle: false });
  assert.ok(srcWith.includes('\\title{'));
  assert.ok(srcWith.includes('\\author{'));
  assert.ok(srcWith.includes('\\maketitle'));
  assert.ok(!srcWithout.includes('\\title'));
  assert.ok(!srcWithout.includes('\\author'));
  assert.ok(!srcWithout.includes('\\maketitle'));

  const ws = buildWorkloads({ articles: ['small'], includeTitle: false });
  const small = ws.find((w) => w.id === 'article/small');
  assert.equal(small.includeTitle, false);
  assert.ok(!small.source.includes('\\title'));
  assert.ok(!small.source.includes('\\author'));
  assert.ok(!small.source.includes('\\maketitle'));

  const html = articleToHtml(art, () => '<math></math>', { includeTitle: false });
  const body = html.slice(html.indexOf('<body'));
  assert.ok(!body.includes('<h1>'));
  assert.ok(!body.includes('class="author"'));
  assert.ok(!body.includes(art.author));
  assert.ok(!body.includes(art.title));
});

test('validate.mjs handles entity decoding, multi-root rejection, and quote-aware attributes', () => {
  assert.equal(decodeEntities('&#x26;lt;'), '&lt;');
  assert.equal(decodeEntities('&#38;amp;'), '&amp;');
  assert.equal(decodeEntities('&#x110000;'), '&#x110000;');

  assert.throws(() => assertBalancedTags('<math><mi>x</mi></math><broken', 'test'));
  assert.throws(() =>
    assertMathOutput(
      '<math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math><math><mi>y</mi></math>',
      { tex: 'x', display: false, kind: 'blood' },
    ),
  );
  assert.throws(() =>
    assertMathOutput(
      '<math xmlns="http://www.w3.org/1998/Math/MathML" data-note=\' display="block"\'><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math>',
      { tex: 'x', display: true, kind: 'blood' },
    ),
  );
  assertMathOutput(
    '<math xmlns="http://www.w3.org/1998/Math/MathML" title="a>b" display="block"><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math>',
    { tex: 'x', display: true, kind: 'blood' },
  );

  // M7-Med #26/#27 regression tests:
  // 1. Unclosed <script>/<style> must throw.
  assert.throws(() => assertBalancedTags('<html><body><script>x</body></html>', 'unclosed'));
  assert.throws(() => assertBalancedTags('<html><head><style>body{}</head><body></body></html>', 'unclosed'));

  // 2. extractMathElement ignores <mathfoo>, comments, and quoted attributes.
  assert.equal(
    extractMathElement('<span title="<math><mi>a</mi></math>"><mathfoo></mathfoo><math><mi>b</mi></math></span>'),
    '<math><mi>b</mi></math>',
  );

  // 3. extractAnnotation ignores comments/annotation-xml/data-encoding, handles single quotes and </annotation >.
  assert.deepEqual(
    extractAnnotation(
      '<math><semantics><mi>x</mi><!-- <annotation encoding="bad">y</annotation> --><annotation-xml encoding="MathML-Presentation"><mi>x</mi></annotation-xml><annotation data-encoding="bad" encoding=\'application/x-tex\'>x+1</annotation ></semantics></math>',
    ),
    { encoding: 'application/x-tex', text: 'x+1' },
  );

  // 4. bodyHtml does not corrupt <header>, and --no-title fires even when title/author are empty.
  const noTitleExp = {
    equations: 0,
    display: 0,
    includeTitle: false,
    title: '',
    author: '',
    titles: ['Sec'],
    leads: ['Lead text'],
  };
  assert.throws(() =>
    assertDocumentOutput(
      '<!DOCTYPE html><html><body><p class=\'author\'>A</p><h2>Sec</h2><p>Lead text</p></body></html>',
      noTitleExp,
      { kind: 'blood' },
    ),
  );
  assert.throws(() =>
    assertDocumentOutput(
      '<!DOCTYPE html><html><body><h1>Title</h1><h2>Sec</h2><p>Lead text</p></body></html>',
      noTitleExp,
      { kind: 'blood' },
    ),
  );
  assertDocumentOutput(
    '<!DOCTYPE html><html><head><script>const s = "</head>";</script></head><body><header><p>Lead text</p></header><!-- <h1>ok</h1> --><h10>ok</h10><h2>Sec</h2></body></html>',
    noTitleExp,
    { kind: 'blood' },
  );
});
