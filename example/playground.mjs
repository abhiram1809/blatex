import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const EXAMPLE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(EXAMPLE_DIR, '..');
const RENDER_WORKER_URL = new URL('./render-worker.mjs', import.meta.url);

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 4173;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_URL_LENGTH = 2048;
const MAX_RENDER_WORKERS = 2;
const MAX_RENDER_QUEUE = 8;
const RENDER_TIMEOUT_MS = 5_000;

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const STATIC_FILES = new Map([
  ['/', { file: path.join(EXAMPLE_DIR, 'index.html'), contentType: 'text/html; charset=utf-8', cspKind: 'html' }],
  ['/index.html', { file: path.join(EXAMPLE_DIR, 'index.html'), contentType: 'text/html; charset=utf-8', cspKind: 'html' }],
  ['/styles.css', { file: path.join(EXAMPLE_DIR, 'styles.css'), contentType: 'text/css; charset=utf-8' }],
  ['/app.js', { file: path.join(EXAMPLE_DIR, 'app.js'), contentType: 'text/javascript; charset=utf-8' }],
  ['/worker.js', { file: path.join(EXAMPLE_DIR, 'worker.js'), contentType: 'text/javascript; charset=utf-8', cspKind: 'worker' }],
  ['/article.tex', { file: path.join(EXAMPLE_DIR, 'article.tex'), contentType: 'text/plain; charset=utf-8' }],
  ['/favicon.svg', { file: path.join(EXAMPLE_DIR, 'favicon.svg'), contentType: 'image/svg+xml; charset=utf-8' }],
  ['/browser.mjs', { file: path.join(ROOT_DIR, 'browser.mjs'), contentType: 'text/javascript; charset=utf-8' }],
  ['/lib/engine.mjs', { file: path.join(ROOT_DIR, 'lib', 'engine.mjs'), contentType: 'text/javascript; charset=utf-8' }],
  ['/lib/version.mjs', { file: path.join(ROOT_DIR, 'lib', 'version.mjs'), contentType: 'text/javascript; charset=utf-8' }],
  ['/dist/blatex.wasm', { file: path.join(ROOT_DIR, 'dist', 'blatex.wasm'), contentType: 'application/wasm' }],
  ['/bench/corpus.mjs', { file: path.join(ROOT_DIR, 'bench', 'corpus.mjs'), contentType: 'text/javascript; charset=utf-8' }],
  ['/vendor/katex.mjs', { file: path.join(ROOT_DIR, 'node_modules', 'katex', 'dist', 'katex.mjs'), contentType: 'text/javascript; charset=utf-8' }],
  [
    '/assets/stix-two-math.woff2',
    {
      file: path.join(ROOT_DIR, 'assets', 'stix-two-math.woff2'),
      fallbackFile: path.join(ROOT_DIR, 'tmp', 'qa', 'stix', 'package', 'files', 'stix-two-math-math-400-normal.woff2'),
      contentType: 'font/woff2',
    },
  ],
  [
    '/assets/OFL.txt',
    {
      file: path.join(ROOT_DIR, 'assets', 'OFL.txt'),
      fallbackFile: path.join(ROOT_DIR, 'tmp', 'qa', 'stix', 'package', 'LICENSE'),
      contentType: 'text/plain; charset=utf-8',
    },
  ],
]);

