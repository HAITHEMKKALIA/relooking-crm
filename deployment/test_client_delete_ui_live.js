'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = __dirname;
const BACKEND = fs.readFileSync(path.join(ROOT, 'backend-url.txt'), 'utf8').trim().replace(/\/+$/, '');
const APP_URL = process.env.CLIENT_DELETE_APP_URL || 'http://127.0.0.1:7113/app.html#cli';
const OUT_DIR = path.join(ROOT, 'client-delete-validation');
const OUT = path.join(OUT_DIR, process.env.CLIENT_DELETE_REPORT_NAME || 'local-report.json');
const PROFILE = path.join(ROOT, '.tmp-client-delete-profile');
const MARKER = 'TEST-CLIENT-SYNC-DELETE-UI-' + new Date().toISOString().replace(/\D/g, '').slice(0, 17);
const report = { appUrl: APP_URL, marker: MARKER, checks: [], consoleErrors: [], exceptions: [], httpErrors: [], deleteResponses: [], cleaned: false, ok: false };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let token = '', chrome, ws, proxy, nextId = 0;
const clients = [];
const pending = new Map();

fs.mkdirSync(OUT_DIR, { recursive: true });
function check(name, condition, detail) {
  report.checks.push({ name, passed: Boolean(condition), detail });
  if (!condition) throw new Error(name + (detail ? ' : ' + JSON.stringify(detail) : ''));
  console.log('PASS', name, detail ? JSON.stringify(detail) : '');
}
async function api(url, options = {}, expected = [200]) {
  const headers = new Headers(options.headers || {});
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(BACKEND + url, { ...options, headers });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 500); }
  if (!(Array.isArray(expected) ? expected : [expected]).includes(response.status)) throw new Error(`${options.method || 'GET'} ${url}: ${response.status} ${text.slice(0, 500)}`);
  return body;
}
function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
    }).on('error', reject);
  });
}
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 120000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Evaluation failed');
  return result.result?.value;
}
async function waitFor(expression, label, timeout = 90000) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try { last = await evaluate(expression); if (last) return last; } catch (error) { last = error.message; }
    await sleep(250);
  }
  throw new Error('Attente expirée: ' + label + ' ; dernier état=' + JSON.stringify(last));
}
async function screenshot(name) {
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(OUT_DIR, name + '.png'), Buffer.from(shot.data, 'base64'));
}
async function startProxy() {
  proxy = spawn(process.execPath, [path.join(ROOT, 'test_static_proxy.js')], { env: { ...process.env, TEST_STATIC_PORT: '7113' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  proxy.stdout.on('data', chunk => { output += chunk.toString(); });
  proxy.stderr.on('data', chunk => { output += chunk.toString(); });
  for (let i = 0; i < 100; i++) {
    try { await getJson(APP_URL.replace(/\/app\.html.*$/, '/api/health')); return; } catch { await sleep(100); }
  }
  throw new Error('Serveur statique de test indisponible : ' + output);
}
async function startBrowser() {
  fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-port=0', '--user-data-dir=' + PROFILE, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const browserWs = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Chrome CDP indisponible: ' + stderr)), 30000);
    chrome.stderr.on('data', chunk => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.once('error', reject);
  });
  const port = new URL(browserWs).port;
  let pages;
  for (let i = 0; i < 100; i++) {
    try { pages = await getJson(`http://127.0.0.1:${port}/json/list`); break; } catch { await sleep(100); }
  }
  const page = pages?.find(item => item.type === 'page');
  if (!page) throw new Error('Page Chrome introuvable');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id); clearTimeout(item.timer);
      if (message.error) item.reject(new Error(JSON.stringify(message.error))); else item.resolve(message.result || {});
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') report.consoleErrors.push(message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' '));
    if (message.method === 'Runtime.exceptionThrown') report.exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Network.responseReceived') {
      const response = message.params.response;
      if (response.status >= 400) report.httpErrors.push({ status: response.status, url: response.url });
      if (/\/api\/business\/clients\/\d+$/.test(new URL(response.url).pathname) && message.params.type === 'fetch') report.deleteResponses.push({ status: response.status, url: response.url });
    }
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('relooking_session_token',${JSON.stringify(token)})}catch{}` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: APP_URL });
  await waitFor(`document.readyState==='complete' && document.querySelector('#auth-login')`, 'page de connexion');
  await evaluate(`(()=>{document.querySelector('#auth-login').value=${JSON.stringify(process.env.RELOOKING_LOGIN)};document.querySelector('#auth-password').value=${JSON.stringify(process.env.RELOOKING_PASSWORD)};document.querySelector('#auth-submit').click();return true})()`);
  await waitFor(`window.RELOOKING_USER?.role==='admin' && ${JSON.stringify(clients.map(c => String(c.id)))}.every(id=>window.RelookingBusiness?.state?.clients?.some(c=>String(c.id)===id))`, 'authentification et clients de test');
}
async function deleteFromFiche(client) {
  await evaluate(`(()=>{const b=document.querySelector('#v-cli [data-a="fi"][data-client-id="${client.id}"]');if(!b)throw new Error('Fiche synthétique A introuvable');b.click();return true})()`);
  await waitFor(`document.querySelector('#v-cfi.on') && String(window.RELOOKING_CURRENT_CLIENT_ID)===${JSON.stringify(String(client.id))} && document.querySelector('[data-client-delete]')`, 'fiche client A');
  await waitFor(`document.querySelector('#hsolde')`, 'historique client A');
  await evaluate(`window.__deleteConfirmMessages=[];window.confirm=(message)=>{window.__deleteConfirmMessages.push(message);return false}`);
  await evaluate(`document.querySelector('[data-client-delete]').click()`);
  await waitFor(`window.__deleteConfirmMessages.length===1`, 'confirmation refusée');
  const prompt = await evaluate(`window.__deleteConfirmMessages[0]`);
  check('La confirmation nomme le client et précise la conservation de l’historique', prompt.includes(client.last_name) && prompt.includes('historique métier'));
  await api(`/api/business/clients/${client.id}`);
  check('Refuser la confirmation ne supprime pas la fiche', true);
  await screenshot('fiche-avant-suppression');
  await evaluate(`window.confirm=()=>true;document.querySelector('[data-client-delete]').click()`);
  await waitFor(`document.querySelector('#v-cli.on') && !window.RelookingBusiness.state.clients.some(c=>String(c.id)===${JSON.stringify(String(client.id))})`, 'suppression depuis la fiche');
  await api(`/api/business/clients/${client.id}`, {}, [404]);
  check('Le bouton de la fiche supprime côté serveur et revient à la liste', true, { id: client.id });
}
async function deleteFromMenu(client) {
  await evaluate(`(()=>{const b=document.querySelector('#v-cli [data-a="pl"][data-client-id="${client.id}"]');if(!b)throw new Error('Menu synthétique B introuvable');b.click();return true})()`);
  await waitFor(`document.querySelector('#v-cli .pp [data-a="del"]')`, 'menu Supprimer');
  await evaluate(`window.confirm=()=>true;document.querySelector('#v-cli .pp [data-a="del"]').click()`);
  await waitFor(`!window.RelookingBusiness.state.clients.some(c=>String(c.id)===${JSON.stringify(String(client.id))})`, 'suppression depuis le menu');
  await api(`/api/business/clients/${client.id}`, {}, [404]);
  check('Le bouton Supprimer du menu + fonctionne', true, { id: client.id });
}
async function checkLegacyFilterWithoutTouchingClient() {
  const result = await evaluate(`(()=>{const key='relooking_deleted_clients_v1';const old=localStorage.getItem(key);const records=old?JSON.parse(old):[];records.push({client:{id:-1,source_ref:'CL:0',official_uid:null,last_name:'TEST',first_name:'TEST'},legacyIndex:0,deletedAt:new Date().toISOString()});localStorage.setItem(key,JSON.stringify(records));return {old}})()`);
  await send('Page.reload', { ignoreCache: true });
  await waitFor(`document.readyState==='complete' && window.RelookingBusiness?.state?.clients?.length>0 && document.querySelector('#client-grid')`, 'rechargement du filtre ancien référentiel');
  const hidden = await evaluate(`!document.querySelector('#v-cli [data-legacy-index="0"]')`);
  check('Une fiche ancienne supprimée reste masquée après rechargement', hidden);
  await evaluate(`(()=>{const key='relooking_deleted_clients_v1';const old=${JSON.stringify(result.old)};if(old==null)localStorage.removeItem(key);else localStorage.setItem(key,old);return true})()`);
  await send('Page.reload', { ignoreCache: true });
  await waitFor(`document.readyState==='complete' && window.RelookingBusiness?.state?.clients?.length>0 && document.querySelector('#v-cli [data-legacy-index="0"]')`, 'restauration du masquage synthétique');
  check('Le masquage de test est retiré sans toucher à la fiche réelle', true);
}
async function run() {
  const auth = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ login: process.env.RELOOKING_LOGIN, password: process.env.RELOOKING_PASSWORD }) });
  token = auth.token;
  for (const suffix of ['A', 'B']) {
    const client = await api('/api/business/clients', { method: 'POST', body: JSON.stringify({ kind: 'Client', civility: 'Mme', lastName: MARKER + '-' + suffix, firstName: 'Synthétique', phone: '00000000', origin: 'Test', notes: MARKER }) }, [201]);
    clients.push(client);
  }
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost):7113(?:\/|$)/.test(APP_URL)) await startProxy();
  await startBrowser();
  await deleteFromFiche(clients[0]);
  await deleteFromMenu(clients[1]);
  await check('Les deux lignes ont disparu de la liste affichée', await evaluate(`${JSON.stringify(clients.map(c => String(c.id)))}.every(id=>!document.querySelector('#v-cli [data-client-id="'+id+'"]'))`));
  await screenshot('liste-apres-suppression');
  await checkLegacyFilterWithoutTouchingClient();
  check('Aucune exception JavaScript', report.exceptions.length === 0, report.exceptions);
  check('Aucune erreur console', report.consoleErrors.length === 0, report.consoleErrors);
  check('Aucune ressource ou requête en erreur HTTP', report.httpErrors.length === 0, report.httpErrors);
}
(async () => {
  try { await run(); report.ok = true; }
  catch (error) { report.error = error.stack || error.message; console.error(error); }
  finally {
    try {
      if (token) {
        const cleanup = await api('/api/business/test-data/' + MARKER, { method: 'DELETE' });
        report.cleanup = cleanup;
        report.cleaned = cleanup.markerCleared === true;
      }
    } catch (error) { report.cleanupError = error.message; }
    try { if (ws) ws.close(); } catch {}
    try { if (chrome) chrome.kill(); } catch {}
    try { if (proxy) proxy.kill(); } catch {}
    await sleep(800);
    try { fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch (error) { report.profileCleanupWarning = error.message; }
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ok: report.ok, cleaned: report.cleaned, checks: report.checks.length, error: report.error, cleanupError: report.cleanupError, report: OUT }, null, 2));
    if (!report.ok || !report.cleaned) process.exitCode = 1;
  }
})();
