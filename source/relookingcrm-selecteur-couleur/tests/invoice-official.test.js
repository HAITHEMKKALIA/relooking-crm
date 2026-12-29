const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const context = { window: {}, console };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'invoice-official.js'), 'utf8'), context);
const kit = context.window.RelookingInvoiceOfficial;

const official = kit.fromServer({
  official_uid: 930, invoice_number: '882', issued_at: '2026-11-12', modified_on: '2026-12-16',
  official_status: 'Soldée', last_name: 'MAAMER', first_name: 'Lilya', phone: '99365959',
  payment_mode: 'Mixte', total_ttc: 700, paid_ttc: 700, internal_comment: '1ere avance',
  lines: [
    { label: 'Minceur - Bilan + soin Offre Gratuite Privilège', sessions_count: 1, quantity: 1, discount_text: '-', tax_rate: 19, unit_price_ht: 0, unit_price_ttc: 0, line_total_ttc: 0 },
    { label: 'Minceur - pack tonification 1 mois promo', sessions_count: 14, quantity: 1, discount_text: '-', tax_rate: 19, unit_price_ht: 588.24, unit_price_ttc: 700, line_total_ttc: 700 }
  ],
  totals: [['Total HT remisé', '588,24 DT'], ['Total Tva', '111,76 DT'], ['Total TTC remisé', '700,00 DT']],
  paymentTotals: [['Total paiement', '700,00 DT'], ['Reste à payer', '0,00 DT']],
  payments: [
    { label: 'Facture 882 - Règlement n° 1', method: 'Espèce', paid_at_label: '12/11/2026', amount_ttc: 200 },
    { label: 'Facture 882 - Règlement n° 2', method: 'Espèce', paid_at_label: '18/11/2026', amount_ttc: 200 },
    { label: 'Facture 882 - Règlement n° 3', method: 'Chèque', paid_at_label: '16/12/2026', amount_ttc: 300 }
  ],
  sessions: [{ session_number: 1, label: 'Bilan + soin offre gratuite privilège', starts_at_label: '12/11/2026 - 11:30', room: '4 en 1' }],
  invoiceHistory: [['FAT Fat', '12 Nov. 2026 12:25:10', '500,00 DT']], paymentHistory: []
});
assert.strictEqual(official.official, true);
assert.strictEqual(official.ref, '882');
assert.strictEqual(official.total, 700);
assert.strictEqual(official.payments.length, 3);
assert.strictEqual(official.paid, 700);
assert.strictEqual(official.items.length, 2);
assert.strictEqual(official.items[1].officialTotalTtc, 700);
assert.strictEqual(official.sessions[0].room, '4 en 1');
assert.strictEqual(official.paymentTotalRows.length, 2);

const local = kit.fromServer({
  source_ref: 'FRONT:TEST-FACTURE-1', invoice_number: 'TEST-FACTURE-1', issued_at: '2026-12-23',
  total_ttc: 100, paid_ttc: 60, last_name: 'TEST', first_name: 'Facture',
  lines: [{ label: 'Prestation test', quantity: 1, unit_price_ttc: 100, line_total_ttc: 100, tax_rate: 19 }]
});
assert.strictEqual(local.official, false);
assert.strictEqual(local.remaining, 40);
assert.strictEqual(local.items[0].officialTotalTtc, undefined);

const localDiscounted = kit.fromServer({
  source_ref: 'FRONT:TEST-REMISE', invoice_number: 'TEST-REMISE', issued_at: '2026-12-26',
  total_ttc: 30, paid_ttc: 12, last_name: 'TEST', first_name: 'Remise',
  lines: [
    { label: '10 séances offertes', quantity: 1, unit_price_ttc: 0, discount_ttc: 0, tax_rate: 19 },
    { label: 'Bilan + soin promo 40dt', quantity: 1, unit_price_ttc: 40, discount_ttc: 10, tax_rate: 19 }
  ]
});
assert.strictEqual(localDiscounted.items[0].ttc, '0');
assert.strictEqual(localDiscounted.items[1].ttc, '40');
assert.strictEqual(localDiscounted.items[1].rem, '25');
assert.strictEqual(localDiscounted.total, 30);
assert.strictEqual(localDiscounted.remaining, 18);

const discounted = kit.fromServer({ official_uid: 999, invoice_number: 'TEST-DISCOUNT', total_ttc: 160, lines: [
  { label: 'Remise fixe', quantity: 1, discount_text: '20,00 DT', unit_price_ht: 84.034, unit_price_ttc: 80, line_total_ttc: 80, tax_rate: 19 },
  { label: 'Remise relative', quantity: 1, discount_text: '20,00%', unit_price_ht: 84.034, unit_price_ttc: 80, line_total_ttc: 80, tax_rate: 19 }
] });
for (const item of discounted.items) {
  assert.strictEqual(Math.round(item.officialGrossUnitTtc), 100);
  assert.strictEqual(Math.round(item.officialDiscountPercent), 20);
  assert.strictEqual(item.officialTotalTtc, 80);
}
const withCredit = kit.fromServer({ invoice_number: 'TEST-CREDIT', total_ttc: 100, paid_ttc: 60, credit_total: 40, lines: [] });
assert.strictEqual(withCredit.remaining, 0);
assert.strictEqual(withCredit.officialStatus, 'Soldée');

const partialRefund = kit.fromServer({
  invoice_number: 'TEST-REFUND', total_ttc: 30, paid_ttc: 20, credit_total: 10, lines: [],
  payments: [
    { method: 'Espèce', paid_at: '2026-12-26', amount_ttc: 12 },
    { method: 'TPE', paid_at: '2026-12-26', amount_ttc: 18 },
    { id: 'credit-1', method: 'Espèce', paid_at: '2026-12-26', amount_ttc: -10, note: 'Avoir — remboursement partiel' }
  ],
  payment_history: [['2026-12-26', 'Fat', 'Remboursement', '', '-10.000 DT', 'remboursement partiel']]
});
assert.strictEqual(partialRefund.paid, 20);
assert.strictEqual(partialRefund.payments.length, 3);
assert.strictEqual(partialRefund.remaining, 0);
assert.strictEqual(partialRefund.officialStatus, 'Soldée');
assert.strictEqual(partialRefund.paymentHistory.length, 1);

const fullRefund = kit.fromServer({ invoice_number: 'TEST-REFUND-FULL', status: 'cancelled', total_ttc: 30, paid_ttc: 0, credit_total: 30, lines: [] });
assert.strictEqual(fullRefund.paid, 0);
assert.strictEqual(fullRefund.remaining, 0);
assert.strictEqual(fullRefund.officialStatus, 'Soldée');

const LF = [], NS = [], ST = {}, DB = { INVL: {} };
const result = kit.sync([
  { invoice_number: '882', official_uid: 930, total_ttc: 700, paid_ttc: 700, issued_at: '2026-11-12', official_status: 'Soldée', lines: [] },
  { invoice_number: 'TEST-FACTURE-1', source_ref: 'FRONT:TEST-FACTURE-1', total_ttc: 100, paid_ttc: 60, issued_at: '2026-12-23', lines: [] }
], { LF, NS, DB, ST });
assert.strictEqual(result.count, 2);
assert.strictEqual(LF.length, 2);
assert.strictEqual(NS.length, 1);
assert.strictEqual(NS[0][1], 'TEST-FACTURE-1');
assert.strictEqual(ST['882'].official, true);
assert.strictEqual(ST['TEST-FACTURE-1'].official, false);
console.log('invoice-official : tous les contrôles passent');
