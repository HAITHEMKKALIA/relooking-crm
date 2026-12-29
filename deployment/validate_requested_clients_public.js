const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = __dirname;
const OUT = path.join(ROOT, 'requested-clients-public-report.json');
const PROFILE = path.join(ROOT, '.tmp-requested-clients-public-profile');
const APP_URL = 'https://sfwoy3gc7xxme.kimi.page/app.html?clientRemovalValidation=20261224#cli';
const TARGETS = {
  ABDENNOUR: '90004', LAMBOUBA: '90007', BOUSLEHI: '90005', DENGUIZLI: '90003',
  ELLOMI: '90002', KHADHRAOUI: '90001', BARHOUMI: '90006',
};
const report = { checks: [], consoleErrors: [], exceptions: [], ok: false };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let chrome, ws, nextId = 0;
const pending = new Map();

function check(name, condition, detail) {
  report.checks.push({ name, passed: Boolean(condition), detail });
  if (!condition) throw new Error(name + ' : ' + JSON.stringify(detail));
  console.log('PASS', name, detail === undefined ? '' : JSON.stringify(detail));
}
function getJson(url) {
  return new Promise((resolve, reject) => http.get(url, response => {
    let body = '';
    response.on('data', chunk => { body += chunk; });
    response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
  }).on('error', reject));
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
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result?.value;
}
async function waitFor(expression, label, timeout = 60000) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try { last = await evaluate(expression); if (last) return last; } catch (error) { last = error.message; }
    await sleep(200);
  }
  throw new Error('Attente expirée: ' + label + ' ; ' + JSON.stringify(last));
}

async function run() {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--remote-debugging-port=0', '--user-data-dir=' + PROFILE, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  report.chromePid = chrome.pid;
  const browserWs = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(stderr)), 30000);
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
  });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: APP_URL });
  await waitFor(`document.readyState === 'complete' && !!document.querySelector('#auth-screen')`, 'page publique');
  if (await evaluate(`getComputedStyle(document.querySelector('#auth-screen')).display !== 'none'`)) {
    await evaluate(`(() => { document.querySelector('#auth-login').value=${JSON.stringify(process.env.RELOOKING_LOGIN)}; document.querySelector('#auth-password').value=${JSON.stringify(process.env.RELOOKING_PASSWORD)}; document.querySelector('#auth-submit').click(); return true; })()`);
  }
  await waitFor(`getComputedStyle(document.querySelector('#auth-screen')).display === 'none' && document.querySelectorAll('#client-grid .cv-name').length > 0`, 'liste clients');

  const apiResult = await evaluate(`(async()=>{
    let offset=0,items=[];
    while(true){const data=await window.api('/api/business/clients?limit=100&offset='+offset);const batch=data.items||[];items.push(...batch);if(batch.length<100)break;offset+=100;}
    return {count:items.length,ids:items.map(row=>String(row.id)),preserved:items.filter(row=>[322,662,135].includes(Number(row.id))).map(row=>({id:row.id,last:row.last_name,first:row.first_name}))};
  })()`);
  report.activeClientCount = apiResult.count;
  check('Les sept ID supprimés sont absents de la base active publique', Object.values(TARGETS).every(id=>!apiResult.ids.includes(id)), Object.values(TARGETS));
  check('Les trois fiches d’origine similaires sont conservées', [322,662,135].every(id=>apiResult.preserved.some(row=>Number(row.id)===id)), apiResult.preserved);

  report.searches = {};
  for (const [term, removedId] of Object.entries(TARGETS)) {
    await evaluate(`(() => { const q=document.querySelector('#cli-search');q.value=${JSON.stringify(term)};q.dispatchEvent(new Event('input',{bubbles:true}));return true; })()`);
    await sleep(350);
    const visibleIds = await evaluate(`[...document.querySelectorAll('#client-grid .cv-name')].filter(el=>el.style.display!=='none' && el.offsetParent!==null).map(el=>String(el.dataset.clientId||''))`);
    report.searches[term] = visibleIds;
    check(`Recherche ${term} : la fiche ${removedId} a disparu`, !visibleIds.includes(removedId), visibleIds);
  }
  const meaningfulErrors = report.consoleErrors.filter(text=>!/favicon|net::ERR_ABORTED/i.test(text));
  check('Aucune exception JavaScript', report.exceptions.length===0, report.exceptions);
  check('Aucune erreur console applicative', meaningfulErrors.length===0, meaningfulErrors);
  report.ok = true;
}

(async()=>{
  try { await run(); } catch (error) { report.error=error.stack||error.message; console.error('FAIL',error.message); }
  finally {
    try { if(ws?.readyState===WebSocket.OPEN)await send('Browser.close'); } catch {}
    try { ws?.close(); } catch {}
    if(chrome&&chrome.exitCode==null){chrome.kill();await Promise.race([new Promise(resolve=>chrome.once('exit',resolve)),sleep(5000)]);}
    report.chromeStopped=!chrome||chrome.exitCode!=null||chrome.signalCode!=null;
    fs.rmSync(PROFILE,{recursive:true,force:true});report.profileRemoved=!fs.existsSync(PROFILE);
    fs.writeFileSync(OUT,JSON.stringify(report,null,2));
    console.log(JSON.stringify({ok:report.ok,checks:report.checks.length,activeClientCount:report.activeClientCount,chromeStopped:report.chromeStopped,profileRemoved:report.profileRemoved}));
  }
  process.exitCode=report.ok&&report.chromeStopped&&report.profileRemoved?0:1;
})();
