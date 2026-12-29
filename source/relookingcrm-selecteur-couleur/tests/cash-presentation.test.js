// Tests synthétiques de la présentation Trésorerie : aucune donnée client réelle.
const assert = require('assert');
const P = require('../cash-presentation');

assert.strictEqual(P.extractInvoiceNumber('OFFICIAL:SYNC:2026-12-22:891:TPE'), '891');
assert.strictEqual(P.extractInvoiceNumber('OFFICIAL:SYNC:INVOICE:882:PAYMENT:3'), '882');
assert.strictEqual(P.extractInvoiceNumber('Facture 901'), '901');
assert.strictEqual(P.extractInvoiceNumber('dernière tranche'), null);
assert.strictEqual(P.serviceLabel([{ label: 'Minceur - BF pack1', quantity: 1, unit_price_ttc: 590, discount_ttc: 0 }]), 'BF pack1');

const invoices = [
  { id: 1, invoice_number: '891', total_ttc: 590, paid_ttc: 400, status: 'partially_paid' },
  { id: 2, invoice_number: '882', total_ttc: 700, paid_ttc: 700, status: 'paid' },
  { id: 3, invoice_number: '883', total_ttc: 100, paid_ttc: 100, status: 'paid' },
  { id: 4, invoice_number: '884', total_ttc: 100, paid_ttc: 100, status: 'paid' }
];
const lines = [
  { invoice_id: 1, label: 'Minceur - BF pack1', quantity: 1, unit_price_ttc: 590, discount_ttc: 0 },
  { invoice_id: 2, label: 'Minceur - Pack tonification 1 mois promo', quantity: 1, unit_price_ttc: 700, discount_ttc: 0 },
  { invoice_id: 3, label: 'Visage - Soin du visage', quantity: 1, unit_price_ttc: 100, discount_ttc: 0 },
  { invoice_id: 4, label: 'Séance offerte', quantity: 1, unit_price_ttc: 0, discount_ttc: 0 }
];
const related = [
  { id: 10, date: '2026-12-20', amount: 100, kind: 'client_payment', description: 'OFFICIAL:SYNC:2026-12-20:891:TPE' },
  { id: 11, date: '2026-12-22', amount: 300, kind: 'client_payment', description: 'OFFICIAL:SYNC:2026-12-22:891:TPE' },
  { id: 20, date: '2026-12-20', amount: 400, kind: 'client_payment', description: 'OFFICIAL:SYNC:INVOICE:882:PAYMENT:1' },
  { id: 21, date: '2026-12-22', amount: 300, kind: 'client_payment', description: 'OFFICIAL:SYNC:INVOICE:882:PAYMENT:3' },
  { id: 30, date: '2026-12-22', amount: 40, kind: 'client_payment', invoiceId: 3, description: 'Facture 883' },
  { id: 31, date: '2026-12-23', amount: 60, kind: 'client_payment', invoiceId: 3, description: 'Facture 883' },
  { id: 40, date: '2026-12-23', amount: 100, kind: 'client_payment', invoiceId: 4, description: 'Facture 884' }
];
const movements = [
  ...related,
  { id: 50, date: '2026-12-23', amount: 100, kind: 'client_payment', description: 'OFFICIAL:SYNC:2026-12-23:999:TPE' },
  { id: 51, date: '2026-12-23', amount: 100, kind: 'client_payment', description: 'OFFICIAL:SYNC:INVOICE:999:PAYMENT:1' },
  { id: 60, date: '2026-12-23', amount: 40, kind: 'client_payment', invoiceId: 3, description: 'dernière avance' },
  { id: 70, date: '2026-12-23', amount: -10, kind: 'expense', description: 'eau' },
  { id: 80, date: '2026-12-23', amount: 100, kind: 'client_advance', description: 'Avance client' }
];
const out = P.presentMovements(movements, invoices, lines, related);
const byId = id => out.find(row => row.id === id);

assert.strictEqual(byId(10).displayKind, 'client_advance');
assert.strictEqual(byId(10).displayDescription, 'Avance sur facture n° 891 — BF pack1');
assert.strictEqual(byId(11).displayKind, 'client_advance', 'une facture encore partielle ne doit pas annoncer un solde');
assert.strictEqual(byId(20).displayKind, 'client_advance');
assert.strictEqual(byId(21).displayKind, 'client_payment');
assert.strictEqual(byId(21).displayDescription, 'Solde de la facture n° 882 — Pack tonification 1 mois promo');
assert.strictEqual(byId(30).displayKind, 'client_advance');
assert.strictEqual(byId(31).displayKind, 'client_payment');
assert.strictEqual(byId(31).displayDescription, 'Solde de la facture n° 883 — Soin du visage');
assert.strictEqual(byId(40).displayDescription, 'Solde de la facture n° 884 — Séance offerte');
assert.strictEqual(byId(50).displayDescription, 'Règlement de la facture n° 999');
assert.strictEqual(byId(51).displayDescription, 'Règlement de la facture n° 999');
assert.strictEqual(byId(60).displayDescription, undefined, 'une description humaine est conservée');
assert.strictEqual(byId(70).displayDescription, undefined, 'une dépense reste inchangée');
assert.strictEqual(byId(80).displayDescription, undefined, 'une avance libre reste inchangée');
assert.strictEqual(byId(21).description, 'OFFICIAL:SYNC:INVOICE:882:PAYMENT:3', 'la description brute reste disponible pour les contrôles');
assert.strictEqual(byId(21).amount, 300, 'le montant ne change jamais');

console.log('cash-presentation : tests synthétiques réussis');