function validateDocumentOutput(source, output) {
  if (typeof output !== 'string' || !output.trim()) {
    return { ok: false, message: 'renderDocument() returned empty output.' };
  }
  const trimmedOut = output.trim();
  const trimmedSrc = typeof source === 'string' ? source.trim() : '';
  if (trimmedSrc.length > 0 && trimmedOut === trimmedSrc) {
    return {
      ok: false,
      message: 'renderDocument() echoed raw LaTeX source instead of compiled HTML.',
    };
  }
  if (/^\\(?:documentclass|begin\{document\}|section\*?\{|title\{)/i.test(trimmedOut)) {
    return { ok: false, message: 'renderDocument() returned raw LaTeX instead of compiled HTML.' };
  }
  const hasHtml = /<!doctype\s+html\b|<html[\s>]/i.test(trimmedOut);
  const hasBody = /<body[\s>]|<article[\s>]/i.test(trimmedOut);
  if (!hasHtml || !hasBody) {
    return { ok: false, message: 'renderDocument() did not return a valid HTML document.' };
  }
  return { ok: true };
}

const VALID_MODES = new Set(['inline', 'display', 'article']);

// Parent CSP keeps script-src strictly 'self' plus 'wasm-unsafe-eval' for WebAssembly
// compilation (no 'unsafe-inline', no JS 'unsafe-eval').
// style-src allows 'unsafe-inline' so the sandboxed article <iframe srcdoc> can apply
// the self-contained <style> block returned by renderDocument() (browsers inherit parent
// CSP into srcdoc frames). index.html itself contains zero inline styles or scripts.
const HTML_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "frame-src 'self' blob:",
  "child-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const WORKER_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
].join('; ');

const STRICT_CSP = "default-src 'none'; frame-ancestors 'none'";

function normalizeBindHost(rawHost) {
  const value = String(rawHost || DEFAULT_HOST).trim().toLowerCase();
  if (!ALLOWED_LOOPBACK_HOSTS.has(value)) {
    throw new Error(
      `Refusing to bind non-loopback host "${rawHost}". Allowed values: 127.0.0.1, ::1, localhost.`,
    );
  }
  return value === '[::1]' ? '::1' : value;
}

function parsePort(rawPort) {
  if (rawPort === undefined || rawPort === '') return DEFAULT_PORT;
  const text = String(rawPort).trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`Invalid port "${rawPort}". Expected an integer from 0 to 65535.`);
  }
  const port = Number(text);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port "${rawPort}". Expected an integer from 0 to 65535.`);
  }
  return port;
}

function parseCliArgs(argv) {
  let host = process.env.HOST || DEFAULT_HOST;
  let port = process.env.PORT;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--host' && i + 1 < argv.length) {
      host = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
    } else if (arg === '--port' && i + 1 < argv.length) {
      port = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--port=')) {
      port = arg.slice('--port='.length);
    } else if (arg === '--help' || arg === '-h') {
      return { help: true, host, port };
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { help: false, host: normalizeBindHost(host), port: parsePort(port) };
}

function setSecurityHeaders(res, { cspKind = 'strict' } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
  const csp = cspKind === 'html' ? HTML_CSP : cspKind === 'worker' ? WORKER_CSP : STRICT_CSP;
  res.setHeader('Content-Security-Policy', csp);
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  setSecurityHeaders(res);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(body.length));
  for (const [key, value] of Object.entries(extraHeaders)) {
    res.setHeader(key, value);
  }
  res.end(body);
}

function sendTextError(res, statusCode, message, extraHeaders = {}) {
  sendJson(res, statusCode, { ok: false, error: { message } }, extraHeaders);
}

function parseAllowedHostHeader(hostHeader, boundPort) {
  if (typeof hostHeader !== 'string' || hostHeader.length === 0) return null;
  if (/[\s@\\/?#]/.test(hostHeader)) return null;

  let parsed;
  try {
    parsed = new URL(`http://${hostHeader}`);
  } catch {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '[::1]') {
    return null;
  }

  const effectivePort = parsed.port === '' ? 80 : Number(parsed.port);
  if (effectivePort !== boundPort) return null;

  return parsed.host.toLowerCase();
}

function validateSameOriginPost(req, expectedHost) {
  const secFetchSite = req.headers['sec-fetch-site'];
  if (secFetchSite !== undefined) {
    const value = String(secFetchSite).trim().toLowerCase();
    if (value !== 'same-origin') {
      return { ok: false, status: 403, message: 'Cross-site POST requests are forbidden.' };
    }
  }

  const origin = req.headers.origin;
  if (origin !== undefined) {
    let originUrl;
    try {
      originUrl = new URL(String(origin));
    } catch {
      return { ok: false, status: 403, message: 'Invalid Origin header.' };
    }
    if (originUrl.protocol !== 'http:' || originUrl.host.toLowerCase() !== expectedHost) {
      return { ok: false, status: 403, message: 'Cross-origin POST requests are forbidden.' };
    }
  }

  const referer = req.headers.referer;
  if (referer !== undefined) {
    let refererUrl;
    try {
      refererUrl = new URL(String(referer));
    } catch {
      return { ok: false, status: 403, message: 'Invalid Referer header.' };
    }
    if (refererUrl.protocol !== 'http:' || refererUrl.host.toLowerCase() !== expectedHost) {
      return { ok: false, status: 403, message: 'Cross-origin Referer is forbidden.' };
    }
  }

  const contentType = req.headers['content-type'];
  const mediaType = typeof contentType === 'string'
    ? contentType.split(';', 1)[0].trim().toLowerCase()
    : '';
  if (mediaType !== 'application/json') {
    return {
      ok: false,
      status: 415,
      message: 'Content-Type must be application/json.',
    };
  }

  return { ok: true };
}

