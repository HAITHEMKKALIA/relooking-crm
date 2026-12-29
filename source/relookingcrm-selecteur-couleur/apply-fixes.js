'use strict';
/* Correctifs Relooking CRM — 30/12/2026. Sûr : si une ancre est introuvable, le fichier n'est PAS modifié.
   Sauvegarde .bak avant chaque écriture. Relançable sans doublon. */
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
let ok = 0, skip = 0, ko = 0;

function apply(name, marker, transform) {
  const file = path.join(ROOT, name);
  if (!fs.existsSync(file)) { console.error('✘ absent: ' + name); ko++; return; }
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes(marker)) { console.log('• ' + name + ' : déjà corrigé, ignoré'); skip++; return; }
  let out;
  try { out = transform(text); } catch (e) { console.error('✘ ' + name + ' : ' + e.message + ' — rien écrit'); ko++; return; }
  if (!out || out === text) { console.error('✘ ' + name + ' : rien écrit'); ko++; return; }
  fs.writeFileSync(file + '.bak', text);
  fs.writeFileSync(file, out);
  console.log('✔ ' + name + ' corrigé (sauvegarde ' + name + '.bak)'); ok++;
}
function rep(t, find, replace) {
  if (!t.includes(find)) throw new Error('ancre manquante: ' + find.slice(0, 70));
  return t.split(find).join(replace);
}

/* 1 — € vert + estimation 0 DT pour les soins offerts (Briki Rabi 21/12) */
apply('planning-payment.js', 'function estimation', () => `/* État du symbole € + estimation au planning : règle métier pure, sans écriture. */
(function (root, factory) {
  const kit = factory();
  if (typeof module === 'object' && module.exports) module.exports = kit;
  if (root) root.RelookingPlanningPayment = kit;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const amount = v => { const n = Number(String(v == null ? '' : v).replace(/[\\s\\u00a0\\u202f]/g, '').replace(',', '.')); return Number.isFinite(n) ? Math.max(0, n) : 0; };
  const plain = v => String(v == null ? '' : v).normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase();
  const GIFT = /offert|gratuit|privilege|cadeau|anniversaire/;
  function read(input) {
    const status = String(input.invoiceStatus ?? input.invoice_status ?? '').toLowerCase();
    const hasInvoice = !['draft', 'cancelled'].includes(status) && Boolean(
      input.hasInvoice ?? input.has_invoice ?? input.invoiceId ?? input.invoice_id ??
      input.invoiceNumber ?? input.invoice_number ?? input.facn ?? input.invoiceTotalTtc ?? input.invoice_total_ttc);
    const total = amount(input.invoiceTotalTtc ?? input.invoice_total_ttc);
    const paid = amount(input.invoicePaidTtc ?? input.invoice_paid_ttc);
    const credit = amount(input.creditTotalTtc ?? input.credit_total ?? input.credit_total_ttc);
    const advance = amount(input.advanceRemainingTtc ?? input.client_advance_remaining_ttc);
    const comment = plain(input.comment ?? input.internalComment ?? input.internal_comment ?? input.invoiceComment ?? '');
    const mode = plain(input.paymentMode ?? input.payment_mode ?? input.pay ?? '');
    const gift = total <= 0 || /^(offert|aucun)$/.test(mode) || GIFT.test(comment);
    return { hasInvoice, total, paid, credit, advance, gift };
  }
  function state(input = {}) {
    const r = read(input);
    if (r.hasInvoice && (r.gift || (r.total > 0 && r.paid + 0.000001 >= r.total))) return 'green';
    if (r.hasInvoice || r.advance > 0) return 'orange';
    return 'red';
  }
  function estimation(input = {}) {
    const r = read(input);
    if (!r.hasInvoice || r.gift) return 0;
    return Math.max(0, Math.round((r.total - r.paid - r.credit) * 1000) / 1000);
  }
  return { state, estimation, isGift: input => read(input).gift };
});
`);

/* 2 — commentaire « privilège / cadeau » reconnu comme offert */
apply('invoice-rules.js', 'privilege', t =>
  rep(t, "if (/offert|anniversaire|gratuit/.test(s)) return 'offert';",
         "if (/offert|anniversaire|gratuit|privilege|cadeau/.test(s)) return 'offert';"));

