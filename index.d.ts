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
  RenderOptions,
} from './lib/engine.mjs';

export function renderToString(source: string, options?: RenderOptions): string;
export function renderDocument(source: string): string;
export function render(source: string, element: Element, options?: RenderOptions): void;
export function renderMathInElement(
  root: Element | Document | DocumentFragment,
  options?: RenderMathInElementOptions,
): void;

declare const engine: BlatexEngine;
export default engine;
