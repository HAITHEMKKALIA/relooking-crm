const assert = require('assert');
const payment = require('../planning-payment.js');

const cases = [
  ['nouveau client sans facture ni avance', {}, 'red'],
  ['avance disponible sans facture', { advanceRemainingTtc: 25 }, 'orange'],
  ['facture déjà établie sans paiement', { invoiceNumber: 'TEST-0', invoiceTotalTtc: 200, invoicePaidTtc: 0 }, 'orange'],
  ['paiement inférieur à la moitié', { invoiceNumber: 'TEST-25', invoiceTotalTtc: 200, invoicePaidTtc: 50 }, 'orange'],
  ['moitié exactement payée reste orange', { invoiceNumber: 'TEST-50', invoiceTotalTtc: 200, invoicePaidTtc: 100 }, 'orange'],
  ['paiement supérieur à la moitié reste orange', { invoiceNumber: 'TEST-75', invoiceTotalTtc: 200, invoicePaidTtc: 150 }, 'orange'],
  ['paiement juste sous la totalité reste orange', { invoiceNumber: 'TEST-99', invoiceTotalTtc: 200, invoicePaidTtc: 199.999 }, 'orange'],
  ['totalité payée', { invoiceNumber: 'TEST-100', invoiceTotalTtc: 200, invoicePaidTtc: 200 }, 'green'],
  ['vert prioritaire sur une avance disponible', { invoiceNumber: 'TEST-PRIORITY', invoiceTotalTtc: 200, invoicePaidTtc: 200, advanceRemainingTtc: 30 }, 'green'],
  ['avance et petit paiement restent orange', { invoiceNumber: 'TEST-MIX', invoiceTotalTtc: 200, invoicePaidTtc: 20, advanceRemainingTtc: 80 }, 'orange'],
  ['facture gratuite soldée', { invoiceNumber: 'TEST-FREE', invoiceTotalTtc: 0, invoicePaidTtc: 0, invoiceStatus: 'paid' }, 'green'],
  ['brouillon ignoré', { invoiceNumber: 'TEST-DRAFT', invoiceTotalTtc: 200, invoicePaidTtc: 200, invoiceStatus: 'draft' }, 'red'],
  ['facture annulée ignorée', { invoiceNumber: 'TEST-CANCELLED', invoiceTotalTtc: 200, invoicePaidTtc: 200, invoiceStatus: 'cancelled' }, 'red'],
  ['avance entièrement utilisée', { advanceRemainingTtc: 0 }, 'red'],
  ['champs backend snake_case et montants texte', { invoice_number: 'TEST-SNAKE', invoice_total_ttc: '200,000', invoice_paid_ttc: '200,000', invoice_status: 'paid', client_advance_remaining_ttc: '0' }, 'green']
];

for (const [name, input, expected] of cases) {
  assert.strictEqual(payment.state(input), expected, name);
}
console.log(`planning-payment : ${cases.length} contrôles synthétiques réussis`);