class PayloadTooLargeError extends Error {
  constructor() {
    super(`Request body exceeds ${MAX_BODY_BYTES} bytes.`);
    this.name = 'PayloadTooLargeError';
  }
}

function readBoundedBody(req, limitBytes) {
  const declared = req.headers['content-length'];
  if (declared !== undefined) {
    const raw = String(declared).trim();
    if (!/^\d+$/.test(raw)) {
      return Promise.reject(Object.assign(new Error('Invalid Content-Length header.'), { status: 400 }));
    }
    if (Number(raw) > limitBytes) {
      return Promise.reject(new PayloadTooLargeError());
    }
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > limitBytes) {
        fail(new PayloadTooLargeError());
        req.pause();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });

    req.on('error', (err) => fail(err));
    req.on('aborted', () => fail(Object.assign(new Error('Request aborted.'), { status: 400 })));
  });
}

function utf8OffsetToPosition(source, byteOffset) {
  const buf = Buffer.from(source, 'utf8');
  let clamped = Math.min(Math.max(0, Math.floor(byteOffset)), buf.length);

  // If the offset lands inside a multi-byte UTF-8 sequence, step back to the lead byte.
  while (clamped > 0 && clamped < buf.length && (buf[clamped] & 0xc0) === 0x80) {
    clamped -= 1;
  }

  const prefix = buf.subarray(0, clamped).toString('utf8');
  const lines = prefix.split('\n');
  const line = lines.length;
  const column = Array.from(lines[lines.length - 1]).length + 1;

  return {
    clampedByteOffset: clamped,
    charOffset: prefix.length,
    line,
    column,
  };
}

class RenderQueueSaturatedError extends Error {
  constructor() {
    super('Render queue is saturated; please retry shortly.');
    this.name = 'RenderQueueSaturatedError';
  }
}

class RenderTimeoutError extends Error {
  constructor() {
    super(`Render exceeded ${RENDER_TIMEOUT_MS}ms timeout.`);
    this.name = 'RenderTimeoutError';
  }
}

function createRenderPool({
  maxWorkers = MAX_RENDER_WORKERS,
  maxQueue = MAX_RENDER_QUEUE,
  timeoutMs = RENDER_TIMEOUT_MS,
} = {}) {
  const idle = [];
  const allWorkers = new Set();
  const queue = [];
  let activeCount = 0;
  let nextJobId = 0;
  let closed = false;

  function spawnWorker() {
    const worker = new Worker(RENDER_WORKER_URL, { execArgv: [] });
    worker.unref();
    allWorkers.add(worker);
    worker.on('error', () => {
      // Prevent uncaught EventEmitter errors when an idle worker crashes;
      // active jobs attach their own error handler to reject their promise.
      const idx = idle.indexOf(worker);
      if (idx !== -1) idle.splice(idx, 1);
      allWorkers.delete(worker);
    });
    worker.once('exit', () => {
      allWorkers.delete(worker);
      const idx = idle.indexOf(worker);
      if (idx !== -1) idle.splice(idx, 1);
    });
    return worker;
  }

  function runOnWorker(worker, job) {
    activeCount += 1;
    worker.ref();
    let settled = false;

    const cleanup = () => {
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
      clearTimeout(timer);
    };

    const finish = (fn, value, healthy) => {
      if (settled) return;
      settled = true;
      cleanup();
      activeCount -= 1;
      if (healthy && !closed) {
        worker.unref();
        idle.push(worker);
      } else {
        worker.terminate().catch(() => {});
      }
      fn(value);
      drain();
    };

    const onMessage = (msg) => {
      if (!msg || msg.id !== job.id) return;
      finish(job.resolve, msg, true);
    };

    const onError = (err) => {
      finish(job.reject, err, false);
    };

    const onExit = (code) => {
      finish(job.reject, new Error(`Render worker exited unexpectedly (code ${code}).`), false);
    };

    const timer = setTimeout(() => {
      finish(job.reject, new RenderTimeoutError(), false);
    }, timeoutMs);
    timer.unref();

    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
    worker.postMessage({ id: job.id, tex: job.tex, mode: job.mode });
  }

  function drain() {
    if (closed) return;
    while (queue.length > 0 && activeCount < maxWorkers) {
      const worker = idle.pop() || spawnWorker();
      const job = queue.shift();
      runOnWorker(worker, job);
    }
  }

  function render(tex, mode) {
    if (closed) {
      return Promise.reject(new Error('Server is shutting down.'));
    }
    if (activeCount >= maxWorkers && queue.length >= maxQueue) {
      return Promise.reject(new RenderQueueSaturatedError());
    }
    const id = ++nextJobId;
    return new Promise((resolve, reject) => {
      queue.push({ id, tex, mode, resolve, reject });
      drain();
    });
  }

  function close() {
    closed = true;
    while (queue.length > 0) {
      const job = queue.shift();
      job.reject(new Error('Server is shutting down.'));
    }
    for (const worker of allWorkers) {
      worker.terminate().catch(() => {});
    }
    allWorkers.clear();
    idle.length = 0;
  }

  return { render, close };
}

