import { parentPort } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { renderToString, renderDocument } from '../index.mjs';

parentPort.on('message', ({ id, tex, mode }) => {
  const start = performance.now();
  try {
    const output =
      mode === 'article'
        ? renderDocument(tex)
        : renderToString(tex, { displayMode: mode === 'display' });
    parentPort.postMessage({
      id,
      ok: true,
      output,
      durationMs: performance.now() - start,
    });
  } catch (err) {
    const durationMs = performance.now() - start;
    const message =
      err && typeof err.message === 'string' && err.message.length > 0
        ? err.message
        : 'Render failed.';
    const hasOffset =
      err && typeof err.offset === 'number' && Number.isFinite(err.offset) && err.offset >= 0;
    parentPort.postMessage({
      id,
      ok: false,
      durationMs,
      error: {
        message,
        offset: hasOffset ? Math.floor(err.offset) : null,
      },
    });
  }
});
