const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = __dirname;
const OUT = path.join(ROOT, 'invoice-save-diagnostic-report.json');
const PROFILE = path.join(ROOT, '.tmp-invoice-save-profile');
const stamp = Date.now().toString();
const marker = `TEST-FACTURE-${stamp}`;
const testPaid = process.env.RELOOKING_TEST_PAID || '0';
const testMethod = process.env.RELOOKING_TEST_METHOD || 'Espèce';
const APP_URL = `https://sfwoy3gc7xxme.kimi.page/app.html?invoiceSaveDiagnostic=${stamp}#fac`;
const report = { url: APP_URL, marker, testPaid, testMethod, console: [], exceptions: [], request: null, response: null, result: null, cleanup: [], ok: false };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let chrome, ws, nextId = 0;
const pending = new Map();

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
    await sleep(200);
  }
  throw new Error('Attente expirée: ' + label + ' ; dernier état=' + JSON.stringify(last));
}
async function cleanup() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    const found = await evaluate(`(async()=>{
      if(!window.api)return {error:'api_unavailable'};
      const data=await window.api('/api/business/invoices?full=1');
      return {items:(data.items||[]).filter(i=>String(i.internal_comment||'').startsWith(${JSON.stringify(marker)})).map(i=>({id:i.id,number:i.invoice_number,comment:i.internal_comment,paymentMode:i.payment_mode,status:i.status,totalTtc:i.total_ttc,paidTtc:i.paid_ttc,payments:(i.payments||[]).map(p=>({method:p.method,amountTtc:p.amount_ttc}))}))};
    })()`);
    if (found?.error) { report.cleanup.push(found.error); return; }
    report.persisted = found?.items || [];
    for (const item of found?.items || []) {
      const deleted = await evaluate(`window.api('/api/business/invoices/${encodeURIComponent(item.id)}/test-cleanup',{method:'DELETE'})`);
      report.cleanup.push({ id: item.id, number: item.number, deleted });
    }
    const remaining = await evaluate(`(async()=>{const d=await window.api('/api/business/invoices?full=1');return (d.items||[]).filter(i=>String(i.internal_comment||'').startsWith(${JSON.stringify(marker)})).map(i=>i.id)})()`);
    report.cleanupVerified = Array.isArray(remaining) && remaining.length === 0;
  } catch (error) { report.cleanupError = error.message; }
}
async function run() {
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
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const item = pending.get(message.id); pending.delete(message.id); clearTimeout(item.timer);
      if (message.error) item.reject(new Error(JSON.stringify(message.error))); else item.resolve(message.result || {});
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled') report.console.push({ type: message.params.type, text: message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' ') });
    if (message.method === 'Runtime.exceptionThrown') report.exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Page.navigate', { url: APP_URL });
  await waitFor(`document.readyState==='complete' && (document.querySelector('#auth-login') || document.querySelector('#v-fac.on [data-fac-action="save"]'))`, 'page publique');
  if (await evaluate(`!!document.querySelector('#auth-login') && getComputedStyle(document.querySelector('#auth-screen')).display!=='none'`)) {
    await evaluate(`(()=>{document.querySelector('#auth-login').value=${JSON.stringify(process.env.RELOOKING_LOGIN)};document.querySelector('#auth-password').value=${JSON.stringify(process.env.RELOOKING_PASSWORD)};document.querySelector('#auth-submit').click();return true})()`);
  }
  await waitFor(`document.querySelector('#v-fac.on [data-fac-action="save"]') && window.RelookingBusiness?.state?.clients?.length && document.querySelectorAll('#fac_employee option').length>1`, 'formulaire et références');
  await evaluate(`(()=>{
    window.__invoiceSaveCapture=null;
    window.__invoiceRelatedRequests=[];
    const originalCreate=window.FXR.create;
    window.FXR.create=data=>originalCreate({...data,comment:${JSON.stringify(marker)}});
    const original=window.fetch.bind(window);
    window.fetch=async(...args)=>{
      const response=await original(...args);
      const url=String(args[0] instanceof Request?args[0].url:args[0]);
      if(url.includes('/api/business/invoices/by-number/')){
        let body='';try{body=await response.clone().text()}catch{}
        let requestBody='';try{requestBody=String((args[1]&&args[1].body)||(args[0] instanceof Request?await args[0].clone().text():''))}catch{}
        window.__invoiceSaveCapture={url,status:response.status,ok:response.ok,body,requestBody};
      }else if(url.includes('/api/business/appointments')){
        window.__invoiceRelatedRequests.push({url,status:response.status,ok:response.ok,at:Date.now()});
      }
      return response;
    };
    return true;
  })()`);
  const selection = await evaluate(`(()=>{
    const client=window.RelookingBusiness.state.clients.find(c=>c.active!==0&&c.active!==false&&c.id);
    const employee=[...document.querySelector('#fac_employee').options].find(o=>o.value);
    return {client:{id:client.id,lastName:client.last_name,firstName:client.first_name},employee:employee?.value||''};
  })()`);
  report.selection = selection;
  await evaluate(`(()=>{
    const input=document.querySelector('#fac_client_name');input.value=${JSON.stringify(selection.client.lastName + ' ' + selection.client.firstName)};input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('focus',{bubbles:true}));return true;
  })()`);
  await waitFor(`document.querySelector('[data-fac-client="${selection.client.id}"]')`, 'sélection client');
  await evaluate(`document.querySelector('[data-fac-client="${selection.client.id}"]').click()`);
  await evaluate(`(()=>{
    const employee=document.querySelector('#fac_employee');employee.value=${JSON.stringify(selection.employee)};employee.dispatchEvent(new Event('change',{bubbles:true}));
    const type=document.querySelector('#fp_type');type.value='Minceur';type.dispatchEvent(new Event('change',{bubbles:true}));
    const service=document.querySelector('#fp_pres');const option=[...service.options].find(o=>o.textContent.startsWith('Bilan + soin promo 40dt'));service.value=option.value;service.dispatchEvent(new Event('change',{bubbles:true}));
    const payment=[...document.querySelectorAll('[data-fac-pay]')].find(el=>el.dataset.facPay===${JSON.stringify(testMethod)});if(!payment)throw new Error('Mode de paiement absent du formulaire');payment.click();
    document.querySelector('#fac_paid').value=${JSON.stringify(testPaid)};document.querySelector('#fac_paid').dispatchEvent(new Event('input',{bubbles:true}));
    return {employee:employee.value,pay:document.querySelector('#fac_pay').value,lines:document.querySelectorAll('[data-fpdel]').length,clientId:document.querySelector('#fac_client_id').value};
  })()`);
  await evaluate(`document.querySelector('#v-fac [data-fac-action="save"]').click()`);
  await waitFor(`window.__invoiceSaveCapture || location.hash==='#fxv' || (document.querySelector('#fxt')?.style.display==='block' && document.querySelector('#fxt')?.innerText)`, 'réponse enregistrement', 90000);
  await sleep(1500);
  const capture = await evaluate(`window.__invoiceSaveCapture`);
  if (capture) {
    report.request = { url: capture.url, body: capture.requestBody ? JSON.parse(capture.requestBody) : null };
    try { report.response = { status: capture.status, ok: capture.ok, body: JSON.parse(capture.body) }; }
    catch { report.response = { status: capture.status, ok: capture.ok, body: capture.body }; }
  }
  if(report.response?.ok){
    const finalizeStarted=Date.now();
    while(Date.now()-finalizeStarted<60000){
      const done=await evaluate(`location.hash==='#fxv' || (document.querySelector('#fxt')?.style.display==='block' && document.querySelector('#fxt')?.className==='e')`);
      if(done)break;
      await sleep(500);
    }
    report.finalizeWaitMs=Date.now()-finalizeStarted;
  }
  report.relatedRequests=await evaluate(`window.__invoiceRelatedRequests||[]`);
  report.result = await evaluate(`({hash:location.hash,toast:document.querySelector('#fxt')?.innerText||'',toastError:document.querySelector('#fxt')?.className==='e',view:document.querySelector('#v-fxv')?.innerText.slice(0,500)||'',saveButton:{pointerEvents:document.querySelector('#v-fac [data-fac-action="save"]')?.style.pointerEvents,opacity:document.querySelector('#v-fac [data-fac-action="save"]')?.style.opacity}})`);
  report.ok = Boolean(report.response?.ok && report.response?.body?.id && report.result?.hash === '#fxv' && !report.result?.toastError);
}

(async()=>{
  try { await run(); }
  catch (error) { report.error = error.stack || error.message; console.error('FAIL', error.message); }
  finally {
    await cleanup();
    try { if (ws?.readyState === WebSocket.OPEN) await send('Browser.close'); } catch {}
    try { ws?.close(); } catch {}
    if (chrome && chrome.exitCode == null) { chrome.kill(); await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), sleep(5000)]); }
    fs.rmSync(PROFILE, { recursive: true, force: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ok: report.ok, status: report.response?.status, response: report.response?.body, result: report.result, exceptions: report.exceptions, cleanupVerified: report.cleanupVerified, report: OUT }));
    process.exitCode = report.ok && report.cleanupVerified ? 0 : 1;
  }
})();
