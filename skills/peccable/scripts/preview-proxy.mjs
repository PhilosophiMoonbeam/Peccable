import http from 'node:http';
import { Transform, pipeline } from 'node:stream';

const MAX_HEADER_BYTES = 16 * 1024;
const MAX_REQUESTS = 256;
const MAX_ACTIVE = 16;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const HOP_BY_HOP = [
  'connection', 'proxy-connection', 'keep-alive', 'proxy-authenticate',
  'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade',
];
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function end(res, status) {
  if (res.destroyed) return;
  if (res.headersSent) {
    res.destroy();
  } else {
    res.writeHead(status, { connection: 'close', 'content-length': '0' });
    res.end();
  }
}

function stripHeaders(headers) {
  const copy = { ...headers };
  for (const value of [headers.connection, headers['proxy-connection']]) {
    for (const token of (value ?? '').split(',')) delete copy[token.trim().toLowerCase()];
  }
  for (const key of HOP_BY_HOP) delete copy[key];
  return copy;
}

function exactTarget(raw, origin) {
  // With HTTP proxying Chromium sends absolute-form, not origin-form. Refuse
  // URL spellings that could disagree with the browser or origin server.
  if (typeof raw !== 'string' || !raw.startsWith(`${origin}/`) || /[\\#\x00-\x20\x7f]/.test(raw)) return null;
  const parsed = URL.parse(raw);
  if (!parsed || parsed.origin !== origin || parsed.href !== raw || parsed.pathname.startsWith('//')) return null;
  return parsed;
}

function safeRedirect(location, target) {
  if (typeof location !== 'string' || !location ||
      /[\\\x00-\x20\x7f]/.test(location) || location.startsWith('//')) return false;
  // Reject ambiguous scheme-relative spellings and even empty userinfo.
  if (/^[a-z][a-z\d+.-]*:/i.test(location) &&
      (!/^http:\/\/[^/]/i.test(location) || /^http:\/\/[^/?#]*@/i.test(location))) return false;
  const next = URL.parse(location, target);
  return next?.origin === target.origin && !next.username && !next.password && !next.pathname.startsWith('//');
}

// A null origin is the browser's deny-all default. Only a case's own context
// gets a different endpoint. This scopes proxied HTTP, not OS-level networking.
export async function startPreviewProxy(origin, { signal, timeoutMs = 15_000 } = {}) {
  signal?.throwIfAborted();
  const base = origin === null ? null : new URL(origin);
  const host = base?.hostname === 'localhost' ? '127.0.0.1' : base?.hostname.replace(/^\[|\]$/g, '');
  const agent = base && new http.Agent({ keepAlive: true, maxSockets: MAX_ACTIVE, maxFreeSockets: 4 });
  const sockets = new Set();
  let blockedRequests = 0;
  let requests = 0;
  let active = 0;
  let totalBytes = 0;
  let closing;

  function deny(res) {
    blockedRequests += 1;
    end(res, 403);
  }

  const server = http.createServer({
    maxHeaderSize: MAX_HEADER_BYTES,
    headersTimeout: 2_000,
    requestTimeout: Math.max(2_000, timeoutMs),
    connectionsCheckingInterval: 500,
    keepAliveTimeout: 1_000,
    joinDuplicateHeaders: true,
  }, (req, res) => {
    requests += 1;
    const target = base && exactTarget(req.url, origin);
    if (closing || !target || requests > MAX_REQUESTS || active >= MAX_ACTIVE ||
        totalBytes >= MAX_TOTAL_BYTES || (req.method !== 'GET' && req.method !== 'HEAD') ||
        req.headers.expect !== undefined || req.headers.upgrade !== undefined ||
        req.headers['transfer-encoding'] !== undefined ||
        (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')) {
      deny(res);
      return;
    }

    active += 1;
    const headers = stripHeaders(req.headers);
    delete headers['content-length'];
    headers.host = base.host;
    const upstream = http.request({
      host,
      port: base.port || 80,
      method: req.method,
      path: req.url.slice(origin.length),
      headers,
      agent,
      maxHeaderSize: MAX_HEADER_BYTES,
      joinDuplicateHeaders: true,
    });
    const timer = setTimeout(() => {
      blockedRequests += 1;
      end(res, 504);
      upstream.destroy();
    }, timeoutMs);
    res.once('close', () => {
      clearTimeout(timer);
      active -= 1;
      if (!res.writableFinished) upstream.destroy();
    });
    upstream.on('error', () => end(res, 502));
    upstream.on('upgrade', (_response, socket) => {
      socket.destroy();
      deny(res);
    });
    upstream.on('response', (response) => {
      const status = response.statusCode;
      const headers = stripHeaders(response.headers);
      delete headers['alt-svc'];
      const hasBody = req.method !== 'HEAD' && status !== 204 && status !== 304;
      const length = Number(headers['content-length'] ?? 0);
      if (status < 200 || (REDIRECTS.has(status) && !safeRedirect(headers.location, target)) ||
          (hasBody && length > Math.min(MAX_RESPONSE_BYTES, MAX_TOTAL_BYTES - totalBytes))) {
        response.destroy();
        deny(res);
        return;
      }

      res.writeHead(status, headers);
      let responseBytes = 0;
      pipeline(response, new Transform({
        transform(chunk, _encoding, callback) {
          responseBytes += chunk.length;
          if (responseBytes > MAX_RESPONSE_BYTES || totalBytes + chunk.length > MAX_TOTAL_BYTES) {
            blockedRequests += 1;
            callback(new Error('Preview response budget exceeded.'));
          } else {
            totalBytes += chunk.length;
            callback(null, chunk);
          }
        },
      }), res, (error) => {
        // pipeline tears down the streams on truncation or a budget failure.
        if (error) upstream.destroy();
      });
    });
    upstream.end();
  });
  // Keep all headers within the byte limit: truncation could hide a body,
  // upgrade, or a hop-by-hop connection token.
  server.maxHeadersCount = 0;
  server.maxConnections = MAX_ACTIVE * 2;
  server.on('checkContinue', (_req, res) => deny(res));
  server.on('checkExpectation', (_req, res) => deny(res));
  function rejectSocket(_request, socket) {
    if (!socket.destroyed) {
      blockedRequests += 1;
      socket.destroy();
    }
  }
  server.on('connect', rejectSocket);
  server.on('upgrade', rejectSocket);
  server.on('clientError', rejectSocket);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  function close() {
    if (!closing) {
      signal?.removeEventListener('abort', close);
      closing = new Promise((resolve) => server.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      agent?.destroy();
    }
    return closing;
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  signal?.addEventListener('abort', close, { once: true });
  if (signal?.aborted) {
    await close();
    signal.throwIfAborted();
  }
  return {
    server: `http://127.0.0.1:${server.address().port}`,
    get blockedRequests() { return blockedRequests; },
    close,
  };
}
