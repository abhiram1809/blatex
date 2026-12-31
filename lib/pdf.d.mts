export interface PdfMargin {
  top?: string | number;
  right?: string | number;
  bottom?: string | number;
  left?: string | number;
}

export interface PdfPrepareOptions {
  /** Render page numbers via CSS @page margin box (default: true). */
  pageNumbers?: boolean;
  /** Validated paper format override (e.g. "A4", "Letter"). */
  format?: string;
  /** Validated margin override (CSS shorthand string or side object). */
  margin?: string | PdfMargin;
  /** Embed bundled STIX Two Math font when missing (default: true). */
  embedFont?: boolean;
}

export interface PdfRenderOptions extends PdfPrepareOptions {
  /** Respect CSS @page size and margins (default: true). */
  preferCSSPageSize?: boolean;
  /** Print background colors and graphics (default: true). */
  printBackground?: boolean;
  /** Scale factor passed to Chromium page.pdf() (0.1 to 2). */
  scale?: number;
  /** Per-render timeout in milliseconds (default: 30000). */
  timeoutMs?: number;
}

export interface PdfRendererOptions extends PdfRenderOptions {
  /** Explicit Chrome/Chromium executable path. */
  executablePath?: string;
  /** Extra Chromium command-line flags. */
  launchArgs?: string[];
  /** Custom synchronous TeX-to-HTML renderer (defaults to ../index.mjs renderDocument). */
  renderDocument?: (source: string) => string;
  /** Launch browser headless (default: true). */
  headless?: boolean;
  /** Enable Chromium OS sandbox (default: true unless BLATEX_NO_SANDBOX=1). */
  chromiumSandbox?: boolean;
}

export interface PdfBrowserInfo {
  executablePath: string | null;
  browserVersion: string | null;
  playwrightVersion: string | null;
  launchDurationMs: number | null;
  connected: boolean;
  closed: boolean;
}

export interface PdfRenderer {
  ensureLaunched(): Promise<unknown>;
  renderHtmlToPdf(html: string, options?: PdfRenderOptions): Promise<Buffer>;
  renderTexToPdf(source: string, options?: PdfRenderOptions): Promise<Buffer>;
  browserInfo(): PdfBrowserInfo;
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

export class PdfError extends Error {
  code: string;
  constructor(message: string, code?: string, cause?: unknown);
}

export function normalizePageFormat(format?: string | null): string | null;
export function normalizeMargin(
  margin?: string | PdfMargin | null,
): { top?: string; right?: string; bottom?: string; left?: string } | null;
export function normalizeScale(scale?: number | null): number | null;
export function findBrowserExecutable(explicitPath?: string): string | null;
export function assertRenderedHtml(html: string, source?: string): string;
export function isPdfBuffer(value: Uint8Array): boolean;
export function prepareHtmlForPdf(html: string, options?: PdfPrepareOptions): string;
export function createPdfRenderer(options?: PdfRendererOptions): PdfRenderer;
export function renderPdf(source: string, options?: PdfRendererOptions): Promise<Buffer>;
