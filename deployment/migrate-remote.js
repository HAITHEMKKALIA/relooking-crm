'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

(async () => {
  const baseUrl = fs.readFileSync(path.join(__dirname, 'backend-url.txt'), 'utf8').trim().replace(/\/+$/, '');
  if (!baseUrl.startsWith('https://')) throw new Error('Une URL backend HTTPS est requise');
  const dryRun = process.argv.includes('--dry-run');
  const route = '/api/migration/import' + (dryRun ? '?dryRun=1' : '');
  const snapshot = JSON.parse(fs.readFileSync(path.join(__dirname, 'managed-export.json'), 'utf8'));
  const body = JSON.stringify(snapshot);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomBytes(32).toString('hex');
  const bodyHash = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
  const message = `POST\n${route}\n${timestamp}\n${nonce}\n${bodyHash}`;
  const privateKey = fs.readFileSync(path.join(__dirname, 'migration-private.pem'), 'utf8');
  const signature = crypto.sign('RSA-SHA256', Buffer.from(message, 'utf8'), privateKey).toString('base64');

  const response = await fetch(baseUrl + route, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Migration-Timestamp': timestamp,
      'X-Migration-Nonce': nonce,
      'X-Migration-Signature': signature
    },
    body
  });
  const text = await response.text();
  let result;
  try { result = JSON.parse(text); } catch { result = { nonJsonResponse: text.slice(0, 300) }; }
  console.log(JSON.stringify({ status: response.status, ...result }, null, 2));
  if (!response.ok) process.exitCode = 1;
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
