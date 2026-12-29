'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const root = path.join(__dirname, 'frontend', 'dist');
const backend = fs.readFileSync(path.join(__dirname, 'backend-url.txt'), 'utf8').trim().replace(/\/+$/, '');
const port = Number(process.env.TEST_STATIC_PORT || 7111);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
      });
      const headers = {};
      for (const name of ['content-type', 'authorization']) if (req.headers[name]) headers[name] = req.headers[name];
      const response = await fetch(backend + url.pathname + url.search, { method: req.method, headers, body, redirect: 'manual' });
      res.writeHead(response.status, { 'content-type': response.headers.get('content-type') || 'application/json; charset=utf-8' });
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.resolve(root, relative);
    if (!file.startsWith(path.resolve(root) + path.sep)) { res.writeHead(403); res.end(); return; }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('Not found'); return; }
    const contentType = types[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' });
    if (path.extname(file) === '.html') {
      const html = fs.readFileSync(file, 'utf8').replace(/<head([^>]*)>/i, '<head$1><script src="/runtime-config.js"></script><script src="/api-base.js"></script>');
      res.end(html);
    } else fs.createReadStream(file).pipe(res);
  } catch (error) {
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(error.message);
  }
}).listen(port, '127.0.0.1', () => console.log(`Serveur de validation sur http://127.0.0.1:${port}`));
