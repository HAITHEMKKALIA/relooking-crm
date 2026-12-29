'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = __dirname;
const BACKEND = fs.readFileSync(path.join(ROOT, 'backend-url.txt'), 'utf8').trim().replace(/\/+$/, '');
const APP_URL = process.env.PLANNING_APP_URL || 'http://127.0.0.1:7111/app.html#pj';
const OUT_DIR = path.join(ROOT, 'planning-actions-validation');
const OUT = path.join(OUT_DIR, process.env.PLANNING_REPORT_NAME || 'local-report.json');
const PROFILE = path.join(ROOT, '.tmp-planning-actions-profile');
const MARKER = 'TEST-CLIENT-SYNC-' + new Date().toISOString().replace(/\D/g, '').slice(0, 17);
const INVOICE_REF = '99' + String(Date.now()).slice(-9);
const DATE = '2026-12-26';
const report = { appUrl: APP_URL, marker: MARKER, invoiceRef: INVOICE_REF, checks: [], consoleErrors: [], exceptions: [], httpErrors: [], cleaned: false, ok: false };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let token = '', clientId = null, invoiceId = null, originalAppointment = null, addedAppointment = null;
let chrome, ws, nextId = 0;
const pending = new Map();
let cashBaseline = null;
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
async function screenshot(name) {
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(OUT_DIR, name + '.png'), Buffer.from(shot.data, 'base64'));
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
  await evaluate(`window.confirm=()=>true`);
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
async function choosePrestation() {
  return evaluate(`(()=>{const service=${JSON.stringify(process.env.TEST_SERVICE_NAME || '')};const pt=document.querySelector('#rm-pt');const matching=[...pt.options].find(o=>o.value==='Minceur')||[...pt.options].find(o=>o.value);pt.value=matching.value;pt.dispatchEvent(new Event('change',{bubbles:true}));const pr=document.querySelector('#rm-pr');let option=[...pr.options].find(o=>o.value.startsWith(service+' - ('))||[...pr.options].find(o=>o.value);if(!option)throw new Error('Prestation introuvable');pr.value=option.value;pr.dispatchEvent(new Event('change',{bubbles:true}));return {type:pt.value,prestation:pr.value}})()`);
}
async function run() {
  const auth = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ login: process.env.RELOOKING_LOGIN, password: process.env.RELOOKING_PASSWORD }) });
  token = auth.token;
  cashBaseline = await api('/api/business/cash/summary');
  const client = await api('/api/business/clients', { method: 'POST', body: JSON.stringify({ kind: 'Client', civility: 'Mme', lastName: MARKER, firstName: 'Synthétique', phone: '00000000', origin: 'Test', notes: MARKER }) }, [201]);
  clientId = client.id;
  const services = (await api('/api/business/services')).items || [];
  const service = services.find(x => x.name === 'Bilan sans soins') || services.find(x => x.name === 'Presso séance isolée') || services[0];
  if (!service) throw new Error('Aucune prestation serveur');
  process.env.TEST_SERVICE_NAME = service.name;
  const sourceRef = 'LOCAL:' + MARKER + '-RDV-ORIGINAL';
  originalAppointment = await api('/api/business/appointments', { method: 'POST', body: JSON.stringify({
    sourceRef, clientId, serviceId: service.id, employeeName: 'FAT Fat', startsAt: DATE + ' 08:00:00', endsAt: DATE + ' 09:00:00', status: 'planned', room: 'Presso',
    notes: '[CRM_META]' + JSON.stringify({ client: MARKER + ' Synthétique', type: 'Rendez-vous', pt: 'Minceur', presta: service.name, fac: 'Non', facn: '', ent: false, mail: 'Non' }) + '\n' + MARKER
  }) }, [201]);
  originalAppointment.localId = sourceRef.startsWith('LOCAL:') ? sourceRef.slice(6) : 'srv-' + originalAppointment.id;
  createdSourceRefs.add(sourceRef);
  const invoice = await api('/api/business/invoices/by-number/' + encodeURIComponent(INVOICE_REF), { method: 'PUT', body: JSON.stringify({
    isNew: true, issuedAt: '2026-12-24', employeeName: 'FAT Fat', clientId,
    client: { lastName: MARKER, firstName: 'Synthétique', phone: '00000000' },
    items: [{ label: service.name, quantity: 1, unitPriceTtc: 100, discountTtc: 0, taxRate: 19, sessions: 1, discountText: '-', unitPriceHt: 84.034, lineTotalTtc: 100 }],
    subtotalHt: 84.034, taxAmount: 15.966, totalTtc: 100, paidTtc: 0, method: 'Espèce', note: 'TEST-FACTURE-' + MARKER
  }) }, [201]);
  invoiceId = invoice.id;

  await startBrowser();
  await goPlanning();
  check('€ rouge initialement : aucune facture liée', await euroState() === 'red', await euroState());
  const buttons = await evaluate(`(()=>{const el=[...document.querySelectorAll('#v-pj .rv.mine')].find(x=>x.dataset.id===${JSON.stringify(originalAppointment.localId)});return ['pay','ed','add','del'].map(a=>({action:a,exists:!!el?.querySelector('[data-mine="'+a+'"]'),title:el?.querySelector('[data-mine="'+a+'"]')?.title||''}))})()`);
  check('Les boutons €, Modifier, Ajouter et Supprimer sont visibles', buttons.every(x => x.exists && x.title), buttons);
  await screenshot('01-euro-rouge');

  await clickOriginal('ed');
  await waitFor(`document.querySelector('#rdvm')?.style.display==='block' && document.querySelector('#rm-facn')`, 'modification du rendez-vous');
  check('✎ ouvre le vrai formulaire de modification', await evaluate(`document.querySelector('[data-rm="ok"]').textContent==='Modifier' && document.querySelector('#rm-cq').value.includes(${JSON.stringify(MARKER)})`));
  await evaluate(`(()=>{const yes=document.querySelector('input[name="rm-fac"][value="Oui"]');yes.checked=true;yes.dispatchEvent(new Event('change',{bubbles:true}));const ref=document.querySelector('#rm-facn');ref.value=${JSON.stringify(INVOICE_REF)};ref.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-rm="ok"]').click();return true})()`);
  try {
    await waitFor(`document.querySelector('#rdvm')?.style.display==='none' && ${JSON.stringify(originalAppointment.localId)} && [...document.querySelectorAll('#v-pj .rv.mine')].some(x=>x.dataset.id===${JSON.stringify(originalAppointment.localId)}&&x.querySelector('[data-mine="pay"].y'))`, '€ orange après facture établie', 15000);
  } catch (error) {
    report.orangeFailure = {
      ui: await evaluate(`({hash:location.hash,modal:document.querySelector('#rdvm')?.style.display,toast:document.querySelector('#rmtoast')?.textContent,invoiceToast:document.querySelector('#fxt')?.textContent,ref:document.querySelector('#rm-facn')?.value,yes:document.querySelector('input[name="rm-fac"][value="Oui"]')?.checked,invoiceKnown:!!window.FXR?.inv(${JSON.stringify(INVOICE_REF)}),invoiceClient:(()=>{const i=window.FXR?.inv(${JSON.stringify(INVOICE_REF)});return i?i.nom+' '+i.prenom:null})(),cards:[...document.querySelectorAll('#v-pj .rv.mine')].filter(x=>x.innerText.includes(${JSON.stringify(MARKER)})).map(x=>({id:x.dataset.id,euro:x.querySelector('[data-mine="pay"]')?.className}))})`),
      server: (await appointmentRows()).map(x => ({ id: x.id, sourceRef: x.source_ref, invoiceNumber: x.invoice_number, invoiceTotal: x.invoice_total_ttc, invoicePaid: x.invoice_paid_ttc, planningState: x.planning_payment_state, meta: metadata(x) }))
    };
    await screenshot('echec-orange-diagnostic');
    throw error;
  }
  check('Facture déjà établie = Oui donne immédiatement € orange, sans paiement', await euroState() === 'orange');
  let rows = await appointmentRows();
  check('Le serveur conserve Oui et le numéro de facture', metadata(rows.find(x => x.id === originalAppointment.id)).fac === 'Oui' && metadata(rows.find(x => x.id === originalAppointment.id)).facn === INVOICE_REF, metadata(rows.find(x => x.id === originalAppointment.id)));
  await screenshot('02-euro-orange-facture-etablie');

  await clickOriginal('pay');
  await waitFor(`location.hash==='#fxv' && document.querySelector('#v-fxv')?.innerText.includes(${JSON.stringify(INVOICE_REF)})`, 'consultation de la facture depuis €');
  check('€ ouvre la facture et la gestion des paiements', await evaluate(`[...document.querySelectorAll('#v-fxv [data-act="ed"]')].some(x=>/paiement/i.test(x.textContent))`));
  await screenshot('03-facture-depuis-planning');
  await evaluate(`[...document.querySelectorAll('#v-fxv [data-act="ed"]')].find(x=>/paiement/i.test(x.textContent)).click()`);
  await waitFor(`document.querySelector('#v-fxe.on [data-w="paid"]')`, 'édition du paiement');
  await evaluate(`(()=>{const paid=document.querySelector('#v-fxe [data-w="paid"]');paid.value='100';paid.dispatchEvent(new Event('input',{bubbles:true}));const just=document.querySelector('#v-fxe [data-w="just"]');just.value=${JSON.stringify(MARKER + ' règlement total')};just.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#v-fxe [data-act="esave"]').click();return true})()`);
  await waitFor(`(async()=>{const rows=await window.api('/api/business/appointments');const r=rows.items.find(x=>String(x.id)===${JSON.stringify(String(originalAppointment.id))});return r && Number(r.invoice_paid_ttc)>=100 && window.RelookingBusiness.state.appointments.find(x=>String(x.serverId)===${JSON.stringify(String(originalAppointment.id))})?.invoicePaidTtc>=100})()`, 'règlement total propagé au planning');
  await goPlanning();
  check('Le paiement total fait passer € au vert', await euroState() === 'green', await euroState());
  await screenshot('04-euro-vert-paiement-total');

  await clickOriginal('ed');
  await waitFor(`document.querySelector('#rdvm')?.style.display==='block'`, 'réouverture modification');
  const cleared = await evaluate(`(()=>{const no=document.querySelector('input[name="rm-fac"][value="Non"]');no.checked=true;no.dispatchEvent(new Event('change',{bubbles:true}));return document.querySelector('#rm-facn').value})()`);
  check('La sélection Non efface immédiatement le numéro résiduel', cleared === '', cleared);
  await evaluate(`document.querySelector('[data-rm="ok"]').click()`);
  await waitFor(`document.querySelector('#rdvm')?.style.display==='none' && [...document.querySelectorAll('#v-pj .rv.mine')].some(x=>x.dataset.id===${JSON.stringify(originalAppointment.localId)}&&x.querySelector('[data-mine="pay"].r'))`, 'retour au rouge après Non');
  check('Facture déjà établie = Non ramène € au rouge', await euroState() === 'red');
  rows = await appointmentRows();
  check('Non est enregistré sans numéro de facture résiduel', metadata(rows.find(x => x.id === originalAppointment.id)).fac === 'Non' && !metadata(rows.find(x => x.id === originalAppointment.id)).facn, metadata(rows.find(x => x.id === originalAppointment.id)));
  await clickOriginal('pay');
  check('€ sans facture affiche une explication au lieu d’une action morte', await evaluate(`document.querySelector('#rmtoast').textContent.includes('Aucune facture liée')`));

  await clickOriginal('add');
  await waitFor(`document.querySelector('#rdvm')?.style.display==='block' && document.querySelector('[data-rm="ok"]')?.textContent==='Ajouter'`, 'nouveau rendez-vous prérempli');
  check('＋ préremplit le client sans facture ni identifiant de l’original', await evaluate(`document.querySelector('#rm-cq').value===${JSON.stringify(MARKER + ' Synthétique')} && document.querySelector('#rm-facn').value==='' && !document.querySelector('[data-rm="del"]')`));
  await choosePrestation();
  await evaluate(`document.querySelector('[data-rm="ok"]').click()`);
  await waitFor(`document.querySelector('#rdvm')?.style.display==='none'`, 'enregistrement du nouvel élément');
  await waitFor(`window.RelookingBusiness.state.appointments.filter(x=>String(x.client)===${JSON.stringify(MARKER + ' Synthétique')}).length===2`, 'deux rendez-vous distincts');
  rows = await appointmentRows();
  const active = rows.filter(x => x.status !== 'cancelled');
  check('＋ crée un nouvel enregistrement sans écraser l’original', active.length === 2 && active.some(x => x.id !== originalAppointment.id) && active.some(x => x.id === originalAppointment.id && metadata(x).fac === 'Non'), active.map(x => ({ id: x.id, sourceRef: x.source_ref, meta: metadata(x) })));
  addedAppointment = active.find(x => x.id !== originalAppointment.id);
  if (addedAppointment?.source_ref) createdSourceRefs.add(addedAppointment.source_ref);
  await screenshot('05-nouveau-rendez-vous-ajoute');
  await evaluate(`(()=>{const sourceRef=${JSON.stringify(addedAppointment.source_ref)};const id=sourceRef.startsWith('LOCAL:')?sourceRef.slice(6):'srv-'+${JSON.stringify(String(addedAppointment.id))};const el=[...document.querySelectorAll('#v-pj .rv.mine')].find(x=>x.dataset.id===id);if(!el)throw new Error('Nouveau RDV absent du planning');el.querySelector('[data-mine="del"]').click();return true})()`);
  await waitFor(`![...document.querySelectorAll('#v-pj .rv.mine')].some(x=>x.dataset.id===${JSON.stringify(addedAppointment.source_ref.startsWith('LOCAL:') ? addedAppointment.source_ref.slice(6) : 'srv-' + addedAppointment.id)})`, 'suppression du rendez-vous ajouté');
  check('Le rendez-vous ajouté peut être supprimé', true);
}

