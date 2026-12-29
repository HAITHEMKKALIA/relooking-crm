'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = __dirname;
const PUBLIC_ORIGIN = 'https://sfwoy3gc7xxme.kimi.page';
const APP_URL = process.env.TREASURY_APP_URL || PUBLIC_ORIGIN + '/app.html#cfi';
const ORIGIN = new URL(APP_URL).origin;
const OUT_DIR = path.join(ROOT, 'treasury-navigation-validation');
const OUT = path.join(OUT_DIR, process.env.TREASURY_REPORT_NAME || 'public-probe.json');
const PROFILE = path.join(ROOT, '.tmp-treasury-navigation-profile');
const report = { appUrl: APP_URL, pages: [], checks: [], consoleErrors: [], exceptions: [], httpErrors: [], responses: [], cleaned: true, ok: false };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let chrome, ws, nextId = 0;
const pending = new Map();

fs.mkdirSync(OUT_DIR, { recursive: true });
function check(name, condition, detail) {
  report.checks.push({ name, passed: Boolean(condition), detail });
  console.log(condition ? 'PASS' : 'FAIL', name, detail ? JSON.stringify(detail) : '');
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
async function waitFor(expression, label, timeout = 60000) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try { last = await evaluate(expression); if (last) return last; } catch (error) { last = error.message; }
    await sleep(250);
  }
  throw new Error('Attente expirée: ' + label + ' ; dernier état=' + JSON.stringify(last));
}
async function snapshot(label) {
  await sleep(4000);
  const page = await evaluate(`(()=>({
    label:${JSON.stringify(label)},url:location.href,title:document.title,
    h1:document.querySelector('h1')?.textContent||'',
    body:(document.body?.innerText||'').slice(0,1200),
    cards:document.querySelectorAll('#cards .card').length,
    cardText:document.querySelector('#cards')?.innerText||'',
    journal:document.querySelector('#list')?.innerText?.slice(0,500)||'',
    who:document.querySelector('#who')?.textContent||'',
    token:Boolean(localStorage.getItem('relooking_session_token')),
    apiBase:window.__RELOOKING_API_BASE__||'',
    back:document.querySelector('a.back')?.href||'',
    ready:document.readyState
  }))()`);
  report.pages.push(page);
  console.log('PAGE', JSON.stringify(page));
  return page;
}
async function navigate(url, label) {
  await send('Page.navigate', { url });
  await waitFor(`document.readyState==='complete'`, 'chargement ' + label, 30000).catch(error => { report.checks.push({ name: label + ' chargement', passed: false, detail: error.message }); });
  return snapshot(label);
}
async function startBrowser() {
  fs.rmSync(PROFILE, { recursive: true, force: true });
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
      const entry = { status: message.params.response.status, url: message.params.response.url };
      report.responses.push(entry);
      if (entry.status >= 400) report.httpErrors.push(entry);
    }
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
}
async function run() {
  await startBrowser();
  await send('Page.navigate', { url: APP_URL });
  await waitFor(`document.readyState==='complete' && document.querySelector('#auth-login')`, 'page de connexion');
  await evaluate(`(()=>{document.querySelector('#auth-login').value=${JSON.stringify(process.env.RELOOKING_LOGIN)};document.querySelector('#auth-password').value=${JSON.stringify(process.env.RELOOKING_PASSWORD)};document.querySelector('#auth-submit').click();return true})()`);
  await waitFor(`document.querySelector('#auth-screen')?.hidden && localStorage.getItem('relooking_session_token') && window.RelookingBusiness?.state && [...document.querySelectorAll('nav a')].some(a=>a.textContent.includes('TRÉSORERIE'))`, 'CRM authentifié');
  await sleep(3000);
  await waitFor(`document.querySelector('#auth-screen')?.hidden && localStorage.getItem('relooking_session_token') && window.RelookingBusiness?.state && [...document.querySelectorAll('nav a')].some(a=>a.textContent.includes('TRÉSORERIE'))`, 'CRM stable après synchronisation initiale');
  check('Connexion au CRM et session enregistrée', await evaluate(`Boolean(document.querySelector('#auth-screen')?.hidden && localStorage.getItem('relooking_session_token'))`));
  await evaluate(`[...document.querySelectorAll('nav a')].find(a=>a.textContent.includes('TRÉSORERIE')).click()`);
  await waitFor(`location.pathname!=='/app.html' && document.readyState==='complete'`, 'navigation par le bouton Trésorerie', 30000).catch(() => {});
  const clicked = await snapshot('clic CRM → Trésorerie');
  check('Le bouton Trésorerie ouvre la page Trésorerie', clicked.title.includes('Trésorerie') && clicked.h1.includes('Trésorerie'), { url: clicked.url, title: clicked.title, body: clicked.body.slice(0, 300) });
  check('La page ouverte par le bouton charge les quatre soldes', clicked.cards === 4 && /DT/.test(clicked.cardText), { cards: clicked.cards, cardText: clicked.cardText, journal: clicked.journal });
  if (clicked.back) {
    await evaluate(`document.querySelector('a.back').click()`);
    await waitFor(`location.pathname==='/app.html' && document.readyState==='complete' && document.querySelector('#auth-screen')?.hidden`, 'retour au CRM', 30000).catch(() => {});
    const returned = await snapshot('retour Trésorerie → CRM');
    check('Le retour au CRM conserve la session authentifiée', returned.token && returned.title.includes('Relooking') && !returned.title.includes('Connexion'), { url: returned.url, title: returned.title, token: returned.token });
  } else check('Le lien de retour au CRM est disponible', false, { url: clicked.url });

  for (const route of ['/tresorerie.html']) {
    const page = await navigate(ORIGIN + route, 'accès direct ' + route);
    check('Accès direct fonctionnel ' + route, page.title.includes('Trésorerie') && page.cards === 4 && /DT/.test(page.cardText), { url: page.url, title: page.title, cards: page.cards, apiBase: page.apiBase, journal: page.journal });
  }
}
(async () => {
  try { await run(); }
  catch (error) { report.error = error.stack || error.message; console.error('FAIL', error.message); }
  finally {
    const meaningfulConsole = report.consoleErrors.filter(x => !/favicon|net::ERR_ABORTED/i.test(x));
    const meaningfulHttp = report.httpErrors.filter(x => x.status !== 404 || !/favicon/i.test(x.url));
    report.finalChecks = { noExceptions: report.exceptions.length === 0, noConsoleErrors: meaningfulConsole.length === 0, noHttpErrors: meaningfulHttp.length === 0 };
    report.ok = !report.error && report.checks.length > 0 && report.checks.every(x => x.passed) && Object.values(report.finalChecks).every(Boolean);
    try { if (ws?.readyState === WebSocket.OPEN) await send('Browser.close'); } catch {}
    try { ws?.close(); } catch {}
    if (chrome && chrome.exitCode == null) { chrome.kill(); await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), sleep(5000)]); }
    fs.rmSync(PROFILE, { recursive: true, force: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ok: report.ok, checks: report.checks.length, report: OUT }));
  }
  process.exitCode = report.ok ? 0 : 1;
})();
