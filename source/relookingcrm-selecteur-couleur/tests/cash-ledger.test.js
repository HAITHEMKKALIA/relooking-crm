// Tests synthétiques du journal, sans charger d'export contenant des données clients.
const assert = require('assert');
const L = require('../cash-ledger');
const rules = require('../cash-rules');
const rows = [
  { id: 1, category: "Solde d'ouverture", account: 'caisse', date: '2026-12-01', amount: 100 },
  { id: 2, category: "Solde d'ouverture", account: 'banque', date: '2026-12-01', amount: 50 },
  { id: 3, category: 'Virement interne', account: 'caisse', date: '2026-12-14', amount: -10, mode: 'Espèce', transferGroup: 'T1' },
  { id: 4, category: 'Virement interne', account: 'banque', date: '2026-12-14', amount: 10, mode: 'Virement', transferGroup: 'T1' },
  { id: 5, category: 'Règlement client', account: 'caisse', date: '2026-12-14', amount: 25, mode: 'Espèce', counterparty: 'Jane Smith' },
  { id: 6, category: 'Règlement client', account: 'caisse', date: '2026-12-14', amount: 5, mode: 'Espèce', counterparty: 'Roe Casey' },
  { id: 7, category: 'Avance client', account: 'banque', date: '2026-12-14', amount: 8, mode: 'Virement', counterparty: 'Person Unknown' },
  { id: 8, category: 'Autre dépense', account: 'caisse', date: '2026-12-14', amount: -3, mode: 'Espèce' }
];
const clients = [
  { id: 1, last_name: 'Smith', first_name: 'Jane' },
  { id: 2, last_name: 'Roe', first_name: 'Casey' },
  { id: 3, last_name: 'Casey', first_name: 'Roe' }
];
const ledger = L.buildLedger(rows, clients);
assert.deepStrictEqual(L.summarize(ledger), { caisse: 117, banque: 68, total: 185 });
assert.deepStrictEqual(ledger.stats.clientMatch, { unique: 1, multiple: 1, absent: 1 });
assert.strictEqual(ledger.stats.transfersPaired, 1);
assert.strictEqual(ledger.stats.transfersUnpaired, 0);
assert.strictEqual(ledger.stats.advances, 1);
const unique = ledger.movements.find(m => m.sourceRef === 'legacy:5');
assert.strictEqual(unique.clientId, null, 'un nom unique ne doit pas créer de rattachement automatique');
assert.strictEqual(unique.reviewFlag, 1);
assert.match(unique.reviewReasons.join(' '), /client #1/);
const ambiguous = ledger.movements.find(m => m.sourceRef === 'legacy:6');
assert.strictEqual(ambiguous.clientId, null);
assert.match(ambiguous.reviewReasons.join(' '), /plusieurs fiches/);
const advance = ledger.movements.find(m => m.sourceRef === 'legacy:7');
assert.strictEqual(advance.clientId, null);
assert.deepStrictEqual(advance.advance, { clientId: null, clientLabel: 'Person Unknown', receivedAt: '2026-12-14', amount: 8, note: null });
assert.deepStrictEqual(rules.validateCheque('zitouna', '400410'), ['cheque_number_must_have_7_digits']);
assert.deepStrictEqual(rules.chequeGaps(['4000404', '4000405', '4000407']), ['4000406']);
assert.strictEqual(rules.normalizeMethod('TPE'), 'carte');
assert.strictEqual(rules.normalizeMethod('FLOA 3X'), 'carte');
assert.strictEqual(rules.normalizeMethod('  floa   3x '), 'carte');
assert.strictEqual(rules.normalizeMethod('FLOA3X'), 'carte');
assert.strictEqual(rules.normalizeMethod('Paiement FLOA 4X'), 'carte');
assert.strictEqual(rules.normalizeMethod('Mode totalement inconnu'), null);
assert.deepStrictEqual(['Espèce', 'Chèque', 'Chèque différé', 'TPE', 'FLOA 3X', 'Virement'].map(rules.normalizeMethod), ['espece', 'cheque', 'cheque', 'carte', 'carte', 'virement']);
assert.strictEqual(rules.parseAmount('126,013'), 126.013);
assert.strictEqual(rules.parseAmount('1,2345'), null);
const officialEntry = { kind: 'client_payment', method: 'cheque', clientId: 250, description: 'OFFICIAL:SYNC:INVOICE:873:PAYMENT:3', chequeBank: '', chequeNumber: '' };
assert.strictEqual(rules.isOfficialChequeImport('admin', { officialImport: true }, officialEntry), true);
for (const [role, body, entry] of [
  ['employee', { officialImport: true }, officialEntry],
  ['admin', {}, officialEntry],
  ['admin', { officialImport: true, invoiceId: 1 }, officialEntry],
  ['admin', { officialImport: true }, { ...officialEntry, kind: 'client_advance' }],
  ['admin', { officialImport: true }, { ...officialEntry, description: 'Import manuel' }],
  ['admin', { officialImport: true }, { ...officialEntry, chequeBank: 'UIB' }]
]) assert.strictEqual(rules.isOfficialChequeImport(role, body, entry), false);
console.log('cash-ledger : tests synthétiques réussis', ledger.stats);
