const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = __dirname;
const OUT = path.join(ROOT, 'payment-mode-removal-public-report.json');
const PROFILE = path.join(ROOT, '.tmp-payment-mode-public-profile');
const APP_URL = 'https://sfwoy3gc7xxme.kimi.page/app.html?paymentModeValidation=20261224#pay';
const report = { url: APP_URL, checks: [], consoleErrors: [], exceptions: [], ok: false };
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

async function navigate(url) {
  await send('Page.navigate', { url });
  await waitFor(`document.readyState === 'complete' && !!document.querySelector('#v-pay')`, 'chargement public');
  if (await evaluate(`!!document.querySelector('#auth-login') && getComputedStyle(document.querySelector('#auth-screen')).display !== 'none'`)) {
    await evaluate(`(() => {
      document.querySelector('#auth-login').value=${JSON.stringify(process.env.RELOOKING_LOGIN)};
      document.querySelector('#auth-password').value=${JSON.stringify(process.env.RELOOKING_PASSWORD)};
      document.querySelector('#auth-submit').click();
      return true;
    })()`);
  }
  await waitFor(`getComputedStyle(document.querySelector('#auth-screen')).display === 'none' && typeof window.go === 'function'`, 'authentification');
}

async function paymentModes() {
  return evaluate(`(() => {
    const cells=[...document.querySelectorAll('#v-pay .gt > div')];
    return {
      names:cells.filter((_,index)=>index%6===1).map(cell=>cell.textContent.trim()),
      count:document.querySelector('#v-pay .pf .bd')?.textContent.trim(),
      stored:JSON.parse(localStorage.getItem('relooking_modes_paiement_v1')||'null')
    };
  })()`);
}

async function run() {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--remote-debugging-port=0',
    '--user-data-dir=' + PROFILE, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  report.chromePid = chrome.pid;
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
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await navigate(APP_URL);
  check('Connexion à la version publique', true);

  await evaluate(`(() => {
    const row=(id,name)=>({id,name,account:'511500',visible:1,installments:0,laterDate:1});
    localStorage.setItem('relooking_modes_paiement_v1',JSON.stringify({list:[
      row('legacy-floa-3x','Floa 3x'),row('cash','Espèce'),row('card','TPE'),row('floa-4','Floa 4x')
    ]}));
    return true;
  })()`);
  await navigate(APP_URL.replace('paymentModeValidation=20261224', 'paymentModeValidation=20261224b'));
  await evaluate(`window.go('pay')`);
  await waitFor(`document.querySelector('#v-pay.on .gt') && document.querySelector('#v-pay .pf .bd')?.textContent.trim() === '3'`, 'préférences nettoyées');
  const migrated = await paymentModes();
  check('Ancienne préférence FLOA 3X supprimée', JSON.stringify(migrated.names) === JSON.stringify(['Espèce','TPE','Floa 4x']), migrated.names);
  check('Compteur mis à jour à 3 modes', migrated.count === '3', migrated.count);
  check('Espèce, TPE et FLOA 4X sont conservés', ['Espèce','TPE','Floa 4x'].every(name=>migrated.names.includes(name)));
  check('Le stockage local nettoyé ne contient plus FLOA 3X', migrated.stored?.list?.length === 3 && !migrated.stored.list.some(mode=>/^floa\s*3x$/i.test(mode.name)), migrated.stored);

  await evaluate(`localStorage.removeItem('relooking_modes_paiement_v1')`);
  await navigate(APP_URL.replace('paymentModeValidation=20261224', 'paymentModeValidation=20261224c'));
  await evaluate(`window.go('pay')`);
  await waitFor(`document.querySelector('#v-pay.on .gt') && document.querySelector('#v-pay .pf .bd')?.textContent.trim() === '15'`, 'liste par défaut');
  const defaults = await paymentModes();
  check('La liste par défaut contient 15 modes sans FLOA 3X', defaults.count === '15' && defaults.names.length === 15 && !defaults.names.some(name=>/^floa\s*3x$/i.test(name)), defaults);
  check('Les autres variantes FLOA restent disponibles', defaults.names.includes('Floa 4x') && defaults.names.includes('Floa 10x'), defaults.names);

  await evaluate(`window.go('fac')`);
  await waitFor(`document.querySelector('#v-fac.on [data-fac-paygroup]')`, 'formulaire Facturer');
  const invoiceModes = await evaluate(`[...document.querySelectorAll('#v-fac [data-fac-pay]')].map(button=>button.dataset.facPay)`);
  check('Facturer propose uniquement Espèce, Chèque, Chèque différé et TPE', JSON.stringify(invoiceModes) === JSON.stringify(['Espèce','Chèque','Chèque différé','TPE']), invoiceModes);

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
    report.chromeStopped = !chrome || chrome.exitCode != null || chrome.signalCode != null;
    fs.rmSync(PROFILE, { recursive: true, force: true });
    report.profileRemoved = !fs.existsSync(PROFILE);
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ok: report.ok, checks: report.checks.length, chromeStopped: report.chromeStopped, profileRemoved: report.profileRemoved, report: OUT }));
  }
  process.exitCode = report.ok && report.chromeStopped && report.profileRemoved ? 0 : 1;
})();
