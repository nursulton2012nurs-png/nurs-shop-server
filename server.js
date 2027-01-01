/**
 * Firestorm Battle Royale - local development / play server.
 * Zero dependencies. Usage:  node server.js [port]
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.argv[2] || process.env.PORT || 8080);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};

function safeJoin(root, urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  const target = path.normalize(path.join(root, decoded));
  // Block traversal outside the project root.
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  return target;
}

async function resolveFile(target) {
  try {
    const st = await fsp.stat(target);
    if (st.isDirectory()) {
      const idx = path.join(target, 'index.html');
      const ist = await fsp.stat(idx).catch(() => null);
      if (ist && ist.isFile()) return { file: idx, size: ist.size, mtime: ist.mtimeMs };
      return null;
    }
    return { file: target, size: st.size, mtime: st.mtimeMs };
  } catch {
    return null;
  }
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Allow': 'GET, HEAD', 'Content-Type': 'text/plain' });
      return res.end('Method Not Allowed');
    }
    const target = safeJoin(ROOT, req.url === '/' ? '/index.html' : req.url);
    if (!target) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      return res.end('Forbidden');
    }
    const found = await resolveFile(target);
    if (!found) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found: ' + req.url);
    }
    const ext = path.extname(found.file).toLowerCase();
    const etag = `W/"${found.size}-${Math.round(found.mtime)}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      return res.end();
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': found.size,
      'ETag': etag,
      'Cache-Control': 'no-cache',
      // Needed by some browsers for high-resolution timers / future SharedArrayBuffer use.
      'Cross-Origin-Opener-Policy': 'same-origin'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(found.file).on('error', () => res.end()).pipe(res);
  } catch (err) {
    console.error('[error]', err);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Internal Server Error');
  } finally {
    if (process.env.VERBOSE) console.log(req.method, req.url, Date.now() - started + 'ms');
  }
});

function localIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} is already in use. Try:  node server.js ${PORT + 1}\n`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, () => {
  const line = '='.repeat(52);
  console.log('\n' + line);
  console.log('  FIRESTORM  //  Battle Royale  -  server running');
  console.log(line);
  console.log(`  Local:    http://localhost:${PORT}/`);
  for (const ip of localIPs()) console.log(`  Network:  http://${ip}:${PORT}/   (phone / LAN)`);
  console.log(line);
  console.log('  Press Ctrl+C to stop.\n');
});
