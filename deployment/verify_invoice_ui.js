'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');

const root = __dirname;
const out = path.join(root, 'official-invoices');
const report = { ok: false, checks: {}, consoleErrors: [], consoleWarnings: [], pageErrors: [], httpErrors: [] };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
    const page = await context.newPage();
    page.on('console', message => {
      if (message.type() === 'error') report.consoleErrors.push(message.text().slice(0, 500));
      if (message.type() === 'warning') report.consoleWarnings.push(message.text().slice(0, 500));
    });
    page.on('pageerror', error => report.pageErrors.push(String(error.message || error).slice(0, 500)));
    page.on('response', response => {
      const url = response.url();
      if (response.status() >= 400 && /kimi\.(?:page|place)/.test(url)) report.httpErrors.push({ status: response.status(), url: url.slice(0, 300) });
    });

    await page.goto('https://sfwoy3gc7xxme.kimi.page/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.locator('#auth-login').fill(process.env.RELOOKING_LOGIN || 'Fat');
    await page.locator('#auth-password').fill(process.env.RELOOKING_PASSWORD || '');
    assert(process.env.RELOOKING_PASSWORD, 'Mot de passe de vérification requis');
    await Promise.all([
      page.waitForURL(/\/app\.html/, { timeout: 60000 }),
      page.locator('#auth-submit').click()
    ]);
    await page.waitForFunction(() => sessionStorage.getItem('relooking_remote_loaded_v1') === '1', null, { timeout: 60000 });
    await sleep(1000);
    await page.waitForFunction(() => window.RELOOKING_USER && window.api && window.RelookingInvoiceOfficial, null, { timeout: 60000 });
    report.checks.login = true;

    await page.evaluate(() => {
      window.__invoiceResult = null;
      window.addEventListener('official-invoices-ready', event => { window.__invoiceResult = event.detail; }, { once: true });
      go('lf');
    });
    await page.waitForFunction(() => typeof FXR !== 'undefined' && FXR && FXR.inv('882')?.official && FXR.inv('882').sessions.length === 15, null, { timeout: 60000 });
    const sync = await page.evaluate(() => {
      const invoices = LF.map(row => FXR.inv(row[3])).filter(invoice => invoice.official);
      return {
        count: invoices.length,
        sessions: invoices.reduce((total, invoice) => total + invoice.sessions.length, 0),
        payments: invoices.reduce((total, invoice) => total + invoice.payments.length, 0)
      };
    });
    assert.deepStrictEqual(sync, { count: 869, sessions: 8749, payments: 2007 });
    report.checks.sync = sync;

    const listRows = () => page.evaluate(() => {
      const grid = document.querySelector('#v-lf .gt');
      const children = [...grid.children];
      const size = children.filter(cell => cell.tagName === 'B').length;
      const cells = children.filter(cell => cell.tagName !== 'B');
      const rows = [];
      for (let index = 0; index < cells.length; index += size) {
        const group = cells.slice(index, index + size);
        rows.push({
          visible: getComputedStyle(group[0]).display !== 'none',
          text: group.map(cell => cell.textContent || '').join(' ').replace(/\s+/g, ' ').trim()
        });
      }
      return rows.filter(row => row.text);
    });
    const initialRows = await listRows();
    assert.strictEqual(initialRows.length, 869, 'La liste publique ne contient pas 869 lignes');
    report.checks.listRows = initialRows.length;
    report.checks.list882 = initialRows.filter(row => row.text.includes('882')).slice(0, 4).map(row => row.text.slice(0, 350));
    report.checks.maamerBeforeFilter = initialRows.filter(row => /maamer/i.test(row.text)).length;

    await page.locator('#v-lf [data-audit-filter="invoice"]').fill('MAAMER');
    let rows = await listRows();
    const maamerVisible = rows.filter(row => row.visible);
    report.checks.clientFilterDebug = { visible: maamerVisible.length, samples: maamerVisible.slice(0, 3).map(row => row.text.slice(0, 240)), input: await page.locator('#v-lf [data-audit-filter="invoice"]').inputValue() };
    report.checks.filterDomDebug = await page.evaluate(() => {
      const icon = document.querySelector('#v-lf [data-ic="0"][data-ref="882"]');
      const grid = icon.closest('.gt');
      const children = [...grid.children], size = children.filter(cell => cell.tagName === 'B').length;
      const cells = children.filter(cell => cell.tagName !== 'B');
      const actionCell = icon.parentElement.parentElement;
      const index = cells.indexOf(actionCell), start = Math.floor(index / size) * size;
      const group = cells.slice(start, start + size);
      return {
        grids: document.querySelectorAll('#v-lf .gt').length, size, index,
        computedColumns: getComputedStyle(grid).gridTemplateColumns,
        gridDisplay: getComputedStyle(grid).display,
        filterSource: String(window.auditApplyFilters).slice(0, 2000),
        text: group.map(cell => cell.textContent || '').join(' ').replace(/\s+/g, ' ').trim(),
        displays: group.map(cell => getComputedStyle(cell).display),
        filters: [...document.querySelectorAll('#v-lf [data-audit-filter]')].map(input => [input.dataset.auditFilter, input.value]),
        activeView: document.querySelector('.v.on')?.id
      };
    });
    report.checks.manualFilterDebug = await page.evaluate(() => {
      const icon = document.querySelector('#v-lf [data-ic="0"][data-ref="882"]');
      const grid = icon.closest('.gt'), children = [...grid.children], size = children.filter(cell => cell.tagName === 'B').length;
      const cells = children.filter(cell => cell.tagName !== 'B'), actionCell = icon.parentElement.parentElement;
      const index = cells.indexOf(actionCell), start = Math.floor(index / size) * size, group = cells.slice(start, start + size);
      const text = group.map(cell => cell.textContent || '').join(' | ');
      const normalized = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '');
      const before = group.map(cell => getComputedStyle(cell).display);
      window.auditApplyFilters();
      const after = group.map(cell => getComputedStyle(cell).display), inline = group.map(cell => cell.style.display);
      group.forEach(cell => { cell.style.display = ''; });
      const afterManualClear = group.map(cell => getComputedStyle(cell).display);
      group.forEach(cell => { cell.style.display = 'block'; });
      return { normalizedIncludes: normalized.includes('maamer'), before, after, inline, afterManualClear, afterExplicitBlock: group.map(cell => getComputedStyle(cell).display), connected: group.map(cell => cell.isConnected), classes: group.map(cell => cell.className), gridDisplay: getComputedStyle(grid).display, viewDisplay: getComputedStyle(document.getElementById('v-lf')).display };
    });
    assert(maamerVisible.length > 0 && maamerVisible.every(row => /maamer/i.test(row.text)), 'Le filtre client ne limite pas les lignes affichées');
    assert(maamerVisible.some(row => /(?:^|\s)882(?:\s|$)/.test(row.text)), 'La facture 882 est absente du filtre client');
    report.checks.clientFilterRows = maamerVisible.length;

    await page.locator('#v-lf [data-audit-filter="invoice"]').fill('882');
    rows = await listRows();
    const referenceVisible = rows.filter(row => row.visible);
    assert(referenceVisible.length > 0 && referenceVisible.length < 869 && referenceVisible.every(row => row.text.includes('882')), 'Le filtre par référence est incorrect');
    report.checks.referenceFilterRows = referenceVisible.length;

    await page.locator('#v-lf [data-audit-filter="invoice"]').fill('');
    await page.locator('#v-lf [data-lfdate="from"]').fill('2026-11-12');
    await page.locator('#v-lf [data-lfdate="from"]').dispatchEvent('change');
    await page.locator('#v-lf [data-lfdate="to"]').fill('2026-11-12');
    await page.locator('#v-lf [data-lfdate="to"]').dispatchEvent('change');
    rows = (await listRows()).filter(row => row.visible);
    assert(rows.length > 0 && rows.every(row => row.text.includes('12/11/2026')), 'Le filtre par date est incorrect');
    assert(rows.some(row => /(?:^|\s)882(?:\s|$)/.test(row.text)), 'La facture 882 est absente du filtre par date');
    report.checks.dateFilterRows = rows.length;

    await page.evaluate(() => FXR.view('882'));
    await page.waitForFunction(() => document.querySelector('#v-fxv.v.on') && document.querySelector('#v-fxv').innerText.includes('PAIEMENT EN 3 FOIS'), null, { timeout: 30000 });
    const invoice = await page.evaluate(() => {
      const invoice = FXR.inv('882');
      return {
        ref: invoice.ref,
        lines: invoice.items.length,
        sessions: invoice.sessions.length,
        payments: invoice.payments.map(payment => ({ amount: payment.amount, method: payment.method, date: payment.paidAtLabel })),
        historyRows: invoice.invoiceHistory.length + invoice.paymentHistory.length,
        total: invoice.total,
        paid: invoice.paid
      };
    });
    assert.strictEqual(invoice.lines, 2);
    assert.strictEqual(invoice.sessions, 15);
    assert.strictEqual(invoice.payments.length, 3);
    assert.deepStrictEqual(invoice.payments.map(payment => payment.amount), [200, 200, 300]);
    assert.deepStrictEqual(invoice.payments.map(payment => payment.method), ['Espèce', 'Espèce', 'Chèque']);
    assert.deepStrictEqual(invoice.payments.map(payment => payment.date), ['12/11/2026', '18/11/2026', '16/12/2026']);
    assert.strictEqual(invoice.historyRows, 12);
    assert.strictEqual(invoice.total, 700);
    assert.strictEqual(invoice.paid, 700);
    const detailText = await page.locator('#v-fxv').textContent();
    report.checks.detailVisibleText = (await page.locator('#v-fxv').innerText()).slice(0, 2500);
    report.checks.detailHeadings = await page.locator('#v-fxv .ph').allTextContents();
    report.checks.sideDisplay = await page.locator('#v-fxv .inv2-side').evaluate(element => ({ display: getComputedStyle(element).display, text: element.textContent.slice(0, 500) }));
    assert(detailText.includes('Séances correspondantes à cette facture'));
    assert(detailText.includes('Historique de modification de cette facture'));
    assert(detailText.includes('Historique de modification des paiements'));
    report.checks.invoice882 = invoice;

    const screenshot = path.join(out, 'public-invoice-882.png');
    await page.screenshot({ path: screenshot, fullPage: true });
    report.checks.screenshotBytes = fs.statSync(screenshot).size;

    const downloadPromise = page.waitForEvent('download', { timeout: 30000 });
    await page.locator('#v-fxv [data-act="pdf"][data-ref="882"]').click();
    const download = await downloadPromise;
    assert.strictEqual(download.suggestedFilename(), 'Facture_882.pdf');
    const pdf = path.join(out, 'public-invoice-882.pdf');
    await download.saveAs(pdf);
    assert(fs.statSync(pdf).size > 10000);
    report.checks.pdf = { filename: download.suggestedFilename(), bytes: fs.statSync(pdf).size };

    await sleep(300);
    assert.deepStrictEqual(report.pageErrors, [], 'Des erreurs JavaScript ont été détectées');
    assert.deepStrictEqual(report.consoleErrors, [], 'Des erreurs console ont été détectées');
    assert.deepStrictEqual(report.httpErrors, [], 'Des ressources ou API publiques ont répondu en erreur');
    report.ok = true;
  } catch (error) {
    report.error = error.stack || error.message || String(error);
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(out, 'public-invoice-ui-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
