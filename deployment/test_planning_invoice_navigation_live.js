'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = __dirname;
const BACKEND = fs.readFileSync(path.join(ROOT, 'backend-url.txt'), 'utf8').trim().replace(/\/+$/, '');
const APP_URL = process.env.PLANNING_APP_URL || 'http://127.0.0.1:7111/app.html#pj';
const OUT_DIR = path.join(ROOT, 'planning-invoice-navigation');
const OUT = path.join(OUT_DIR, process.env.PLANNING_REPORT_NAME || 'local-report.json');
const PROFILE = path.join(ROOT, '.tmp-planning-invoice-profile');
const MARKER = 'TEST-CLIENT-SYNC-EURO-' + new Date().toISOString().replace(/\D/g, '').slice(0, 17);
const DATE = '2026-12-26';
const report = { appUrl: APP_URL, marker: MARKER, checks: [], consoleErrors: [], exceptions: [], httpErrors: [], cleaned: false, ok: false };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let token = '', clientId = null, invoiceId = null, invoiceRef = '', originalAppointment = null, legacyAppointment = null;
let chrome, ws, nextId = 0, cashBaseline = null;
const pending = new Map();
const createdSourceRefs = new Set();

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
function metadata(row) {
  const notes = String(row?.notes || '');
  if (!notes.startsWith('[CRM_META]')) return {};
  try { return JSON.parse(notes.slice(10).split('\n')[0]); } catch { return {}; }
}
async function appointmentRows() {
  const rows = (await api('/api/business/appointments')).items || [];
  return rows.filter(row => String(row.client_id) === String(clientId));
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: APP_URL });
  await waitFor(`document.readyState==='complete' && document.querySelector('#auth-login')`, 'page de connexion');
  await evaluate(`(()=>{document.querySelector('#auth-login').value=${JSON.stringify(process.env.RELOOKING_LOGIN)};document.querySelector('#auth-password').value=${JSON.stringify(process.env.RELOOKING_PASSWORD)};document.querySelector('#auth-submit').click();window.confirm=()=>true;return true})()`);
  await waitFor(`window.RelookingBusiness?.state?.appointments?.some(x=>String(x.serverId)===${JSON.stringify(String(originalAppointment.id))})`, 'authentification et rendez-vous de test');
}
async function goPlanning() {
  await evaluate(`window.planGo(${JSON.stringify(DATE)})`);
  await waitFor(`document.querySelector('#v-pj.on') && [...document.querySelectorAll('#v-pj .rv.mine')].some(x=>x.dataset.id===${JSON.stringify(originalAppointment.localId)})`, 'planning du rendez-vous');
}
async function euroState() {
  return evaluate(`(()=>{const el=[...document.querySelectorAll('#v-pj .rv.mine')].find(x=>x.dataset.id===${JSON.stringify(originalAppointment.localId)});const e=el?.querySelector('[data-mine="pay"]');return e?({r:'red',y:'orange',g:'green'}[e.className]||e.className):null})()`);
}
async function clickOriginal(action) {
  await evaluate(`(()=>{const el=[...document.querySelectorAll('#v-pj .rv.mine')].find(x=>x.dataset.id===${JSON.stringify(originalAppointment.localId)});const b=el?.querySelector('[data-mine="${action}"]');if(!b)throw new Error('Bouton ${action} absent');b.click();return true})()`);
}
async function createAppointment(sourceRef, start, fac, facn) {
  const service = (await api('/api/business/services')).items.find(x => x.name === 'Presso séance isolée');
  const appointment = await api('/api/business/appointments', { method: 'POST', body: JSON.stringify({
    sourceRef, clientId, serviceId: service.id, employeeName: 'FAT Fat', startsAt: DATE + ' ' + start, endsAt: DATE + ' ' + (start === '08:00:00' ? '09:00:00' : '11:00:00'), status: 'planned', room: 'Presso',
    notes: '[CRM_META]' + JSON.stringify({ client: MARKER + ' Synthétique', type: 'Rendez-vous', pt: 'Minceur', presta: service.name, fac, facn, ent: false, mail: 'Non' }) + '\n' + MARKER
  }) }, [201]);
  createdSourceRefs.add(sourceRef);
  return appointment;
}
async function run() {
  const auth = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ login: process.env.RELOOKING_LOGIN, password: process.env.RELOOKING_PASSWORD }) });
  token = auth.token;
  cashBaseline = await api('/api/business/cash/summary');
  const client = await api('/api/business/clients', { method: 'POST', body: JSON.stringify({ kind: 'Client', civility: 'Mme', lastName: MARKER, firstName: 'Synthétique', phone: '00000000', origin: 'Test', notes: MARKER }) }, [201]);
  clientId = client.id;
  const sourceRef = 'LOCAL:' + MARKER + '-RDV';
  originalAppointment = await createAppointment(sourceRef, '08:00:00', 'Non', '');
  originalAppointment.localId = sourceRef.slice(6);

  await startBrowser();
  await goPlanning();
  check('Le rendez-vous sans facture démarre avec € rouge', await euroState() === 'red', await euroState());
  await clickOriginal('pay');
  await waitFor(`location.hash==='#fac' && document.querySelector('#v-fac.on #fac_client_name')`, 'nouvelle facture préremplie');
  const prefill = await evaluate(`({client:document.querySelector('#fac_client_name').value,clientId:document.querySelector('#fac_client_id').value,lines:[...document.querySelectorAll('#v-fac [data-fpf]')].map(x=>x.value),employee:document.querySelector('#fac_employee').value})`);
  check('Rouge ouvre Facturer avec le bon client et la prestation', prefill.client.includes(MARKER) && String(prefill.clientId) === String(clientId), prefill);
  const formText = await evaluate(`document.querySelector('#v-fac').innerText`);
  check('La prestation du rendez-vous est présente dans la nouvelle facture', formText.includes('Presso séance isolée'));

  await evaluate(`(()=>{const emp=document.querySelector('#fac_employee');emp.value='FAT Fat';emp.dispatchEvent(new Event('change',{bubbles:true}));const pay=document.querySelector('#fac_pay');pay.value='Espèce';pay.dispatchEvent(new Event('change',{bubbles:true}));const paid=document.querySelector('#fac_paid');paid.value='40';paid.dispatchEvent(new Event('input',{bubbles:true}));const originalCreate=window.FXR.create;window.FXR.create=data=>originalCreate({...data,comment:'TEST-FACTURE-'+${JSON.stringify(MARKER)}});document.querySelector('[data-fac-action="save"]').click();return true})()`);
  await waitFor(`location.hash==='#fxv' && document.querySelector('#v-fxv')?.innerText.includes(${JSON.stringify(MARKER)})`, 'facture créée depuis le planning');
  invoiceRef = await evaluate(`document.querySelector('#v-fxv').innerText.match(/Facture n°\\s*([0-9]+)/)?.[1]||''`);
  check('Une référence de facture réelle est créée', Boolean(invoiceRef), invoiceRef);
  let invoices = (await api('/api/business/invoices?full=1')).items || [];
  let invoice = invoices.find(x => String(x.invoice_number) === invoiceRef && String(x.client_id) === String(clientId));
  invoiceId = invoice?.id || null;
  check('La facture et son avance sont persistées sur le serveur', invoice && Number(invoice.paid_ttc) === 40 && Number(invoice.total_ttc) > 40, invoice && { id: invoice.id, total: invoice.total_ttc, paid: invoice.paid_ttc });
  let rows = await appointmentRows();
  const linked = rows.find(x => x.id === originalAppointment.id);
  check('Le rendez-vous conserve Oui et le numéro après création', metadata(linked).fac === 'Oui' && String(metadata(linked).facn) === invoiceRef, metadata(linked));

  const legacyRaw = { ...(await appointmentRows()).find(x => x.id === originalAppointment.id), id: -1, source_ref: 'RDV:' + MARKER + '-LEGACY', starts_at: DATE + ' 10:00:00', ends_at: DATE + ' 11:00:00' };
  await goPlanning();
  check('La facture avec avance fait passer € à orange', await euroState() === 'orange', await euroState());
  await clickOriginal('pay');
  await waitFor(`location.hash==='#fxe' && document.querySelector('#v-fxe.on')`, 'modification depuis € orange');
  check('Orange ouvre la bonne facture en modification', await evaluate(`document.querySelector('#v-fxe').innerText.includes(${JSON.stringify(invoiceRef)}) && document.querySelector('#v-fxe').innerText.includes(${JSON.stringify(MARKER)})`));
  await evaluate(`(async()=>{await window.RelookingBusiness.loadAppointments();window.RelookingBusiness.state.appointmentRecords.push(${JSON.stringify(legacyRaw)});await openRdvInvoice({dataset:{src:${JSON.stringify(legacyRaw.source_ref)}}});return true})()`);
  await waitFor(`location.hash==='#fxe' && document.querySelector('#v-fxe.on')`, 'modification depuis un rendez-vous historique');
  check('Le même comportement orange fonctionne pour les rendez-vous historiques', await evaluate(`document.querySelector('#v-fxe').innerText.includes(${JSON.stringify(invoiceRef)})`));

  await evaluate(`(()=>{const paid=document.querySelector('#v-fxe [data-w="paid"]');paid.value=${JSON.stringify(String(invoice.total_ttc))};paid.dispatchEvent(new Event('input',{bubbles:true}));const just=document.querySelector('#v-fxe [data-w="just"]');just.value=${JSON.stringify(MARKER + ' règlement total')};just.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#v-fxe [data-act="esave"]').click();return true})()`);
  await waitFor(`location.hash==='#fxv' && document.querySelector('#v-fxv')?.innerText.includes(${JSON.stringify(invoiceRef)})`, 'règlement total enregistré');
  invoices = (await api('/api/business/invoices?full=1')).items || [];
  invoice = invoices.find(x => String(x.id) === String(invoiceId));
  check('Le paiement total est persisté', Number(invoice.paid_ttc) >= Number(invoice.total_ttc) && invoice.status === 'paid', { paid: invoice.paid_ttc, total: invoice.total_ttc, status: invoice.status });
  await goPlanning();
  check('La totalité payée fait passer € au vert', await euroState() === 'green', await euroState());
  await clickOriginal('pay');
  await waitFor(`location.hash==='#fxv' && document.querySelector('#v-fxv.on')`, 'consultation depuis € vert');
  const detail = await evaluate(`document.querySelector('#v-fxv').innerText`);
  check('Vert ouvre la consultation de la facture soldée', detail.includes(invoiceRef) && detail.includes(MARKER));
  const sessionDebug = await evaluate(`(()=>{const section=[...document.querySelectorAll('#v-fxv section.p')].find(x=>x.innerText.toLocaleLowerCase().includes('séances correspondantes'));return {text:section?.innerText||'',linked:window.RelookingBusiness.state.appointments.filter(x=>String(x.facn||x.invoiceNumber||'')===${JSON.stringify(invoiceRef)}).map(x=>({date:x.date,start:x.start,presta:x.presta,status:x.status,facn:x.facn}))}})()`);
  const normalizedDetail = detail.toLocaleLowerCase();
  check('La consultation contient la prestation et le rendez-vous lié', normalizedDetail.includes('séances correspondantes à cette facture') && normalizedDetail.includes('presso séance isolée') && detail.includes('26/12/2026 08:00'), sessionDebug);

  await evaluate(`(async()=>{const r=window.RelookingBusiness.state.appointments.find(x=>String(x.serverId)===${JSON.stringify(String(originalAppointment.id))});await openRdvRecord({...r,fac:'Non',facn:'',invoiceNumber:'',invoiceId:null,invoiceTotalTtc:null,invoicePaidTtc:0,invoiceStatus:'',advanceRemainingTtc:25});return true})()`);
  await waitFor(`location.hash==='#fac' && document.querySelector('#v-fac.on')`, 'avance sans facture');
  check('Orange sans numéro ouvre une nouvelle facture préremplie', await evaluate(`document.querySelector('#fac_client_name').value.includes(${JSON.stringify(MARKER)})`));
  await evaluate(`document.querySelector('[data-fac-action="cancel"]').click()`);
}

