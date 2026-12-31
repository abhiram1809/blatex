export type {
  BlatexEngine,
  MacroMap,
  MathDelimiter,
  ParseErrorOptions,
  RenderMathInElementOptions,
  RenderOptions,
} from './lib/engine.mjs';
export { ParseError, createEngine } from './lib/engine.mjs';
export { VERSION } from './lib/version.mjs';

import type {
  BlatexEngine,
  RenderMathInElementOptions,
} from './lib/engine.mjs';

export interface BrowserRenderMathInElementOptions extends RenderMathInElementOptions {
  /** Engine instance returned by `load()` or `createEngine()`. */
  engine: BlatexEngine;
}

export function load(url?: string | URL): Promise<BlatexEngine>;
export function renderMathInElement(
  root: Element | Document | DocumentFragment,
  options: BrowserRenderMathInElementOptions,
): void;

export default load;
