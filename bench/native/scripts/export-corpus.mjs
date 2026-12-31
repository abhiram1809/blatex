#!/usr/bin/env node
// Safely export the shared benchmark corpus from bench/corpus.mjs into a
// byte-length-prefixed format for the native Rust benchmark harness.
//
// Format (UTF-8, LF-framed, arbitrary payloads strictly byte-length prefixed):
//   BLATEX_CORPUS_V1\tseed=<n>\tvariable_count=<n>\tformulas=<n>\tarticles=<n>\n
//   F\t<id>\t<category>\t<display:0|1>\t<tex_byte_len>\n
//   <tex_byte_len bytes of UTF-8 TeX>\n
//   ...
//   A\t<name>\t<sections>\t<subsections>\t<paragraphs>\t<inline>\t<display>\t<equations>\t<titles_count>\t<leads_count>\t<source_byte_len>\n
//   T\t<byte_len>\n<raw UTF-8 title>\n   (titles_count times)
//   L\t<byte_len>\n<raw UTF-8 lead>\n    (leads_count times)
//   S\t<source_byte_len>\n<raw UTF-8 LaTeX article source>\n
//   ...
//   END\n

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  FORMULAS,
  generateVariableFormulas,
  ARTICLE_PRESETS,
  generateArticle,
  articleToLatex,
  articleExpectations,
} from '../../corpus.mjs';

const HELP = `Usage: node bench/native/scripts/export-corpus.mjs [options]

  --out <path>            Output file path (omit or '-' for stdout)
  --seed <n>              Seed for generated variable formulas (default: 1)
  --variable-count <n>    Number of variable formulas to generate (default: 500)
  --articles <list>       Comma list of article presets, or 'none' (default: all)
  --no-title              Omit \\title/\\author/\\maketitle in generated articles
  --quiet                 Suppress summary stderr log when writing --out
  -h, --help              Show this help
`;

function parseArgs(argv) {
  const opts = {
    out: null,
    seed: 1,
    variableCount: 500,
    articles: Object.keys(ARTICLE_PRESETS),
    includeTitle: true,
    quiet: false,
  };
  const need = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} requires a value`);
    return argv[i + 1];
  };
  const parseUint = (v, flag) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${flag} expects a non-negative integer, got ${v}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--out': opts.out = need(i, a); i++; break;
      case '--seed': opts.seed = parseUint(need(i, a), a); i++; break;
      case '--variable-count': opts.variableCount = parseUint(need(i, a), a); i++; break;
      case '--articles': {
        const val = need(i, a); i++;
        opts.articles = val === 'none' || val === '' ? [] : val.split(',').filter(Boolean);
        break;
      }
      case '--no-title': opts.includeTitle = false; break;
      case '--quiet': opts.quiet = true; break;
      case '-h': case '--help': process.stdout.write(HELP); process.exit(0); break;
      default: throw new Error(`unknown option: ${a}\n\n${HELP}`);
    }
  }
  return opts;
}

function assertSafeField(val, label) {
  if (/[\t\r\n\0]/.test(val)) {
    throw new Error(`unsafe control character in ${label}: ${JSON.stringify(val)}`);
  }
  return val;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const variable = generateVariableFormulas(opts.variableCount, opts.seed);
  const formulas = [...FORMULAS, ...variable];

  const articles = opts.articles.map((name) => {
    const preset = ARTICLE_PRESETS[name];
    if (!preset) throw new Error(`unknown article preset: ${name}`);
    const article = generateArticle(preset);
    const source = articleToLatex(article, { includeTitle: opts.includeTitle });
    const exp = articleExpectations(article);
    return { name, source, exp };
  });

  const chunks = [];
  const pushStr = (s) => chunks.push(Buffer.from(s, 'utf8'));
  const pushFramed = (prefix, text) => {
    const buf = Buffer.from(text, 'utf8');
    pushStr(`${prefix}${buf.length}\n`);
    chunks.push(buf);
    pushStr('\n');
  };

  pushStr(
    `BLATEX_CORPUS_V1\tseed=${opts.seed}\tvariable_count=${opts.variableCount}` +
      `\tformulas=${formulas.length}\tarticles=${articles.length}\n`,
  );

  for (const f of formulas) {
    const id = assertSafeField(f.id, 'formula.id');
    const cat = assertSafeField(f.category, 'formula.category');
    const disp = f.display ? 1 : 0;
    pushFramed(`F\t${id}\t${cat}\t${disp}\t`, f.tex);
  }

  for (const a of articles) {
    const name = assertSafeField(a.name, 'article.name');
    const e = a.exp;
    const srcBuf = Buffer.from(a.source, 'utf8');
    pushStr(
      `A\t${name}\t${e.sections}\t${e.subsections}\t${e.paragraphs}\t` +
        `${e.inline}\t${e.display}\t${e.equations}\t${e.titles.length}\t${e.leads.length}\t${srcBuf.length}\n`,
    );
    for (const t of e.titles) pushFramed('T\t', t);
    for (const l of e.leads) pushFramed('L\t', l);
    pushStr(`IT\t${opts.includeTitle ? 1 : 0}\n`);
    if (e.title) pushFramed('DT\t', e.title);
    if (e.author) pushFramed('DA\t', e.author);
    pushStr(`S\t${srcBuf.length}\n`);
    chunks.push(srcBuf);
    pushStr('\n');
  }

  pushStr('END\n');
  const payload = Buffer.concat(chunks);

  if (!opts.out || opts.out === '-') {
    process.stdout.write(payload);
  } else {
    const outPath = path.resolve(process.cwd(), opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, payload);
    if (!opts.quiet) {
      const sha = createHash('sha256').update(payload).digest('hex').slice(0, 16);
      process.stderr.write(
        `Exported ${formulas.length} formulas (${FORMULAS.length} corpus + ${variable.length} variable) ` +
          `and ${articles.length} articles -> ${outPath} (${payload.length} bytes, sha256:${sha})\n`,
      );
    }
  }
}

main();