async function handleRender(res, bodyBuffer, renderPool) {
  let payload;
  try {
    payload = JSON.parse(bodyBuffer.toString('utf8'));
  } catch {
    sendTextError(res, 400, 'Invalid JSON request body.');
    return;
  }

  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    sendTextError(res, 400, 'Request body must be a JSON object.');
    return;
  }

  const mode = Object.hasOwn(payload, 'mode') ? payload.mode : 'display';
  const tex = Object.hasOwn(payload, 'tex') ? payload.tex : undefined;

  if (typeof mode !== 'string' || !VALID_MODES.has(mode)) {
    sendTextError(res, 400, 'Mode must be "inline", "display", or "article".');
    return;
  }

  if (typeof tex !== 'string') {
    sendTextError(res, 400, 'Field "tex" must be a string.');
    return;
  }

  let result;
  try {
    result = await renderPool.render(tex, mode);
  } catch (err) {
    if (err instanceof RenderQueueSaturatedError) {
      sendTextError(res, 503, err.message, { 'Retry-After': '1' });
      return;
    }
    if (err instanceof RenderTimeoutError) {
      sendTextError(res, 504, err.message);
      return;
    }
    sendTextError(res, 500, 'Render worker failed.');
    return;
  }

  const durationMs = result.durationMs;
  if (!result.ok) {
    const message = result.error?.message || 'Render failed.';
    const offset = result.error?.offset;
    if (typeof offset === 'number' && Number.isFinite(offset) && offset >= 0) {
      const byteOffset = Math.floor(offset);
      const pos = utf8OffsetToPosition(tex, byteOffset);
      sendJson(res, 422, {
        ok: false,
        mode,
        error: {
          message,
          offset: byteOffset,
          charOffset: pos.charOffset,
          line: pos.line,
          column: pos.column,
        },
        durationMs,
      });
      return;
    }

    sendJson(res, 500, {
      ok: false,
      mode,
      error: {
        message,
        offset: null,
      },
      durationMs,
    });
    return;
  }

  const output = result.output;
  if (typeof output !== 'string') {
    sendJson(res, 500, {
      ok: false,
      mode,
      error: { message: 'Engine returned a non-string result.', offset: null },
      durationMs,
    });
    return;
  }

  if (mode === 'article') {
    const docCheck = validateDocumentOutput(tex, output);
    if (!docCheck.ok) {
      sendJson(res, 501, {
        ok: false,
        mode,
        error: { message: docCheck.message, offset: null },
        durationMs,
      });
      return;
    }
  }

  sendJson(res, 200, {
    ok: true,
    mode,
    output,
    bytes: Buffer.byteLength(output, 'utf8'),
    durationMs,
  });
}

