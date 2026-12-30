export type MacroMap = Readonly<Record<string, string>>;

export interface RenderOptions {
  /** Render in display mode (`display="block"`). Default: `false`. */
  displayMode?: boolean;
  /** Throw a `ParseError` on invalid TeX instead of returning `<merror>`. Default: `true`. */
  throwOnError?: boolean;
  /** Optional map of macro names (e.g. `"\\R"`) to TeX replacement strings. */
  macros?: MacroMap | null;
}

export interface MathDelimiter {
  /** Opening delimiter string (e.g. `"$$"`, `"\\["`, `"$"`, `"\\("`). */
  left: string;
  /** Closing delimiter string (e.g. `"$$"`, `"\\]"`, `"$"`, `"\\)"`). */
  right: string;
  /** Render expressions inside this delimiter pair in display mode. */
  display: boolean;
}

export interface RenderMathInElementOptions {
  /** Delimiter pairs to match. Defaults to `$$`, `\\[`, `$`, and `\\(`. */
  delimiters?: readonly MathDelimiter[];
  /** Element tag names whose subtrees are skipped (case-insensitive). */
  ignoredTags?: Iterable<string>;
  /** CSS class names whose subtrees are skipped. */
  ignoredClasses?: Iterable<string>;
  /** Throw on the first `ParseError` instead of inserting `<merror>`. Default: `false`. */
  throwOnError?: boolean;
  /** Optional callback invoked when a delimited expression fails to parse. */
  errorCallback?: (error: ParseError, tex: string, displayMode: boolean) => void;
  /** Optional map of macro names (e.g. `"\\R"`) to TeX replacement strings. */
  macros?: MacroMap | null;
}

export interface ParseErrorOptions {
  /** Set to `true` when `offset` may not map cleanly to the original source. */
  approximate?: boolean;
}

export class ParseError extends SyntaxError {
  readonly name: 'ParseError';
  /** UTF-8 byte offset in the original source, bounded and aligned to a scalar boundary. */
  readonly offset: number;
  /** UTF-16 code unit offset in the original source, bounded to `[0, source.length]`. */
  readonly position: number;
  /** 1-based line number. */
  readonly line: number;
  /** 1-based Unicode code point column number. */
  readonly column: number;
  /** True when the reported location came from macro-expanded text, was clamped, or snapped. */
  readonly approximate: boolean;
  constructor(message: string, source: string, offset?: number, options?: ParseErrorOptions);
}

export interface BlatexEngine {
  renderToString(source: string, options?: RenderOptions): string;
  renderDocument(source: string): string;
  render(source: string, element: Element, options?: RenderOptions): void;
  renderMathInElement(root: Element | Document | DocumentFragment, options?: RenderMathInElementOptions): void;
}

export function createEngine(module: WebAssembly.Module | BufferSource): BlatexEngine;
