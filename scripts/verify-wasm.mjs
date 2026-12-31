import { readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createEngine } from '../lib/engine.mjs';

const target = process.argv[2]
  ? path.resolve(process.cwd(), process.argv[2])
  : new URL('../build/blatex.wasm', import.meta.url);
const module = new WebAssembly.Module(readFileSync(target));
assert.deepEqual(WebAssembly.Module.imports(module), [], 'The renderer must run without host callbacks');
const engine = createEngine(module);
assert.match(engine.renderToString('\\frac12'), /<mfrac><mn>1<\/mn><mn>2<\/mn><\/mfrac>/);
assert.match(engine.renderDocument('Hello $x$.'), /<article>[\s\S]*<math /);
