#!/usr/bin/env node
/**
 * dev-server.mjs — 零依賴本機靜態開發伺服器（127.0.0.1:8791）
 * 附帶 CSP、nosniff、no-referrer、COOP/COEP 安全標頭，並阻擋路徑遍歷。
 */
import http from 'node:http';
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 8791);

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'none'; object-src 'none'; base-uri 'self';",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.woff2': 'font/woff2',
};

function sendError(res, status, message) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/plain; charset=utf-8',
  });
  res.end(message);
}

function resolveSafePath(urlPath) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(urlPath, `http://${HOST}:${PORT}`).pathname);
  } catch {
    return { error: 400, message: 'Bad Request' };
  }
  if (pathname.includes('\0')) {
    return { error: 400, message: 'Bad Request' };
  }
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let candidate = resolve(ROOT, rel);
  if (candidate !== ROOT && !candidate.startsWith(ROOT + sep)) {
    return { error: 403, message: 'Forbidden' };
  }
  let st;
  try {
    st = statSync(candidate);
    if (st.isDirectory()) {
      candidate = resolve(candidate, 'index.html');
      if (!candidate.startsWith(ROOT + sep)) {
        return { error: 403, message: 'Forbidden' };
      }
      st = statSync(candidate);
    }
    if (!st.isFile()) {
      return { error: 404, message: 'Not Found' };
    }
    const real = realpathSync(candidate);
    if (!real.startsWith(ROOT + sep)) {
      return { error: 403, message: 'Forbidden' };
    }
    return { filePath: real, size: st.size };
  } catch {
    return { error: 404, message: 'Not Found' };
  }
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(res, 405, 'Method Not Allowed');
    return;
  }
  const resolved = resolveSafePath(req.url || '/');
  if (resolved.error) {
    sendError(res, resolved.error, resolved.message);
    return;
  }
  const mime = MIME_TYPES[extname(resolved.filePath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': mime,
    'Content-Length': resolved.size,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(resolved.filePath);
  stream.on('error', () => {
    if (!res.headersSent) sendError(res, 500, 'Internal Server Error');
    else res.destroy();
  });
  stream.pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`[dev-server] listening on http://${HOST}:${PORT} (root: ${ROOT})`);
});