async function readAllowedFile(filePath) {
  const targetPath = path.resolve(filePath);
  const rel = path.relative(ROOT_DIR, targetPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  try {
    return await fs.readFile(targetPath);
  } catch {
    return null;
  }
}

async function serveStatic(req, res, entry) {
  let content = await readAllowedFile(entry.file);
  if (content === null && entry.fallbackFile) {
    content = await readAllowedFile(entry.fallbackFile);
  }
  if (content === null) {
    sendTextError(res, 404, 'Not found.');
    return;
  }

  setSecurityHeaders(res, { cspKind: entry.cspKind || 'strict' });
  res.statusCode = 200;
  res.setHeader('Content-Type', entry.contentType);
  res.setHeader('Content-Length', String(content.length));
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(content);
}

export function createPlaygroundServer() {
  const renderPool = createRenderPool();
  const server = http.createServer(async (req, res) => {
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        sendTextError(res, 500, 'Server address unavailable.');
        return;
      }

      const expectedHost = parseAllowedHostHeader(req.headers.host, addr.port);
      if (!expectedHost) {
        sendTextError(res, 403, 'Invalid Host header.');
        return;
      }

      const rawUrl = req.url || '/';
      if (rawUrl.length > MAX_URL_LENGTH) {
        sendTextError(res, 414, 'Request URI too long.');
        return;
      }

      let url;
      try {
        url = new URL(rawUrl, `http://${expectedHost}`);
      } catch {
        sendTextError(res, 400, 'Malformed request URL.');
        return;
      }

      const pathname = url.pathname;
      const method = req.method || 'GET';

      if (pathname === '/api/health') {
        if (method !== 'GET' && method !== 'HEAD') {
          sendTextError(res, 405, 'Method not allowed.', { Allow: 'GET, HEAD' });
          return;
        }
        const payload = { ok: true, service: 'blatex-playground' };
        if (method === 'HEAD') {
          const body = Buffer.from(JSON.stringify(payload), 'utf8');
          setSecurityHeaders(res);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Length', String(body.length));
          res.end();
          return;
        }
        sendJson(res, 200, payload);
        return;
      }

      if (pathname === '/api/render') {
        if (method !== 'POST') {
          sendTextError(res, 405, 'Method not allowed.', { Allow: 'POST' });
          return;
        }

        const originCheck = validateSameOriginPost(req, expectedHost);
        if (!originCheck.ok) {
          sendTextError(res, originCheck.status, originCheck.message);
          return;
        }

        let bodyBuffer;
        try {
          bodyBuffer = await readBoundedBody(req, MAX_BODY_BYTES);
        } catch (err) {
          if (err instanceof PayloadTooLargeError) {
            res.setHeader('Connection', 'close');
            sendTextError(res, 413, err.message);
            res.once('finish', () => req.destroy());
            return;
          }
          sendTextError(res, err?.status || 400, err?.message || 'Unable to read request body.');
          return;
        }

        await handleRender(res, bodyBuffer, renderPool);
        return;
      }

      const staticEntry = STATIC_FILES.get(pathname);
      if (staticEntry) {
        if (method !== 'GET' && method !== 'HEAD') {
          sendTextError(res, 405, 'Method not allowed.', { Allow: 'GET, HEAD' });
          return;
        }
        await serveStatic(req, res, staticEntry);
        return;
      }

      sendTextError(res, 404, 'Not found.');
    } catch {
      if (!res.headersSent) {
        sendTextError(res, 500, 'Unexpected server error.');
      } else {
        res.destroy();
      }
    }
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 64;
  server.on('close', () => renderPool.close());

  return server;
}

async function main() {
  let config;
  try {
    config = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }

  if (config.help) {
    process.stdout.write(
      'Usage: node example/playground.mjs [--host 127.0.0.1|::1|localhost] [--port 4173]\n' +
      'Environment: HOST (loopback only), PORT (0-65535)\n',
    );
    return;
  }

  const server = createPlaygroundServer();

  server.on('error', (err) => {
    process.stderr.write(`Failed to start server: ${err.message}\n`);
    process.exit(1);
  });

  await new Promise((resolve) => {
    server.listen(config.port, config.host, resolve);
  });

  const addr = server.address();
  const displayHost = addr.address.includes(':') ? `[${addr.address}]` : addr.address;
  process.stdout.write(`blatex playground listening at http://${displayHost}:${addr.port}/\n`);

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 2000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isDirectRun = Boolean(
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url),
);

if (isDirectRun) {
  main();
}
