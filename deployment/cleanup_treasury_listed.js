'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const BASE = 'https://3oldpput6j5ns.kimi.place';
const OUT_DIR = path.join(__dirname, 'treasury-cleanup-listed');
const APPLY = process.argv.includes('--apply');
const expected = [];
const add = (marker, date, amount, method, invoice = '') => expected.push({ marker, date, amount, method, invoice });
const euroMarkers = [
  'TEST-CLIENT-SYNC-EURO-20261225191815763',
  'TEST-CLIENT-SYNC-EURO-20261225173855158',
  'TEST-CLIENT-SYNC-EURO-20261225173425914',
  'TEST-CLIENT-SYNC-EURO-20261225173121992',
  'TEST-CLIENT-SYNC-EURO-20261225172631112',
  'TEST-CLIENT-SYNC-EURO-20261225172232317',
  'TEST-CLIENT-SYNC-EURO-20261225172048214',
  'TEST-CLIENT-SYNC-EURO-20261225171008638'
];
for (const marker of euroMarkers) {
  add(marker, '2026-12-25', 21, 'espece', '903');
  add(marker, '2026-12-25', 40, 'espece', '903');
}
const syncMarkers = [
  ['TEST-CLIENT-SYNC-20261225134140855', '98206100855'],
  ['TEST-CLIENT-SYNC-20261225133644148', '98205804150'],
  ['TEST-CLIENT-SYNC-20261225132233427', '98204953427'],
  ['TEST-CLIENT-SYNC-20261225131736588', '98204656588'],
  ['TEST-CLIENT-SYNC-20261225131501569', '98204501569']
];
for (const [marker, invoice] of syncMarkers) {
  add(marker, '2026-12-25', 60, 'espece', invoice);
  add(marker, '2026-12-25', 40, 'espece', invoice);
}
for (const marker of [
  'TEST-CLIENT-SYNC-20261224105840877',
  'TEST-CLIENT-SYNC-20261224105138273',
  'TEST-CLIENT-SYNC-20261224104747898',
  'TEST-CLIENT-SYNC-20261224104341409'
]) add(marker, '2026-12-24', 100, 'espece');
add('AAJROUDI Hanen', '2026-12-24', 41, 'espece', '903');
add('AAJROUDI Hanen', '2026-12-24', 41, 'carte', '903');
for (const marker of [
  'TEST-FACTURE-20261223T214048176217Z',
  'TEST-FACTURE-20261223T160407651633Z',
  'TEST-FACTURE-20261223T160200055564Z'
]) {
  add(marker, '2026-12-23', 50, 'espece');
  add(marker, '2026-12-23', 25, 'espece');
}