async function cleanup() {
  const errors = [];
  try {
    for (const appointment of [addedAppointment, originalAppointment]) {
      if (!appointment) continue;
      try { await api('/api/business/appointments/' + appointment.id, { method: 'DELETE' }); }
      catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
      try { await api('/api/business/appointments/' + appointment.id + '/permanent?sourceRef=' + encodeURIComponent(appointment.source_ref), { method: 'DELETE' }); }
      catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
    }
    if (invoiceId) {
      try { await api('/api/business/invoices/' + invoiceId + '/test-cleanup', { method: 'DELETE' }); }
      catch (error) { errors.push(error.message); }
    }
    let testDataDeleted = false;
    try { await api('/api/business/test-data/' + encodeURIComponent(MARKER), { method: 'DELETE' }); testDataDeleted = true; }
    catch (error) {
      if (/test_data_has_business_links/.test(error.message)) report.auditNote = 'Mouvement de règlement annulé conservé pour audit ; suppression du client actif appliquée séparément.';
      else errors.push(error.message);
    }
    if (!testDataDeleted && clientId) {
      try { await api('/api/business/clients/' + clientId, { method: 'DELETE' }); }
      catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
    }
    const rows = (await api('/api/business/appointments')).items || [];
    const remainingAppointments = rows.filter(x => String(x.client_id) === String(clientId) || [...createdSourceRefs].includes(x.source_ref));
    const invoices = (await api('/api/business/invoices?full=1')).items || [];
    const remainingInvoices = invoices.filter(x => String(x.id) === String(invoiceId) || JSON.stringify(x).includes(MARKER) || String(x.invoice_number) === INVOICE_REF);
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