async function cleanup() {
  const errors = [];
  try {
    for (const appointment of [legacyAppointment, originalAppointment]) {
      if (!appointment) continue;
      try { await api('/api/business/appointments/' + appointment.id, { method: 'DELETE' }); } catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
      try { await api('/api/business/appointments/' + appointment.id + '/permanent?sourceRef=' + encodeURIComponent(appointment.source_ref), { method: 'DELETE' }); } catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
    }
    if (invoiceId) {
      const movements = (await api('/api/business/cash/movements?q=' + encodeURIComponent('Facture ' + invoiceRef) + '&limit=200&includeVoided=0')).items || [];
      for (const movement of movements.filter(x => String(x.invoiceId) === String(invoiceId))) {
        try { await api('/api/business/cash/movements/' + movement.id, { method: 'DELETE' }); } catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
      }
      try { await api('/api/business/invoices/' + invoiceId + '/test-cleanup', { method: 'DELETE' }); } catch (error) { errors.push(error.message); }
    }
    let testDataDeleted = false;
    try { await api('/api/business/test-data/' + encodeURIComponent(MARKER), { method: 'DELETE' }); testDataDeleted = true; }
    catch (error) { if (!/test_data_has_business_links/.test(error.message)) errors.push(error.message); }
    if (!testDataDeleted && clientId) {
      try { await api('/api/business/clients/' + clientId, { method: 'DELETE' }); } catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
    }
    const rows = (await api('/api/business/appointments')).items || [];
    const remainingAppointments = rows.filter(x => String(x.client_id) === String(clientId) || [...createdSourceRefs].includes(x.source_ref));
    const invoices = (await api('/api/business/invoices?full=1')).items || [];
    const remainingInvoices = invoices.filter(x => String(x.id) === String(invoiceId) || String(x.invoice_number) === invoiceRef);
    const activeClients = [];
    for (let offset = 0; offset < 5000; offset += 100) {
      const batch = (await api('/api/business/clients?limit=100&offset=' + offset)).items || [];
      activeClients.push(...batch.filter(x => String(x.id) === String(clientId) || JSON.stringify(x).includes(MARKER)));
      if (batch.length < 100) break;
    }
    const cashAfter = await api('/api/business/cash/summary');
    report.cleanupDetails = { remainingAppointments: remainingAppointments.map(x => x.id), remainingInvoices: remainingInvoices.map(x => x.id), remainingActiveClients: activeClients.map(x => x.id), cashReturnedToBaseline: JSON.stringify(cashAfter) === JSON.stringify(cashBaseline) };
    if (remainingAppointments.length || remainingInvoices.length || activeClients.length || JSON.stringify(cashAfter) !== JSON.stringify(cashBaseline)) errors.push('Résidus actifs ou trésorerie modifiée: ' + JSON.stringify(report.cleanupDetails));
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
