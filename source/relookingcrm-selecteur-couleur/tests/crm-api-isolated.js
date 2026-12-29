'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function main() {
  if (process.env.MANUS_WEBDEV_TEST_ACTIVE !== '1') {
    throw new Error('Ce test doit être lancé dans manus-webdev-test, jamais contre la base partagée.');
  }
  const base = process.env.MANUS_WEBDEV_TEST_BASE_URL;
  assert.ok(base, 'URL isolée requise');
  assert.ok(process.env.CRM_TEST_PASSWORD, 'Mot de passe temporaire requis');

  async function request(path, options = {}) {
    return fetch(new URL(path, base), options);
  }
  async function json(path, method, body) {
    const response = await request(path, { method, headers: jsonHeaders, body: JSON.stringify(body) });
    const data = await response.json();
    assert.ok(response.ok, `${method} ${path} a échoué: HTTP ${response.status}`);
    return data;
  }

  const health = await request('/api/health');
  assert.equal(health.status, 200);
  const script = await request('/crm-workflows.js');
  assert.equal(script.status, 200);
  assert.match(await script.text(), /Africa\/Tunis|TYPES/);
  const unauthenticatedClients = await request('/api/business/clients');
  assert.equal(unauthenticatedClients.status, 401, 'les données clients doivent rester protégées');

  const login = await request('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: 'fat', password: process.env.CRM_TEST_PASSWORD })
  });
  assert.equal(login.status, 200, 'le compte de test doit pouvoir ouvrir une session');
  const { token } = await login.json();
  assert.ok(token, 'le serveur doit fournir un jeton de session');
  const jsonHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const authenticatedSession = await request('/api/auth/session', { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(authenticatedSession.status, 200);
  assert.equal((await authenticatedSession.json()).authenticated, true, 'le jeton temporaire doit ouvrir une session CRM');
  const appDocument = await request(`/app.html?session_token=${encodeURIComponent(token)}`);
  const appHtml = await appDocument.text();
  assert.equal(new URL(appDocument.url).pathname, '/app.html', 'la route HTML doit accepter la session de test');
  assert.match(appHtml, /src="\/crm-workflows\.js"/, 'la page CRM doit inclure le module de création');

  const appUrl = `${base}/app.html?session_token=${encodeURIComponent(token)}#ccr`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-test-chrome-'));
  let browser;
  try {
    browser = spawnSync('chromium', [
      `--user-data-dir=${profile}`, '--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--disable-background-networking', '--disable-extensions', '--disable-sync', '--no-first-run',
      '--no-default-browser-check', '--no-proxy-server', '--virtual-time-budget=8000', '--dump-dom', appUrl
    ], { encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
  assert.equal(browser.error, undefined, 'Chromium doit être disponible dans l’environnement isolé');
  assert.equal(browser.status, 0, 'Chromium doit ouvrir l’écran CRM de test');
  if (!/id="crm-wf-style"/.test(browser.stdout)) {
    const diagnostics = {
      authScreen: /id="auth-screen"/.test(browser.stdout),
      clientFormRoot: /id="v-ccr"/.test(browser.stdout),
      clientFormRendered: /class="ccr-main"/.test(browser.stdout),
      workflowScriptTag: /crm-workflows\.js/.test(browser.stdout),
      pageTitle: browser.stdout.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || '',
      browserReportedLoadError: /ERR_(?:CONNECTION|NAME|ADDRESS|CERT|ACCESS_DENIED)/.test(browser.stderr || '')
    };
    throw new Error(`Le module CRM ne s’initialise pas dans l’écran de test: ${JSON.stringify(diagnostics)}`);
  }
  assert.equal((browser.stdout.match(/data-ccr-radio="civility"/g) || []).length, 3, 'trois choix natifs de civilité doivent être rendus');
  assert.equal((browser.stdout.match(/data-ccr-radio="reliability"/g) || []).length, 4, 'quatre choix natifs de fiabilité doivent être rendus');
  assert.equal((browser.stdout.match(/data-ccr-radio="vaccination"/g) || []).length, 3, 'trois choix natifs de vaccination doivent être rendus');
  assert.match(browser.stdout, /data-ccr="origin"/, 'la provenance doit rester sélectionnable');

  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const oldName = `Test provenance ${suffix}`;
  const newName = `Test provenance renommée ${suffix}`;
  const provenance = await json('/api/business/provenances', 'POST', { name: oldName });
  const created = await json('/api/business/clients', 'POST', {
    kind: 'Client', civility: 'Mme', lastName: `TEST-${suffix}`, firstName: 'CRM',
    origin: oldName, reliability: 'Très fiable', vaccination: 'Oui'
  });
  const rowKey = `isolated:${suffix}`;
  await json(`/api/business/follow-ups/${encodeURIComponent(rowKey)}`, 'PUT', {
    clientId: created.id,
    payload: { action: 'À relancer', type: 'Échange client', provenance: oldName }
  });
  await json(`/api/business/provenances/${encodeURIComponent(provenance.id)}`, 'PUT', { name: newName });

  const clients = await json(`/api/business/clients?q=${encodeURIComponent(`TEST-${suffix}`)}&limit=10`, 'GET');
  const updated = clients.items.find(client => Number(client.id) === Number(created.id));
  assert.ok(updated, 'la fiche de test doit rester accessible');
  assert.equal(updated.origin, newName);
  assert.equal(updated.reliability, 'Très fiable');
  assert.equal(updated.vaccination, 'Oui');
  const followups = await json('/api/business/follow-ups', 'GET');
  const saved = followups.items.find(item => item.row_key === rowKey);
  assert.ok(saved, 'le suivi de test doit rester accessible');
  assert.equal(saved.payload.provenance, newName);
  assert.equal(saved.client_id, created.id);
  console.log('API CRM isolée : création, champs ajoutés, renommage transactionnel et authentification vérifiés.');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