/* 3 — dates Tunis (caisse du jour juste à 00h-01h) + commentaire/mode envoyés au planning */
apply('business.js', 'function tunisNow', t => {
  const helper = `function tunisNow() {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: process.env.APP_TZ || 'Africa/Tunis', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const g = type => p.find(x => x.type === type).value;
  return g('year') + '-' + g('month') + '-' + g('day') + ' ' + g('hour') + ':' + g('minute') + ':' + g('second');
}
const tunisToday = () => tunisNow().slice(0, 10);

`;
  t = rep(t, 'function splitName(row) {', helper + 'function splitName(row) {');
  t = rep(t, 'clean(req.body.paidAt)||new Date()', 'clean(req.body.paidAt)||tunisNow()');
  t = rep(t, 'const paidAt=new Date();', 'const paidAt=tunisNow();');
  t = rep(t, 'date:new Date().toISOString().slice(0,10)', 'date:tunisToday()');
  t = rep(t, 'parseDate(b.issuedAt)||new Date().toISOString().slice(0,10)', 'parseDate(b.issuedAt)||tunisToday()');
  t = rep(t, 'i.status invoice_status FROM crm_appointments a',
    'i.status invoice_status,i.internal_comment invoice_comment,i.payment_mode invoice_payment_mode FROM crm_appointments a');
  return t;
});

/* 4 — fiche client : tableau de TOUTES les avances avec dates + champs commentaire/mode */
apply('business-client.js', 'withAdvances', t => {
  const ADV = `  async function withAdvances(history, clientId) {
    try { const d = await api(\`/api/business/advances?clientId=\${encodeURIComponent(clientId)}&limit=500\`); history.advances = Array.isArray(d.items) ? d.items : []; }
    catch { history.advances = []; }
    return history;
  }
  function advancesRows(history) {
    const items = history.advances || []; if (!items.length) return '';
    const ST = { open: 'Ouverte', partial: 'Partiellement imputée', used: 'Imputée', refunded: 'Remboursée', void: 'Annulée' };
    const rows = items.map(a => \`<tr><td>\${esc(String(a.receivedAt || '').slice(0, 10))}</td><td>\${moneyExact(a.amount)}</td><td>\${moneyExact(a.applied)}</td><td>\${moneyExact(a.refunded)}</td><td>\${moneyExact(a.remaining)}</td><td>\${esc(ST[a.status] || a.status || '')}</td><td>\${esc(a.note || '')}</td></tr>\`).join('');
    return \`<section class="p" style="margin:12px 0 0"><div class="ph">Avances du client — dates et montants (source serveur)</div><div style="overflow:auto"><table class="dpt" style="width:100%;margin:0"><thead><tr><th>Date de réception</th><th>Montant reçu</th><th>Imputé</th><th>Remboursé</th><th>Reste à imputer</th><th>Statut</th><th>Note</th></tr></thead><tbody>\${rows}</tbody></table></div></section>\`;
  }

`;
  t = rep(t, "planningPaymentState: row.planning_payment_state || '',",
    "planningPaymentState: row.planning_payment_state || '',\n      invoiceComment: row.invoice_comment || '',\n      invoicePaymentMode: row.invoice_payment_mode || '',");
  t = rep(t, 'function renderHistory(history) {', ADV + '  function renderHistory(history) {');
  t = rep(t, 'const history = await api(`/api/business/clients/${encodeURIComponent(client.id)}/history`);',
    'const history = await withAdvances(await api(`/api/business/clients/${encodeURIComponent(client.id)}/history`), client.id);');
  t = rep(t, 'const history = await api(`/api/business/clients/${encodeURIComponent(updated.id)}/history`);',
    'const history = await withAdvances(await api(`/api/business/clients/${encodeURIComponent(updated.id)}/history`), updated.id);');
  t = rep(t, 'const rows = history.invoices.map(invoice => {',
    'invoiceHost.innerHTML += advancesRows(history);\n      const rows = history.invoices.map(invoice => {');
  return t;
});

/* 5 — CA du tableau de bord : calcul réel depuis le journal (plus de snapshot figé au 06/12) */
apply('ui-fixes.js', 'stats/result?from=', t => {
  const a = t.indexOf('async function dashRefreshTurnover');
  const b = t.indexOf('async function refreshDashboard');
  if (a < 0 || b < 0 || b <= a) throw new Error('fonctions dashboard introuvables');
  const fn = `async function dashRefreshTurnover() {
    var user = window.RELOOKING_USER || {};
    if (!(user.role === 'admin' || (user.permissions && user.permissions.charts))) return;
    var year = new Date().getFullYear();
    const data = await window.api('/api/business/stats/result?from=' + year + '-01-01&to=' + year + '-12-31');
    var total = Number(data.totals && data.totals.paidTtc) || 0;
    $$('#v-dash .sr').forEach(function (row) {
      if (/^Chiffres d'affaire encaissé/.test((row.textContent || '').trim())) {
        var value = row.querySelector('.bd');
        if (value) value.textContent = dashMoney(total);
      }
    });
  }
  `;
  t = t.slice(0, a) + fn + t.slice(b);
  return t.replace(/^\s*var DASH_CA_SNAPSHOT.*\r?\n/m, '');
});

console.log('\nRésumé : ' + ok + ' corrigé(s), ' + skip + ' déjà fait(s), ' + ko + ' échec(s).');
process.exitCode = ko ? 1 : 0;