fs.mkdirSync(OUT_DIR, { recursive: true });
let token = '';
async function probe(url, options = {}, authenticated = true) {
  const headers = new Headers(options.headers || {});
  if (authenticated && token) headers.set('Authorization', 'Bearer ' + token);
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(BASE + url, { ...options, headers });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 500); }
  return { response, body, text };
}
async function api(url, options = {}) {
  const { response, body, text } = await probe(url, options);
  if (!response.ok) throw new Error(`${options.method || 'GET'} ${url}: ${response.status} ${text.slice(0, 500)}`);
  return body;
}
async function movements() {
  const all = [];
  for (let offset = 0; ; offset += 200) {
    const data = await api(`/api/business/cash/movements?from=2026-12-23&to=2026-12-25&includeVoided=1&limit=200&offset=${offset}`);
    const items = data.items || [];
    all.push(...items);
    if (items.length < 200 || all.length >= Number(data.total || 0)) return all;
  }
}
function rowText(row) {
  return [row.clientName, row.counterparty, row.description, row.displayDescription].filter(Boolean).join(' ');
}
function match(row, signature) {
  const text = rowText(row);
  return String(row.date).slice(0, 10) === signature.date
    && Math.abs(Number(row.amount) - signature.amount) < 0.0001
    && row.method === signature.method
    && text.includes(signature.marker)
    && (!signature.invoice || text.includes('facture n° ' + signature.invoice) || text.includes(':' + signature.invoice + ':') || text.includes('INVOICE:' + signature.invoice + ':'));
}
function select(rows) {
  const selected = [];
  const missing = [];
  const duplicates = [];
  const used = new Set();
  for (const signature of expected) {
    const matches = rows.filter(row => !used.has(String(row.id)) && match(row, signature));
    if (!matches.length) { missing.push(signature); continue; }
    if (matches.length > 1) duplicates.push({ signature, ids: matches.map(row => row.id) });
    const row = matches[0];
    used.add(String(row.id));
    selected.push({ signature, row });
  }
  return { selected, missing, duplicates };
}
function publicRow(row) {
  return {
    id: row.id, date: row.date, amount: Number(row.amount), method: row.method,
    clientName: row.clientName || '', description: row.displayDescription || row.description || '',
    voidedAt: row.voidedAt || null, paymentId: row.paymentId || null, invoiceId: row.invoiceId || null
  };
}
(async () => {
  const auth = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ login: process.env.RELOOKING_LOGIN, password: process.env.RELOOKING_PASSWORD }) });
  token = auth.token;
  const beforeRows = await movements();
  const beforeSummary = await api('/api/business/cash/summary?date=2026-12-25');
  const beforeSelection = select(beforeRows);
  const report = {
    apply: APPLY,
    expectedCount: expected.length,
    fetchedCount: beforeRows.length,
    matchedCount: beforeSelection.selected.length,
    missing: beforeSelection.missing,
    duplicates: beforeSelection.duplicates,
    nonVoided: beforeSelection.selected.filter(x => !x.row.voidedAt).map(x => x.row.id),
    selected: beforeSelection.selected.map(x => ({ signature: x.signature, row: publicRow(x.row) })),
    beforeSummary,
    databaseConfigured: Boolean(process.env.DATABASE_URL),
    deleted: false,
    verified: false
  };
  fs.writeFileSync(path.join(OUT_DIR, APPLY ? 'apply-preflight.json' : 'dry-run.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ apply: APPLY, expected: report.expectedCount, matched: report.matchedCount, missing: report.missing.length, duplicates: report.duplicates.length, nonVoided: report.nonVoided.length, databaseConfigured: report.databaseConfigured }));
  if (report.matchedCount !== expected.length || report.missing.length || report.duplicates.length || report.nonVoided.length) throw new Error('Correspondance incomplète ou non unique : aucune suppression effectuée');
  if (!APPLY) return;

  const safetyTarget = beforeSelection.selected[0];
  const safetyQuery = new URLSearchParams({ date: safetyTarget.signature.date, amount: String(safetyTarget.signature.amount), method: safetyTarget.signature.method });
  const safetyPath = `/api/business/cash/movements/${encodeURIComponent(safetyTarget.row.id)}/permanent`;
  const anonymous = await probe(`${safetyPath}?${safetyQuery}`, { method: 'DELETE' }, false);
  const wrongQuery = new URLSearchParams({ date: safetyTarget.signature.date, amount: String(safetyTarget.signature.amount + 1), method: safetyTarget.signature.method });
  const mismatch = await probe(`${safetyPath}?${wrongQuery}`, { method: 'DELETE' });
  const rowsAfterSafety = await movements();
  const targetSurvived = rowsAfterSafety.some(row => String(row.id) === String(safetyTarget.row.id));
  report.safetyChecks = {
    anonymousStatus: anonymous.response.status,
    mismatchStatus: mismatch.response.status,
    mismatchError: mismatch.body && mismatch.body.error,
    targetSurvived
  };
  fs.writeFileSync(path.join(OUT_DIR, 'apply-preflight.json'), JSON.stringify(report, null, 2));
  if (anonymous.response.status !== 401 || mismatch.response.status !== 409 || report.safetyChecks.mismatchError !== 'movement_cleanup_mismatch' || !targetSurvived) {
    throw new Error('Contrôles de sécurité de la route permanente non conformes : aucune suppression effectuée');
  }

  const ids = beforeSelection.selected.map(x => x.row.id);
  report.deletedIds = [];
  report.deleteFailures = [];
  for (const { signature, row } of beforeSelection.selected) {
    const query = new URLSearchParams({ date: signature.date, amount: String(signature.amount), method: signature.method });
    try {
      const result = await api(`/api/business/cash/movements/${encodeURIComponent(row.id)}/permanent?${query}`, { method: 'DELETE' });
      if (!result.ok || Number(result.id) !== Number(row.id)) throw new Error(`Réponse de suppression inattendue pour ${row.id}`);
      report.deletedIds.push(row.id);
    } catch (error) {
      report.deleteFailures.push({ id: row.id, error: error.message });
    }
  }
  report.deleted = report.deletedIds.length === ids.length && !report.deleteFailures.length;
  report.deletedCount = report.deletedIds.length;

  const afterRows = await movements();
  const remainingIds = afterRows.filter(row => ids.includes(row.id)).map(row => row.id);
  const remainingMarkers = afterRows.filter(row => expected.some(signature => match(row, signature))).map(publicRow);
  const afterSummary = await api('/api/business/cash/summary?date=2026-12-25');
  report.remainingIds = remainingIds;
  report.remainingMarkers = remainingMarkers;
  report.afterSummary = afterSummary;
  report.summaryUnchanged = JSON.stringify(beforeSummary) === JSON.stringify(afterSummary);
  report.verified = report.deleted && !remainingIds.length && !remainingMarkers.length && report.summaryUnchanged;
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ deleted: report.deletedCount, remainingIds, remainingMarkers: remainingMarkers.length, summaryUnchanged: report.summaryUnchanged, verified: report.verified }));
  if (!report.verified) throw new Error('Vérification après suppression échouée');
})().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
