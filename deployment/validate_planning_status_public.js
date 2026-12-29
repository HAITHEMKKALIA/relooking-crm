'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = __dirname;
const BACKEND = fs.readFileSync(path.join(ROOT, 'backend-url.txt'), 'utf8').trim().replace(/\/+$/, '');
const OUT = path.join(ROOT, 'planning-action-sheet-validation', 'public-readonly-report.json');
const PROFILE = path.join(ROOT, '.tmp-planning-public-readonly');
const report = { url: 'https://sfwoy3gc7xxme.kimi.page/app.html#pj', readOnly: true, checks: [], consoleErrors: [], exceptions: [], httpErrors: [], ok: false };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let chrome, ws, nextId = 0;
const pending = new Map();

function check(name, condition, detail) {
  report.checks.push({ name, passed: Boolean(condition), detail });
  if (!condition) throw new Error(name + (detail ? ' : ' + JSON.stringify(detail) : ''));
  console.log('PASS', name, detail ? JSON.stringify(detail) : '');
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
async function run() {
  const auth = await fetch(BACKEND + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: process.env.RELOOKING_LOGIN, password: process.env.RELOOKING_PASSWORD }) });
  if (!auth.ok) throw new Error('Connexion API : ' + auth.status);
  const { token } = await auth.json();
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
    if (message.method === 'Network.responseReceived' && message.params.response.status >= 400) report.httpErrors.push({ status: message.params.response.status, url: message.params.response.url });
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('relooking_session_token',${JSON.stringify(token)})}catch{}` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'https://sfwoy3gc7xxme.kimi.page/app.html?session_token=' + encodeURIComponent(token) + '#pj' });
  await waitFor(`window.RELOOKING_USER && window.RelookingPlanningStatus && window.RelookingBusiness?.state?.appointments?.some(x=>x.status==='Annulation')`, 'planning public et rendez-vous importés');
  check('Le site public charge la détection partagée des statuts', await evaluate(`window.RelookingPlanningStatus.isCancelled('Annulation') && window.RelookingPlanningStatus.isCancelled('Déplacé') && !window.RelookingPlanningStatus.isCancelled('Présent')`));
  const cancelledTarget = await evaluate(`(()=>{const r=window.RelookingBusiness.state.appointments.find(x=>x.status==='Annulation');window.planGo(r.date);return {id:r.id,date:r.date,status:r.status}})()`);
  await waitFor(`[...document.querySelectorAll('#v-pj .rv.mine')].some(x=>x.dataset.id===${JSON.stringify(cancelledTarget.id)})`, 'annulation réelle publique');
  const cancelled = await evaluate(`(()=>{const el=[...document.querySelectorAll('#v-pj .rv.mine')].find(x=>x.dataset.id===${JSON.stringify(cancelledTarget.id)});const name=el?.querySelector(':scope > div');el?.scrollIntoView({block:'center'});return {cancelled:el?.classList.contains('rv-cancelled'),decoration:name?getComputedStyle(name).textDecorationLine:'',buttons:['pay','ed','add'].every(a=>!!el?.querySelector('[data-mine="'+a+'"]'))}})()`);
  check('Un vrai statut Annulation est barré sur le site public avec €, modifier et ＋ visibles', cancelled.cancelled && cancelled.decoration.includes('line-through') && cancelled.buttons, { ...cancelledTarget, ...cancelled });
  await sleep(500);
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(ROOT, 'planning-action-sheet-validation', 'public-annulation-barree.png'), Buffer.from(shot.data, 'base64'));
  const activeTarget = await evaluate(`(()=>{const r=window.RelookingBusiness.state.appointments.find(x=>!window.RelookingPlanningStatus.isCancelled(x.status)&&x.type==='Rendez-vous');window.planGo(r.date);return {id:r.id,date:r.date,status:r.status}})()`);
  await waitFor(`[...document.querySelectorAll('#v-pj .rv.mine')].some(x=>x.dataset.id===${JSON.stringify(activeTarget.id)})`, 'rendez-vous actif public');
  const active = await evaluate(`(()=>{const el=[...document.querySelectorAll('#v-pj .rv.mine')].find(x=>x.dataset.id===${JSON.stringify(activeTarget.id)});const name=el?.querySelector(':scope > div');return {cancelled:el?.classList.contains('rv-cancelled'),decoration:name?getComputedStyle(name).textDecorationLine:''}})()`);
  check('Un rendez-vous actif réel reste non barré', !active.cancelled && !active.decoration.includes('line-through'), { ...activeTarget, ...active });
  const meaningfulConsole = report.consoleErrors.filter(x => !/favicon|net::ERR_ABORTED/i.test(x));
  const meaningfulHttp = report.httpErrors.filter(x => x.status !== 404 || !/favicon/i.test(x.url));
  check('Aucune exception JavaScript publique', report.exceptions.length === 0, report.exceptions);
  check('Aucune erreur console publique', meaningfulConsole.length === 0, meaningfulConsole);
  check('Aucune erreur HTTP publique', meaningfulHttp.length === 0, meaningfulHttp);
  report.ok = true;
}

(async () => {
  try { await run(); }
  catch (error) {
    report.error = error.stack || error.message;
    try { report.diagnostics = await evaluate(`({url:location.href,base:window.__RELOOKING_API_BASE__,user:window.RELOOKING_USER||null,hasToken:!!localStorage.getItem('relooking_session_token'),scripts:[...document.scripts].map(x=>x.src).filter(Boolean),appointments:window.RelookingBusiness?.state?.appointments?.length||0,statuses:window.RelookingBusiness?.state?.appointments?.reduce((o,x)=>(o[x.status]=(o[x.status]||0)+1,o),{})||{}})`); } catch (diagnosticError) { report.diagnosticError = diagnosticError.message; }
    console.error('FAIL', error.message);
  }
  finally {
    try { if (ws?.readyState === WebSocket.OPEN) await send('Browser.close'); } catch {}
    try { ws?.close(); } catch {}
    if (chrome && chrome.exitCode == null) { chrome.kill(); await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), sleep(5000)]); }
    fs.rmSync(PROFILE, { recursive: true, force: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ok: report.ok, checks: report.checks.length, report: OUT }));
  }
  process.exitCode = report.ok ? 0 : 1;
})();
