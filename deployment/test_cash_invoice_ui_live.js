'use strict';

// Test réel, sans bibliothèque externe : API publiée + Chrome via CDP.
// La facture synthétique vaut 60 DT, l'UI ajoute une prestation de 40 DT, puis 40 + 60 DT sont encaissés.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = __dirname;
const BACKEND = fs.readFileSync(path.join(ROOT, 'backend-url.txt'), 'utf8').trim().replace(/\/+$/, '');
const APP_URL = process.env.TEST_APP_URL || 'http://127.0.0.1:7111/app.html#lf';
const OUT_DIR = path.join(ROOT, 'cash-invoice-validation');
const OUT = path.join(OUT_DIR, process.env.TEST_REPORT_NAME || 'local-report.json');
const PROFILE = path.join(ROOT, '.tmp-cash-invoice-profile');
const MARKER = 'TEST-CLIENT-SYNC-' + new Date().toISOString().replace(/\D/g, '').slice(0, 17);
const INVOICE_REF = '98' + String(Date.now()).slice(-9);
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tunis', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const report = { appUrl: APP_URL, marker: MARKER, invoiceRef: INVOICE_REF, checks: [], consoleErrors: [], exceptions: [], httpErrors: [], cleaned: false, ok: false };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let token = '', clientId = null, invoiceId = null, cashBaseline = null;
let chrome, ws, nextId = 0;
const pending = new Map();
const createdMovementIds = [];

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
  await waitFor(`window.FXR && window.FXR.inv(${JSON.stringify(INVOICE_REF)})`, 'authentification et facture de test');
  await evaluate(`window.confirm=()=>true`);
}
async function invoiceFromServer() {
  const rows = (await api('/api/business/invoices?full=1')).items || [];
  return rows.find(row => String(row.id) === String(invoiceId));
}
async function cashRows() {
  const result = await api('/api/business/cash/movements?q=' + encodeURIComponent('Facture ' + INVOICE_REF) + '&limit=200&includeVoided=0');
  return (result.items || []).filter(row => String(row.invoiceId) === String(invoiceId));
}
async function run() {
  const unauthenticated = await fetch(BACKEND + '/api/business/cash/movements?limit=1');
  check('Les mouvements restent protégés sans authentification', unauthenticated.status === 401, { status: unauthenticated.status });
  const origin = new URL(APP_URL).origin;
  const preflight = await fetch(BACKEND + '/api/business/cash/movements?limit=1', { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization,content-type' } });
  const allowOrigin = preflight.headers.get('access-control-allow-origin') || '';
  check('Le backend autorise l’origine réelle du frontend', [200, 204].includes(preflight.status) && (allowOrigin === origin || allowOrigin === '*'), { status: preflight.status, allowOrigin });
  const auth = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ login: process.env.RELOOKING_LOGIN, password: process.env.RELOOKING_PASSWORD }) });
  token = auth.token;
  cashBaseline = await api('/api/business/cash/summary');

  // Contrôles en lecture seule des exemples réels demandés.
  const real = (await api('/api/business/cash/movements?limit=200&includeVoided=0')).items || [];
  const realAdvance = real.find(row => Number(row.id) === 31394);
  const realSettlement = real.find(row => Number(row.id) === 31398);
  check('Mouvement réel 31394 présenté comme une avance BF pack1', realAdvance?.displayKind === 'client_advance' && /Avance sur facture n° 891/i.test(realAdvance?.displayDescription || '') && /BF pack1/i.test(realAdvance.displayDescription) && Number(realAdvance.amount) === 100, realAdvance && { amount: realAdvance.amount, displayKind: realAdvance.displayKind, displayDescription: realAdvance.displayDescription });
  check('Mouvement réel 31398 présenté comme le solde de la facture 882', realSettlement?.displayKind === 'client_payment' && /Solde de la facture n° 882/i.test(realSettlement?.displayDescription || '') && /pack tonification 1 mois promo/i.test(realSettlement.displayDescription) && Number(realSettlement.amount) === 300, realSettlement && { amount: realSettlement.amount, displayKind: realSettlement.displayKind, displayDescription: realSettlement.displayDescription });
  check('Les descriptions brutes et montants réels ne sont pas réécrits', /^OFFICIAL:SYNC:/.test(realAdvance.description) && /^OFFICIAL:SYNC:/.test(realSettlement.description));

  const client = await api('/api/business/clients', { method: 'POST', body: JSON.stringify({ kind: 'Client', civility: 'Mme', lastName: MARKER, firstName: 'Synthétique', phone: '00000000', origin: 'Test', notes: MARKER }) }, [201]);
  clientId = client.id;
  const invoice = await api('/api/business/invoices/by-number/' + encodeURIComponent(INVOICE_REF), { method: 'PUT', body: JSON.stringify({
    isNew: true, issuedAt: TODAY, employeeName: 'FAT Fat', clientId,
    client: { lastName: MARKER, firstName: 'Synthétique', phone: '00000000' },
    items: [{ label: 'Coaching diétetique', quantity: 1, unitPriceTtc: 60, discountTtc: 0, taxRate: 19, sessions: 1, discountText: '-', unitPriceHt: 50.420, lineTotalTtc: 60 }],
    subtotalHt: 50.420, taxAmount: 9.580, totalTtc: 60, paidTtc: 0, method: 'Espèce', note: 'TEST-FACTURE-' + MARKER
  }) }, [201]);
  invoiceId = invoice.id;

  await startBrowser();
  await evaluate(`window.FXR.edit(${JSON.stringify(INVOICE_REF)})`);
  await waitFor(`document.querySelector('#v-fxe.on [data-act="ladd"]')`, 'édition de la facture');
  await evaluate(`document.querySelector('#v-fxe [data-act="ladd"]').click()`);
  await waitFor(`document.querySelector('#v-fxe [data-pick-type]')`, 'sélecteur du type de prestation');
  check('Le bouton + Ajouter une prestation ouvre les deux listes', await evaluate(`!!document.querySelector('#v-fxe [data-pick-type]') && !!document.querySelector('#v-fxe [data-pick-service]')`));
  await evaluate(`(()=>{const type=document.querySelector('#v-fxe [data-pick-type]');type.value='Minceur';type.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await waitFor(`[...document.querySelectorAll('#v-fxe [data-pick-service] option')].some(o=>o.textContent.startsWith('Bilan + soin promo 40dt'))`, 'prestations du type Minceur');
  await evaluate(`(()=>{const select=document.querySelector('#v-fxe [data-pick-service]');const option=[...select.options].find(o=>o.textContent.startsWith('Bilan + soin promo 40dt'));select.value=option.value;select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await waitFor(`[...document.querySelectorAll('#v-fxe input[data-f="lib"]')].some(x=>x.value==='Bilan + soin promo 40dt')`, 'libellé automatiquement renseigné');
  const picked = await evaluate(`(()=>{const rows=[...document.querySelectorAll('#v-fxe input[data-f="lib"]')];const lib=rows.find(x=>x.value==='Bilan + soin promo 40dt');const k=lib.dataset.i;const price=document.querySelector('#v-fxe input[data-f="ttc"][data-i="'+k+'"]');const sea=document.querySelector('#v-fxe input[data-f="sea"][data-i="'+k+'"]');return {lib:lib.value,price:price.value,sessions:sea.value}})()`);
  check('La sélection remplit libellé, tarif 40 DT et séances', picked.price === '40' && picked.lib === 'Bilan + soin promo 40dt' && Number(picked.sessions) >= 1, picked);
  await screenshot('01-ajout-prestation-renseigne');
  await evaluate(`(()=>{const just=document.querySelector('#v-fxe [data-w="just"]');just.value=${JSON.stringify(MARKER + ' ajout prestation')};just.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#v-fxe [data-act="esave"]').click();return true})()`);
  await waitFor(`location.hash==='#fxv' && document.querySelector('#v-fxv')?.innerText.includes('Bilan + soin promo 40dt')`, 'confirmation après enregistrement serveur');
  const saved = await invoiceFromServer();
  check('La nouvelle prestation et le total 100 DT sont réellement enregistrés', Number(saved.total_ttc) === 100 && saved.lines.length === 2 && saved.lines.some(line => line.label === 'Bilan + soin promo 40dt' && Number(line.unit_price_ttc) === 40), { total: saved.total_ttc, lines: saved.lines });

  for (const amount of [40, 60]) {
    await api('/api/business/invoices/' + invoiceId + '/payments', { method: 'POST', body: JSON.stringify({ amountTtc: amount, method: 'Espèce', paidAt: TODAY + ' 12:00:00', note: 'Facture ' + INVOICE_REF }) }, [201]);
  }
  const paidInvoice = await invoiceFromServer();
  check('Les règlements 40 + 60 soldent exactement la facture', Number(paidInvoice.paid_ttc) === 100 && paidInvoice.status === 'paid', { paid: paidInvoice.paid_ttc, status: paidInvoice.status });
  const movements = await cashRows();
  createdMovementIds.push(...movements.map(row => row.id));
  const advance = movements.find(row => Number(row.amount) === 40), settlement = movements.find(row => Number(row.amount) === 60);
  check('Le premier règlement est une avance avec libellé métier', advance?.displayKind === 'client_advance' && /Avance sur facture/.test(advance?.displayDescription || '') && /Coaching diétetique/.test(advance.displayDescription) && !/OFFICIAL:SYNC/.test(advance.displayDescription), advance);
  check('Le second règlement est le solde avec libellé métier', settlement?.displayKind === 'client_payment' && /Solde de la facture/.test(settlement?.displayDescription || '') && /Coaching diétetique/.test(settlement.displayDescription) && !/OFFICIAL:SYNC/.test(settlement.displayDescription), settlement);

  const treasuryUrl = new URL('tresorerie.html?test=' + Date.now(), APP_URL).href;
  await send('Page.navigate', { url: treasuryUrl });
  await waitFor(`document.readyState==='complete' && document.querySelector('#f-q')`, 'journal de Trésorerie');
  await evaluate(`(()=>{const from=document.querySelector('#f-from'),to=document.querySelector('#f-to'),q=document.querySelector('#f-q');from.value=${JSON.stringify(TODAY)};from.dispatchEvent(new Event('change',{bubbles:true}));to.value=${JSON.stringify(TODAY)};to.dispatchEvent(new Event('change',{bubbles:true}));q.value=${JSON.stringify('Facture ' + INVOICE_REF)};q.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await waitFor(`document.querySelectorAll('#list .op').length===2 && document.querySelector('#list').innerText.includes('Avance client') && document.querySelector('#list').innerText.includes('Règlement client')`, 'deux libellés métier dans le journal');
  const journalText = await evaluate(`document.querySelector('#list').innerText`);
  check('La Trésorerie affiche Avance et Règlement sans référence technique', /Avance client/.test(journalText) && /Règlement client/.test(journalText) && /Avance sur facture/.test(journalText) && /Solde de la facture/.test(journalText) && !/OFFICIAL:SYNC/.test(journalText));
  await screenshot('02-tresorerie-avance-et-solde');
  await evaluate(`document.querySelector('#list .op').click()`);
  await waitFor(`document.querySelector('#sheet.on')`, 'détail du mouvement');
  check('Le détail du mouvement utilise aussi le libellé métier', await evaluate(`/OFFICIAL:SYNC/.test(document.querySelector('#sheet').innerText)===false && /facture/.test(document.querySelector('#sheet').innerText)`));
}

async function cleanup() {
  const errors = [];
  try {
    const rows = await cashRows().catch(() => []);
    for (const id of new Set([...createdMovementIds, ...rows.map(row => row.id)])) {
      try { await api('/api/business/cash/movements/' + id, { method: 'DELETE' }); }
      catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
    }
    if (invoiceId) {
      try { await api('/api/business/invoices/' + invoiceId + '/test-cleanup', { method: 'DELETE' }); }
      catch (error) { errors.push(error.message); }
    }
    let testDataDeleted = false;
    try { await api('/api/business/test-data/' + encodeURIComponent(MARKER), { method: 'DELETE' }); testDataDeleted = true; }
    catch (error) {
      if (/test_data_has_business_links/.test(error.message)) report.auditNote = 'Mouvements annulés conservés pour audit ; client actif supprimé séparément.';
      else errors.push(error.message);
    }
    if (!testDataDeleted && clientId) {
      try { await api('/api/business/clients/' + clientId, { method: 'DELETE' }); }
      catch (error) { if (!/404/.test(error.message)) errors.push(error.message); }
    }
    const remainingInvoice = (await api('/api/business/invoices?full=1')).items.find(row => String(row.id) === String(invoiceId) || String(row.invoice_number) === INVOICE_REF);
    const activeClients = [];
    for (let offset = 0; offset < 5000; offset += 100) {
      const batch = (await api('/api/business/clients?limit=100&offset=' + offset)).items || [];
      activeClients.push(...batch.filter(row => String(row.id) === String(clientId) || JSON.stringify(row).includes(MARKER)));
      if (batch.length < 100) break;
    }
    const cashAfter = await api('/api/business/cash/summary');
    const remainingMovements = await cashRows().catch(() => []);
    report.cleanupDetails = { remainingInvoice: remainingInvoice?.id || null, remainingActiveClients: activeClients.map(row => row.id), remainingMovements: remainingMovements.map(row => row.id), cashReturnedToBaseline: JSON.stringify(cashAfter) === JSON.stringify(cashBaseline) };
    if (remainingInvoice || activeClients.length || remainingMovements.length || JSON.stringify(cashAfter) !== JSON.stringify(cashBaseline)) errors.push('Résidus actifs ou trésorerie modifiée: ' + JSON.stringify(report.cleanupDetails));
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
    report.chromeStopped = !chrome || chrome.exitCode != null || chrome.signalCode != null;
    fs.rmSync(PROFILE, { recursive: true, force: true });
    report.profileRemoved = !fs.existsSync(PROFILE);
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ok: report.ok, checks: report.checks.length, cleaned: report.cleaned, report: OUT }));
  }
  process.exitCode = report.ok ? 0 : 1;
})();
