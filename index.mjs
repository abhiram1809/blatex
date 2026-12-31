import { readFileSync } from 'node:fs';
import { createEngine } from './lib/engine.mjs';

const engine = createEngine(readFileSync(new URL('./dist/blatex.wasm', import.meta.url)));
export const { renderToString, renderDocument, render, renderMathInElement } = engine;
export { ParseError, createEngine } from './lib/engine.mjs';
export { VERSION } from './lib/version.mjs';
export default engine;
