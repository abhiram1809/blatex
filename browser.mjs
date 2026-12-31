import { createEngine } from './lib/engine.mjs';
export { ParseError, createEngine } from './lib/engine.mjs';
export { VERSION } from './lib/version.mjs';

export async function load(url = new URL('./dist/blatex.wasm', import.meta.url)) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Could not load Blood WebAssembly (HTTP ' + response.status + ')');
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  const module = contentType === 'application/wasm' && typeof WebAssembly.compileStreaming === 'function'
    ? await WebAssembly.compileStreaming(response)
    : await WebAssembly.compile(await response.arrayBuffer());
  return createEngine(module);
}

export function renderMathInElement(root, options) {
  const engine = options?.engine;
  if (typeof engine?.renderMathInElement !== 'function') {
    throw new TypeError('Pass { engine } from load() or call engine.renderMathInElement(root, options)');
  }
  return engine.renderMathInElement(root, options);
}

export default load;
