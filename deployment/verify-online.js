'use strict';

const fs = require('fs');
const path = require('path');

function read(name) { return fs.readFileSync(path.join(__dirname, name), 'utf8').trim().replace(/\/+$/, ''); }
async function response(url, options) {
  const res = await fetch(url, options);
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 200); }
  return { status: res.status, headers: res.headers, body, text };
}
function assert(condition, message) { if (!condition) throw new Error(message); }

(async () => {
  const backend = read('backend-url.txt');
  const frontend = read('frontend-url.txt');
  const origin = new URL(frontend).origin;
  const checks = {};

  const health = await response(backend + '/api/health');
  assert(health.status === 200 && health.body.ok && health.body.ready && health.body.persistence === 'managed-mysql', 'Santé MySQL publiée invalide');
  checks.health = health.body;

  for (const route of ['/api/business/clients', '/api/auth/users']) {
    const denied = await response(backend + route);
    assert(denied.status === 401 && denied.body.error === 'authentication_required', `${route} n’est pas protégé`);
    checks[route] = denied.status;
  }

  const invalidLogin = await response(backend + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: 'verification-invalide', password: 'verification-invalide' })
  });
  assert(invalidLogin.status === 401 && invalidLogin.body.error === 'invalid_credentials', 'Le refus de login invalide est incorrect');
  checks.invalidLogin = invalidLogin.status;

  const preflight = await response(backend + '/api/business/clients', {
    method: 'OPTIONS', headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'content-type,authorization'
    }
  });
  assert(preflight.status === 204, `Prévol CORS inattendu : ${preflight.status}`);
  assert(preflight.headers.get('access-control-allow-origin') === origin, 'Origine frontend non autorisée par CORS');
  assert((preflight.headers.get('access-control-allow-headers') || '').toLowerCase().includes('authorization'), 'Authorization absent du CORS');
  checks.cors = { status: preflight.status, origin: preflight.headers.get('access-control-allow-origin') };

  const unsignedMigration = await response(backend + '/api/migration/import', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  assert(unsignedMigration.status === 401, 'La migration anonyme doit être refusée');
  checks.unsignedMigration = unsignedMigration.status;

  for (const route of ['/', '/app.html', '/tresorerie.html', '/theme.css', '/runtime-config.js', '/api-base.js', '/invoice-official.js']) {
    const asset = await response(frontend + route);
    assert(asset.status === 200, `Frontend ${route} répond ${asset.status}`);
    if (route === '/') assert(asset.text.includes('CONNEXION') && asset.text.includes('auth-login'), 'Page de connexion publiée non reconnue');
    if (route === '/app.html') assert(asset.text.includes('Relooking') && asset.text.includes('/api-base.js') && asset.text.includes('invoice-official.js'), 'Application publiée non reconnue');
    if (route === '/runtime-config.js') assert(asset.text.includes(backend), 'Le frontend ne contient pas la bonne URL backend');
    if (route === '/invoice-official.js') assert(asset.text.includes('RelookingInvoiceOfficial') && asset.text.includes('fromServer'), 'Le nouveau module Factures n’est pas publié');
    checks['frontend' + route] = asset.status;
  }

  console.log(JSON.stringify({ ok: true, checks }, null, 2));
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
