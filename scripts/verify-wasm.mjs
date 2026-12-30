import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createEngine } from '../lib/engine.mjs';
const module = new WebAssembly.Module(readFileSync(new URL('../build/blatex.wasm', import.meta.url)));
assert.deepEqual(WebAssembly.Module.imports(module), [], 'The renderer must run without host callbacks');
const engine = createEngine(module);
assert.match(engine.renderToString('\\frac12'), /<mfrac><mn>1<\/mn><mn>2<\/mn><\/mfrac>/);
assert.match(engine.renderDocument('Hello $x$.'), /<article>[\s\S]*<math /);
