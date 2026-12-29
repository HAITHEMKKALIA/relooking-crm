const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = __dirname;
const OUT = path.join(ROOT, 'official-clients', 'public-frontend-browser-report.json');
const PROFILE = path.join(ROOT, '.tmp-public-browser-profile');
const APP_URL = 'https://sfwoy3gc7xxme.kimi.page/app.html?browserValidation=final#cli';
const report = { url: APP_URL, checks: [], consoleErrors: [], exceptions: [], networkUnauthorized: [], ok: false };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let chrome;
let ws;
let nextId = 0;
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
      response.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    }).on('error', reject);
  });
}

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('CDP timeout: ' + method));
    }, 120000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Evaluation failed');
  }
  return result.result?.value;
}

async function waitFor(expression, label, timeout = 60000) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try {
      last = await evaluate(expression);
      if (last) return last;
    } catch (error) { last = error.message; }
    await sleep(200);
  }
  throw new Error('Attente expirée: ' + label + ' ; dernier état=' + JSON.stringify(last));
}

async function search(value) {
  await evaluate(`(() => { const q=document.querySelector('#cli-search'); q.value=${JSON.stringify(value)}; q.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await sleep(250);
}

async function openClients() {
  await evaluate(`(() => { window.go('cli'); return true; })()`);
  await waitFor(`document.querySelector('#v-cli.on #cli-search') !== null`, 'liste clients');
}

async function clientRows() {
  return evaluate(`[...document.querySelectorAll('#client-grid .cv-name')].filter(e=>e.style.display!=='none').map(e=>({id:String(e.dataset.clientId||''),last:e.textContent.trim(),first:e.nextElementSibling?.textContent.trim()||''}))`);
}

async function openClient(id, expectedName) {
  await evaluate(`document.querySelector('#client-grid .cv-name[data-client-id="${id}"]').click()`);
  await waitFor(`document.querySelector('#v-cfi.on') && document.querySelector('#v-cfi').innerText.includes(${JSON.stringify(expectedName)})`, 'fiche client ' + id);
}

async function run() {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--remote-debugging-port=0',
    '--user-data-dir=' + PROFILE, 'about:blank',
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
    chrome.once('exit', code => { clearTimeout(timer); reject(new Error('Chrome fermé: ' + code)); });
  });
  const port = new URL(browserWs).port;
  let pages;
  for (let i = 0; i < 100; i++) {
    try { pages = await getJson(`http://127.0.0.1:${port}/json/list`); break; } catch { await sleep(100); }
  }
  const page = pages?.find(item => item.type === 'page');
  if (!page) throw new Error('Page Chrome introuvable');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (message.error) item.reject(new Error(JSON.stringify(message.error)));
      else item.resolve(message.result || {});
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      report.consoleErrors.push(message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' '));
    }
    if (message.method === 'Runtime.exceptionThrown') {
      report.exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    }
    if (message.method === 'Network.responseReceived' && message.params.response.status === 401) {
      report.networkUnauthorized.push(message.params.response.url);
    }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Page.navigate', { url: APP_URL });
  await waitFor(`document.readyState === 'complete' && (document.querySelector('#auth-login') || document.querySelector('#cli-search'))`, 'page publique');
  if (await evaluate(`!!document.querySelector('#auth-login') && getComputedStyle(document.querySelector('#auth-screen')).display !== 'none'`)) {
    await evaluate(`(() => { document.querySelector('#auth-login').value=${JSON.stringify(process.env.RELOOKING_LOGIN)}; document.querySelector('#auth-password').value=${JSON.stringify(process.env.RELOOKING_PASSWORD)}; document.querySelector('#auth-submit').click(); return true; })()`);
  }
  await waitFor(`document.querySelectorAll('#client-grid .cv-name').length > 0 && document.body.innerText.includes('Clients : 1067')`, 'authentification et clients');
  report.preAuthConsoleErrors = report.consoleErrors.splice(0);
  report.preAuthExceptions = report.exceptions.splice(0);
  check('Aucune erreur console avant connexion', report.preAuthConsoleErrors.length === 0, report.preAuthConsoleErrors);
  check('Aucune exception avant connexion', report.preAuthExceptions.length === 0, report.preAuthExceptions);
  check('Aucune requête HTTP 401 au démarrage', report.networkUnauthorized.length === 0, report.networkUnauthorized);
  check('Authentification et chargement des 1 067 clients', true);

  await search('RIAHI Leila');
  const riahi = await clientRows();
  check('RIAHI Leila : deux fiches distinctes 892 et 893', riahi.length === 2 && ['892','893'].every(id => riahi.some(row => row.id === id && row.last === 'RIAHI' && row.first === 'Leila')), riahi);
  await openClient('892', 'RIAHI');
  check('Ouverture fiche RIAHI Leila ID 892', await evaluate(`document.querySelector('#v-cfi').innerText.includes('Leila')`));
  await openClients();
  await search('RIAHI Leila');
  await openClient('893', 'RIAHI');
  check('Ouverture fiche RIAHI Leila ID 893', await evaluate(`document.querySelector('#v-cfi').innerText.includes('Leila')`));

  await openClients();
  await search('BRIK Rabii');
  const brik = await clientRows();
  check('BRIK Rabii réconcilié sous ID 60002', brik.length === 1 && brik[0].id === '60002', brik);
  await openClient('60002', 'BRIK');
  check('Ouverture fiche BRIK Rabii', await evaluate(`document.querySelector('#v-cfi').innerText.includes('Rabii')`));

  await openClients();
  await search('ABESS Emna');
  await openClient('8', 'ABESS');
  await waitFor(`document.querySelector('#hrdv')?.innerText.includes('1 / 19')`, '75 rendez-vous paginés');
  const abess = await evaluate(`({invoiceRows:document.querySelectorAll('#hfac [data-official-invoice]').length,rdvPages:document.querySelector('#hrdv').innerText.match(/1\\s*\\/\\s*19/)!==null,revenue:document.querySelector('#v-cfi').innerText.includes('2 780,00 DT')||document.querySelector('#v-cfi').innerText.includes('2 780,00 DT'),nc:document.querySelector('#hrdv').innerText.includes('nc / 20')})`);
  check('ABESS Emna : 3 factures, 75 RDV, CA 2 780 DT et compteur nc', abess.invoiceRows === 3 && abess.rdvPages && abess.revenue && abess.nc, abess);

  await evaluate(`document.querySelector('#hrdv [data-official-rdv]').click()`);
  await waitFor(`document.querySelector('#official-rdv-modal') !== null`, 'détail rendez-vous');
  const rdv = await evaluate(`({text:document.querySelector('#official-rdv-modal').innerText,hasInvoice:!!document.querySelector('#official-rdv-modal [data-official-modal-invoice]')})`);
  check('Fiche → détail RDV, commentaire nettoyé', !rdv.text.includes('[CRM_META]') && !/Séance (?:nc|\d+)\/\d*/.test((rdv.text.split('Commentaire')[1]||'').split('UID rendez-vous')[0]||'') && rdv.hasInvoice, { hasInvoice: rdv.hasInvoice, comment: (rdv.text.split('Commentaire')[1]||'').split('UID rendez-vous')[0].trim() });
  await evaluate(`document.querySelector('#official-rdv-modal [data-official-modal-invoice]').click()`);
  await sleep(5000);
  report.invoiceNavigationDiagnostics = await evaluate(`({hash:location.hash,viewClass:document.querySelector('#v-fxv')?.className,text:document.querySelector('#v-fxv')?.innerText.slice(0,1200),invoiceKnown:!!window.FXR?.inv('793'),hasLoader:typeof window.FXR?.load,modal:document.querySelector('#official-rdv-modal')?.innerText.slice(0,500),toast:document.querySelector('#fxt')?.innerText})`);
  check('Navigation vers la facture liée', report.invoiceNavigationDiagnostics.hash === '#fxv' && report.invoiceNavigationDiagnostics.text.toLowerCase().includes('facture n° 793'), report.invoiceNavigationDiagnostics);
  const invoice = await evaluate(`({sessions:document.querySelector('#v-fxv').innerText.toLowerCase().includes('séances correspondantes à cette facture'),links:document.querySelectorAll('#v-fxv [data-official-rdv]').length,modalRemoved:!document.querySelector('#official-rdv-modal')})`);
  check('Détail RDV → facture et séances correspondantes', invoice.sessions && invoice.links > 0 && invoice.modalRemoved, invoice);
  await evaluate(`document.querySelector('#v-fxv [data-official-rdv]').click()`);
  await waitFor(`document.querySelector('#official-rdv-modal') !== null`, 'retour au rendez-vous');
  check('Facture → séance correspondante → détail RDV', await evaluate(`document.querySelector('#official-rdv-modal').innerText.includes('ABESS Emna') && !document.querySelector('#official-rdv-modal').innerText.includes('[CRM_META]')`));
  await evaluate(`document.querySelector('#official-rdv-modal [data-official-close]').click()`);
  check('Fermeture du détail RDV', await evaluate(`!document.querySelector('#official-rdv-modal')`));

  const planningApi = await evaluate(`(async()=>{
    const payload=await window.api('/api/business/appointments');
    const rows=Array.isArray(payload)?payload:(payload.appointments||payload.items||payload.rows||[]);
    const required=['invoice_total_ttc','invoice_paid_ttc','invoice_status','client_advance_remaining_ttc','planning_payment_state'];
    return {
      count:rows.length,
      missing:rows.filter(row=>required.some(key=>!Object.prototype.hasOwnProperty.call(row,key))).map(row=>row.id).slice(0,20),
      mismatches:rows.filter(row=>row.planning_payment_state!==window.RelookingPlanningPayment.state(row)).map(row=>({id:row.id,actual:row.planning_payment_state,expected:window.RelookingPlanningPayment.state(row)})).slice(0,20)
    };
  })()`);
  check('Planning : les cinq champs de paiement sont présents sur chaque ligne API', planningApi.count > 0 && planningApi.missing.length === 0, planningApi);
  check('Planning : chaque état API respecte la règle rouge/orange/vert', planningApi.mismatches.length === 0, planningApi.mismatches);
  const paymentThresholds = await evaluate(`[
    {paid:100,expected:'orange'},
    {paid:150,expected:'orange'},
    {paid:199.99,expected:'orange'},
    {paid:200,expected:'green'}
  ].map(test=>({...test,actual:window.RelookingPlanningPayment.state({invoiceNumber:'TEST-SEUIL',invoiceTotalTtc:200,invoicePaidTtc:test.paid})}))`);
  check('Planning public : 50 %, 75 % et 99,99 % sont orange ; 100 % est vert', paymentThresholds.every(test=>test.actual===test.expected), paymentThresholds);

  const planningTarget = await evaluate(`(()=>{
    const row=(window.RelookingBusiness.state.appointments||[]).find(item=>item.type==='Rendez-vous');
    if(!row)return null;
    window.planGo(row.date);
    return {id:row.id,expected:window.RelookingPlanningPayment.state(row)};
  })()`);
  check('Planning : un rendez-vous serveur réel est disponible pour le contrôle visuel', Boolean(planningTarget), planningTarget);
  await waitFor(`[...document.querySelectorAll('#v-pj .rv.mine')].some(el=>el.dataset.id===${JSON.stringify(planningTarget.id)})`, 'carte du rendez-vous au planning');
  const planningDom = await evaluate(`(()=>{
    const row=(window.RelookingBusiness.state.appointments||[]).find(item=>item.id===${JSON.stringify(planningTarget.id)});
    const card=[...document.querySelectorAll('#v-pj .rv.mine')].find(el=>el.dataset.id===${JSON.stringify(planningTarget.id)});
    const euro=card?.querySelector('.ri s.r,.ri s.y,.ri s.g');
    return {actual:euro?({r:'red',y:'orange',g:'green'}[euro.className]||euro.className):null,expected:window.RelookingPlanningPayment.state(row),legend:document.querySelector('#v-pj').innerText.includes('facture payée en totalité')};
  })()`);
  check('Planning : la classe du € affiché correspond aux montants API', planningDom.actual === planningDom.expected, planningDom);
  check('Planning : la légende réserve le vert au paiement total', planningDom.legend);

  const meaningfulConsoleErrors = report.consoleErrors.filter(text => !/favicon|net::ERR_ABORTED/i.test(text));
  check('Aucune exception JavaScript', report.exceptions.length === 0, report.exceptions);
  check('Aucune erreur console applicative', meaningfulConsoleErrors.length === 0, meaningfulConsoleErrors);
  report.ok = true;
}

(async () => {
  try { await run(); }
  catch (error) {
    report.error = error.stack || error.message;
    console.error('FAIL', error.message);
  } finally {
    try { if (ws?.readyState === WebSocket.OPEN) await send('Browser.close'); } catch {}
    try { ws?.close(); } catch {}
    if (chrome && chrome.exitCode == null) {
      chrome.kill();
      await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), sleep(5000)]);
    }
    fs.rmSync(PROFILE, { recursive: true, force: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ok: report.ok, checks: report.checks.length, report: OUT }));
  }
  process.exitCode = report.ok ? 0 : 1;
})();
