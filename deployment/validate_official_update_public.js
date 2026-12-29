const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const ROOT = __dirname;
const OUT = path.join(ROOT, 'official-update-20261223-24', 'public-browser-report.json');
const PROFILE = path.join(ROOT, '.tmp-official-update-public-profile');
const APP_URL = 'https://sfwoy3gc7xxme.kimi.page/app.html?updateValidation=20261224#pj';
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
    let body = ''; response.on('data', chunk => { body += chunk; });
    response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
  }).on('error', reject));
}
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 120000);
    pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result?.value;
}
async function waitFor(expression, label, timeout = 90000) {
  const started = Date.now(); let last;
  while (Date.now() - started < timeout) {
    try { last = await evaluate(expression); if (last) return last; } catch (error) { last = error.message; }
    await sleep(250);
  }
  throw new Error('Attente expirée: ' + label + ' ; ' + JSON.stringify(last));
}
async function run() {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--remote-debugging-port=0', '--user-data-dir=' + PROFILE, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  report.chromePid = chrome.pid;
  const browserWs = await new Promise((resolve, reject) => {
    let stderr = ''; const timer = setTimeout(() => reject(new Error(stderr)), 30000);
    chrome.stderr.on('data', chunk => { stderr += chunk.toString(); const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    chrome.once('error', reject);
  });
  const port = new URL(browserWs).port; let pages;
  for (let i = 0; i < 100; i++) { try { pages = await getJson(`http://127.0.0.1:${port}/json/list`); break; } catch { await sleep(100); } }
  const page = pages?.find(item => item.type === 'page'); if (!page) throw new Error('Page Chrome introuvable');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const item = pending.get(message.id); pending.delete(message.id); clearTimeout(item.timer);
      if (message.error) item.reject(new Error(JSON.stringify(message.error))); else item.resolve(message.result || {}); return;
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') report.consoleErrors.push(message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' '));
    if (message.method === 'Runtime.exceptionThrown') report.exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Page.navigate', { url: APP_URL });
  await waitFor(`document.readyState === 'complete' && !!document.querySelector('#auth-screen')`, 'page publique');
  if (await evaluate(`getComputedStyle(document.querySelector('#auth-screen')).display !== 'none'`)) {
    await evaluate(`(() => { document.querySelector('#auth-login').value=${JSON.stringify(process.env.RELOOKING_LOGIN)}; document.querySelector('#auth-password').value=${JSON.stringify(process.env.RELOOKING_PASSWORD)}; document.querySelector('#auth-submit').click(); return true; })()`);
  }
  await waitFor(`getComputedStyle(document.querySelector('#auth-screen')).display === 'none' && window.RelookingBusiness?.state?.appointments?.length > 0 && !!window.FXR`, 'données publiques');
  check('Connexion et chargement de la version publique', true);

  const api = await evaluate(`(async()=>{
    const data=await window.api('/api/business/appointments?from=2026-12-23&to=2026-12-24');
    const rows=data.items||[];const a=rows.find(row=>Number(row.official_event_id)===13902),b=rows.find(row=>Number(row.official_event_id)===13941);
    return {count:rows.length,aId:a?.id,a:a&&{start:a.starts_at,end:a.ends_at,room:a.room},b:b&&{status:b.status,sessionIndex:b.session_index,sessionTotal:b.session_total}};
  })()`);
  check('Planning public : RDV 13902 à 13:15 en cabine 4 en 1', api.a?.start === '2026-12-24 13:15:00' && api.a?.end === '2026-12-24 14:15:00' && api.a?.room === '4 en 1', api.a);
  check('Planning public : RDV annulé 13941 sans compteur de séance', api.b?.status === 'Annulation' && api.b?.sessionIndex == null && api.b?.sessionTotal == null, api.b);
  check('Le rendez-vous local supplémentaire est conservé', api.count === 14, api.count);

  await evaluate(`window.planGo('2026-12-24')`);
  await sleep(5000);
  report.planningDiagnostics = await evaluate(`({
    hash:location.hash,
    text:document.querySelector('#v-pj')?.innerText.slice(0,3500),
    cards:[...document.querySelectorAll('#v-pj .rv')].map(el=>({id:String(el.dataset.id||''),className:el.className,text:el.innerText})),
    stateRow:(window.RelookingBusiness?.state?.appointments||[]).find(row=>Number(row.official_event_id)===13902),
    filters:['pj-cab','pj-emp'].map(id=>({id,value:document.getElementById(id)?.value}))
  })`);
  const card = await evaluate(`[...document.querySelectorAll('#v-pj .rv')].find(el=>String(el.dataset.id)===${JSON.stringify('srv-' + String(api.aId))})?.innerText`);
  check('La carte planning publique de KHEMIRI Mouna est affichée', /KHEMIRI\s+Mouna/i.test(card || ''), card || report.planningDiagnostics);

  await evaluate(`(async()=>{await window.FXR.load();window.FXR.view('859');return true})()`);
  await waitFor(`document.querySelector('#v-fxv.on') && document.querySelector('#v-fxv').innerText.includes('24/12/2026 - 13:15')`, 'facture publique 859');
  const invoice859 = await evaluate(`({text:document.querySelector('#v-fxv').innerText,sessions:window.FXR.inv('859').sessions.length})`);
  check('Facture 859 : séance corrigée visible', /FACTURE N°\s*859/i.test(invoice859.text) && invoice859.text.includes('24/12/2026 - 13:15') && invoice859.text.includes('4 en 1'), { sessions: invoice859.sessions });

  await evaluate(`window.FXR.view('857')`);
  await waitFor(`document.querySelector('#v-fxv.on') && document.querySelector('#v-fxv').innerText.includes('23/12/2026 - 16:15')`, 'facture publique 857');
  const invoice857 = await evaluate(`document.querySelector('#v-fxv').innerText`);
  check('Facture 857 : séances des 23 et 25 décembre à jour', invoice857.includes('23/12/2026 - 16:15') && invoice857.includes('25/12/2026 - 09:30'));

  await evaluate(`window.FXR.view('864')`);
  await sleep(5000);
  const invoice864 = await evaluate(`({known:!!window.FXR.inv('864'),ref:window.FXR.inv('864')?.ref,count:window.FXR.inv('864')?.sessions.length,text:document.querySelector('#v-fxv').innerText})`);
  check('Facture 864 : la séance annulée obsolète est retirée', invoice864.known && invoice864.count === 8 && invoice864.text.includes('864') && !invoice864.text.includes('24/12/2026 - 15:00'), { ref: invoice864.ref, sessions: invoice864.count, text: invoice864.text.slice(0,500) });

  const meaningfulErrors = report.consoleErrors.filter(text=>!/favicon|net::ERR_ABORTED/i.test(text));
  check('Aucune exception JavaScript', report.exceptions.length === 0, report.exceptions);
  check('Aucune erreur console applicative', meaningfulErrors.length === 0, meaningfulErrors);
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
    console.log(JSON.stringify({ok:report.ok,checks:report.checks.length,chromeStopped:report.chromeStopped,profileRemoved:report.profileRemoved}));
  }
  process.exitCode=report.ok&&report.chromeStopped&&report.profileRemoved?0:1;
})();
