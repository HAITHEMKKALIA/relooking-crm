'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = __dirname;
const BACKEND = fs.readFileSync(path.join(ROOT, 'backend-url.txt'), 'utf8').trim().replace(/\/+$/, '');
const APP_URL = process.env.PLANNING_APP_URL || 'http://127.0.0.1:7111/app.html#pj';
const OUT_DIR = path.join(ROOT, 'planning-action-sheet-validation');
const OUT = path.join(OUT_DIR, process.env.PLANNING_REPORT_NAME || 'local-report.json');
const PROFILE = path.join(ROOT, '.tmp-planning-action-sheet-profile');
const MARKER = 'TEST-ACTIONS-RDV-' + new Date().toISOString().replace(/\D/g, '').slice(0, 17);
const CLIENT = MARKER + ' Synthétique';
const DATE = '2026-12-26';
const MOVED_DATE = '2026-12-27';
const report = { appUrl: APP_URL, marker: MARKER, checks: [], consoleErrors: [], exceptions: [], httpErrors: [], cleaned: false, ok: false };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let token = '', clientId = null, original = null, moved = null, cancelledImported = null;
let chrome, ws, nextId = 0;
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
function metadata(row) {
  const notes = String(row?.notes || '');
  if (!notes.startsWith('[CRM_META]')) return {};
  try { return JSON.parse(notes.slice(10).split('\n')[0]); } catch { return {}; }
}
function localId(row) {
  return String(row.source_ref || '').startsWith('LOCAL:') ? String(row.source_ref).slice(6) : 'srv-' + row.id;
}
async function rows() {
  return ((await api('/api/business/appointments')).items || []).filter(row => String(row.client_id) === String(clientId));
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
    if (message.method === 'Network.responseReceived' && message.params.response.status >= 400) report.httpErrors.push({ status: message.params.response.status, url: message.params.response.url });
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('relooking_session_token',${JSON.stringify(token)})}catch{}` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: APP_URL });
  await waitFor(`document.readyState==='complete' && document.querySelector('#auth-login')`, 'page de connexion');
  await evaluate(`(()=>{document.querySelector('#auth-login').value=${JSON.stringify(process.env.RELOOKING_LOGIN)};document.querySelector('#auth-password').value=${JSON.stringify(process.env.RELOOKING_PASSWORD)};document.querySelector('#auth-submit').click();window.confirm=()=>true;return true})()`);
  await waitFor(`window.RelookingBusiness?.state?.appointments?.some(x=>String(x.serverId)===${JSON.stringify(String(original.id))})`, 'authentification et rendez-vous de test');
  await evaluate(`window.confirm=()=>true`);
}
async function goDate(date, row) {
  await evaluate(`window.planGo(${JSON.stringify(date)})`);
  await waitFor(`document.querySelector('#v-pj.on') && [...document.querySelectorAll('#v-pj .rv.mine')].some(x=>x.dataset.id===${JSON.stringify(localId(row))})`, 'planning ' + date);
}
async function clickAction(row, action) {
  await evaluate(`(()=>{const el=[...document.querySelectorAll('#v-pj .rv.mine')].find(x=>x.dataset.id===${JSON.stringify(localId(row))});const b=el?.querySelector('[data-mine="${action}"]');if(!b)throw new Error('Bouton ${action} absent');b.click();return true})()`);
}
async function run() {
  const auth = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ login: process.env.RELOOKING_LOGIN, password: process.env.RELOOKING_PASSWORD }) });
  token = auth.token;
  const client = await api('/api/business/clients', { method: 'POST', body: JSON.stringify({ kind: 'Client', civility: 'Mme', lastName: MARKER, firstName: 'Synthétique', phone: '00000000', origin: 'Test', notes: MARKER }) }, [201]);
  clientId = client.id;
  const services = (await api('/api/business/services')).items || [];
  const service = services.find(x => x.name === 'Presso séance isolée') || services.find(x => x.name === 'Bilan sans soins') || services[0];
  if (!service) throw new Error('Aucune prestation serveur');
  original = await api('/api/business/appointments', { method: 'POST', body: JSON.stringify({
    sourceRef: 'LOCAL:' + MARKER + '-ORIGINAL', clientId, serviceId: service.id, employeeName: 'FAT Fat',
    startsAt: DATE + ' 08:00:00', endsAt: DATE + ' 09:00:00', status: 'planned', room: 'Presso',
    notes: '[CRM_META]' + JSON.stringify({ client: CLIENT, type: 'Rendez-vous', pt: 'Minceur', presta: service.name, fac: 'Non', facn: '', ent: false, mail: 'Non' }) + '\n' + MARKER
  }) }, [201]);
  cancelledImported = await api('/api/business/appointments', { method: 'POST', body: JSON.stringify({
    sourceRef: 'LOCAL:' + MARKER + '-ANNULE', clientId, serviceId: service.id, employeeName: 'FAT Fat',
    startsAt: DATE + ' 07:00:00', endsAt: DATE + ' 07:30:00', status: 'Annulation', room: 'Presso',
    notes: '[CRM_META]' + JSON.stringify({ client: CLIENT, type: 'Rendez-vous', pt: 'Minceur', presta: service.name, fac: 'Non', facn: '', ent: false, mail: 'Non' }) + '\n' + MARKER
  }) }, [201]);

  await startBrowser();
  await goDate(DATE, original);
  const importedStruck = await evaluate(`(()=>{const el=[...document.querySelectorAll('#v-pj .rv.mine')].find(x=>x.dataset.id===${JSON.stringify(localId(cancelledImported))});const name=el?.querySelector(':scope > div');return {cancelled:el?.classList.contains('rv-cancelled'),decoration:name?getComputedStyle(name).textDecorationLine:'',status:window.RB_STATUS?.[${JSON.stringify(cancelledImported.source_ref)}],buttons:['pay','ed','add'].every(a=>!!el?.querySelector('[data-mine="'+a+'"]'))}})()`);
  check('Le statut importé Annulation barre automatiquement le client et conserve €, modifier et ＋', importedStruck.cancelled && importedStruck.decoration.includes('line-through') && importedStruck.status === 'Annulation' && importedStruck.buttons, importedStruck);
  await screenshot('00-annulation-importee-barree');
  await clickAction(original, 'add');
  await waitFor(`document.querySelector('#v-pj .pp2')`, 'panneau d’actions du rendez-vous');
  const panel = await evaluate(`(()=>{const p=document.querySelector('#v-pj .pp2');return {text:p.innerText,print:!!p.querySelector('[data-print]'),move:!!p.querySelector('[data-move]'),cancel:!!p.querySelector('[data-cancel]'),close:!!p.querySelector('[data-f]'),status:p.querySelector('[data-st]')?.textContent||''}})()`);
  check('＋ ouvre la fiche avec horaires, client, prestation et statut', panel.text.includes('Horaires de 08:00 à 09:00') && panel.text.includes(MARKER) && panel.text.includes(service.name) && Boolean(panel.status), panel);
  check('La fiche contient impression, déplacement, croix rouge et fermeture', panel.print && panel.move && panel.cancel && panel.close, panel);
  await screenshot('01-panneau-actions');

  await evaluate(`document.querySelector('#v-pj .pp2 [data-print]').click()`);
  await waitFor(`document.querySelector('#rdv-print')?.srcdoc.includes(${JSON.stringify(MARKER)})`, 'impression du rendez-vous');
  const printed = await evaluate(`document.querySelector('#rdv-print').srcdoc`);
  check('L’imprimante prépare le bon rendez-vous avec date et prestation', printed.includes('26/12/2026') && printed.includes(service.name) && printed.includes('08:00 à 09:00'));
  await evaluate(`document.querySelector('#rdv-print')?.remove();document.querySelector('#v-pj .pp2 [data-f]').click()`);

  await clickAction(original, 'add');
  await waitFor(`document.querySelector('#v-pj .pp2 [data-move]')`, 'réouverture du panneau');
  await evaluate(`document.querySelector('#v-pj .pp2 [data-move]').click()`);
  await waitFor(`document.querySelector('[data-date][value="${DATE}"]')`, 'formulaire de déplacement');
  await evaluate(`(()=>{document.querySelector('[data-date]').value=${JSON.stringify(MOVED_DATE)};document.querySelector('[data-time]').value='10:15';document.querySelector('[data-cab]').value='Presso';document.querySelector('[data-yes]').click();return true})()`);
  await waitFor(`window.RelookingBusiness.state.appointments.some(x=>x.movedFrom===${JSON.stringify(original.source_ref)} && x.date===${JSON.stringify(MOVED_DATE)} && x.start===615)`, 'nouveau rendez-vous déplacé');
  let serverRows = await rows();
  moved = serverRows.find(row => metadata(row).movedFrom === original.source_ref);
  const originalAfterMove = serverRows.find(row => row.id === original.id);
  check('Le déplacement crée un rendez-vous distinct à la nouvelle date', moved && moved.id !== original.id && String(moved.starts_at).startsWith(MOVED_DATE) && moved.status === 'planned', moved && { id: moved.id, startsAt: moved.starts_at, status: moved.status });
  check('L’original reste à sa date de création avec le statut Annulé', originalAfterMove && String(originalAfterMove.starts_at).startsWith(DATE) && originalAfterMove.status === 'cancelled', originalAfterMove && { id: originalAfterMove.id, startsAt: originalAfterMove.starts_at, status: originalAfterMove.status });
  check('Les métadonnées relient l’original barré et son déplacement', metadata(originalAfterMove).movedTo?.sourceRef === moved.source_ref && metadata(moved).movedFrom === original.source_ref, { original: metadata(originalAfterMove).movedTo, movedFrom: metadata(moved).movedFrom });

  await goDate(DATE, originalAfterMove);
  const struck = await evaluate(`(()=>{const el=[...document.querySelectorAll('#v-pj .rv.mine')].find(x=>x.dataset.id===${JSON.stringify(localId(originalAfterMove))});const name=el?.querySelector(':scope > div');return {cancelled:el?.classList.contains('rv-cancelled'),decoration:name?getComputedStyle(name).textDecorationLine:'',status:window.RB_STATUS?.[${JSON.stringify(original.source_ref)}]}})()`);
  check('Le rendez-vous original demeure visible et barré dans le planning', struck.cancelled && struck.decoration.includes('line-through') && struck.status === 'cancelled', struck);
  await screenshot('02-original-barre');

  await goDate(MOVED_DATE, moved);
  check('La nouvelle date contient le rendez-vous déplacé actif', await evaluate(`(()=>{const el=[...document.querySelectorAll('#v-pj .rv.mine')].find(x=>x.dataset.id===${JSON.stringify(localId(moved))});return Boolean(el && !el.classList.contains('rv-cancelled'))})()`));
  await clickAction(moved, 'add');
  await waitFor(`document.querySelector('#v-pj .pp2 [data-st]')`, 'statut du rendez-vous déplacé');
  await evaluate(`document.querySelector('#v-pj .pp2 [data-st]').click()`);
  await waitFor(`document.querySelector('[data-o="Présent"]')`, 'choix de statut');
  const statusOptions = await evaluate(`[...document.querySelectorAll('[data-o]')].map(x=>x.dataset.o)`);
  check('Le sélecteur propose les statuts de la capture', ['Présent', 'Pas venu, pas prévenu', 'Annulé', 'RDV offert'].every(x => statusOptions.includes(x)), statusOptions);
  await evaluate(`document.querySelector('[data-o="Présent"]').click()`);
  await waitFor(`[...document.querySelectorAll('[data-e]')].some(x=>x.textContent==='Effectué')`, 'validation du statut');
  await evaluate(`[...document.querySelectorAll('[data-e]')].find(x=>x.textContent==='Effectué').click()`);
  await evaluate(`document.querySelector('#v-pj .pp2 [data-ok]').click()`);
  await waitFor(`window.RB_STATUS?.[${JSON.stringify(moved.source_ref)}]==='Présent'`, 'statut Présent enregistré');
  check('La coche verte enregistre le statut choisi', true);

  await clickAction(moved, 'add');
  await waitFor(`document.querySelector('#v-pj .pp2 [data-cancel]')`, 'croix rouge du rendez-vous déplacé');
  await evaluate(`document.querySelector('#v-pj .pp2 [data-cancel]').click()`);
  await waitFor(`window.RB_STATUS?.[${JSON.stringify(moved.source_ref)}]==='cancelled'`, 'annulation par la croix rouge');
  serverRows = await rows();
  moved = serverRows.find(row => row.id === moved.id);
  check('La croix rouge annule le rendez-vous sans effacer son historique', moved.status === 'cancelled' && String(moved.starts_at).startsWith(MOVED_DATE), { id: moved.id, status: moved.status, startsAt: moved.starts_at });
  await waitFor(`[...document.querySelectorAll('#v-pj .rv.mine')].some(x=>x.dataset.id===${JSON.stringify(localId(moved))}&&x.classList.contains('rv-cancelled'))`, 'rendez-vous annulé barré');
  await evaluate(`[...document.querySelectorAll('#v-pj .rv.mine')].find(x=>x.dataset.id===${JSON.stringify(localId(moved))})?.scrollIntoView({block:'center'})`);
  await screenshot('03-rendez-vous-annule');
}

async function cleanup() {
  const errors = [];
  try {
    const remaining = clientId ? await rows() : [];
    for (const row of remaining) {
      try { await api('/api/business/appointments/' + row.id, { method: 'DELETE' }); }
      catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
      if (String(row.source_ref || '').startsWith('LOCAL:')) {
        try { await api('/api/business/appointments/' + row.id + '/permanent?sourceRef=' + encodeURIComponent(row.source_ref), { method: 'DELETE' }); }
        catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
      } else errors.push('Référence de test non locale : ' + row.source_ref);
    }
    if (clientId) {
      try { await api('/api/business/clients/' + clientId, { method: 'DELETE' }); }
      catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
    }
    const remainingAppointments = clientId ? await rows() : [];
    const activeClients = [];
    for (let offset = 0; offset < 5000; offset += 100) {
      const batch = (await api('/api/business/clients?limit=100&offset=' + offset)).items || [];
      activeClients.push(...batch.filter(x => String(x.id) === String(clientId) || JSON.stringify(x).includes(MARKER)));
      if (batch.length < 100) break;
    }
    report.cleanupDetails = { remainingAppointments: remainingAppointments.map(x => x.id), remainingActiveClients: activeClients.map(x => x.id) };
    if (remainingAppointments.length || activeClients.length) errors.push('Données de test restantes : ' + JSON.stringify(report.cleanupDetails));
    report.cleaned = errors.length === 0;
  } catch (error) { errors.push(error.message); }
  if (errors.length) report.cleanupErrors = errors;
}

(async () => {
  try { await run(); }
  catch (error) { report.error = error.stack || error.message; console.error('FAIL', error.message); }
  finally {
    if (token) { try { await cleanup(); console.log('CLEANUP', JSON.stringify({ cleaned: report.cleaned, details: report.cleanupDetails, errors: report.cleanupErrors })); } catch (error) { report.cleanupFatal = error.message; } }
    const meaningfulConsole = report.consoleErrors.filter(x => !/favicon|net::ERR_ABORTED/i.test(x));
    const meaningfulHttp = report.httpErrors.filter(x => x.status !== 404 || !/favicon/i.test(x.url));
    report.finalChecks = { noExceptions: report.exceptions.length === 0, noConsoleErrors: meaningfulConsole.length === 0, noHttpErrors: meaningfulHttp.length === 0 };
    report.ok = !report.error && report.cleaned && Object.values(report.finalChecks).every(Boolean);
    try { if (ws?.readyState === WebSocket.OPEN) await send('Browser.close'); } catch {}
    try { ws?.close(); } catch {}
    if (chrome && chrome.exitCode == null) { chrome.kill(); await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), sleep(5000)]); }
    fs.rmSync(PROFILE, { recursive: true, force: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ok: report.ok, checks: report.checks.length, cleaned: report.cleaned, report: OUT }));
  }
  process.exitCode = report.ok ? 0 : 1;
})();
