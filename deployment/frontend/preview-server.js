'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const value = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : ''; };
const host = value('--host') || process.env.HOST || '127.0.0.1';
const port = Number(value('--port') || process.env.PORT || 7100);
const root = path.join(__dirname, 'dist');
const apiTarget = new URL('https://3oldpput6j5ns.kimi.place');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.pdf': 'application/pdf' };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    const headers = { ...req.headers, host: apiTarget.host, origin: 'https://sfwoy3gc7xxme.kimi.page', referer: 'https://sfwoy3gc7xxme.kimi.page/' };
    const proxy = https.request({ protocol: apiTarget.protocol, hostname: apiTarget.hostname, port: apiTarget.port || 443, method: req.method, path: url.pathname + url.search, headers }, upstream => {
      res.writeHead(upstream.statusCode || 502, upstream.headers);
      upstream.pipe(res);
    });
    proxy.on('error', error => { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: error.message })); });
    req.pipe(proxy);
    return;
  }
  if (url.pathname === '/runtime-config.js') {
    res.writeHead(200, { 'content-type': types['.js'], 'cache-control': 'no-store' });
    res.end('window.__RELOOKING_API_BASE__ = "";');
    return;
  }
  const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.resolve(root, '.' + relative);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); res.end('Not found'); return;
  }
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
server.listen(port, host, () => console.log(`Relooking preview: http://${host}:${port}`));
