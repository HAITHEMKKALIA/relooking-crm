// Facture orange SANS avance ni paiement + commentaire offert/gratuit/privilège → estimation 0 DT.
const assert = require('assert');
const P = require('../planning-payment');

const giftComments = ['Soin offert privilège', 'soin offre gratuit privilege', 'GRATUIT',
  'Cadeau anniversaire', 'privilège', 'Offerte par la direction', 'geste commercial gratuit'];

for (const comment of giftComments) {
  const row = { invoiceNumber: '901', invoiceStatus: 'issued', invoiceTotalTtc: 120,
    invoicePaidTtc: 0, advanceRemainingTtc: 0, invoiceComment: comment };
  assert.strictEqual(P.state(row), 'orange', '€ orange attendu : ' + comment);
  assert.strictEqual(P.estimation(row), 0, 'estimation 0 DT attendue : ' + comment);
  assert.strictEqual(P.isGift(row), true);
  const paid = { ...row, invoicePaidTtc: 120 };
  assert.strictEqual(P.state(paid), 'orange', 'offert reste orange même payé : ' + comment);
  assert.strictEqual(P.estimation(paid), 0);
  const withAdvance = { ...row, advanceRemainingTtc: 50 };
  assert.strictEqual(P.estimation(withAdvance), 0);
}

for (const mode of ['Offert', 'Aucun', 'Gratuit']) {
  const row = { invoiceNumber: '902', invoiceStatus: 'issued', invoiceTotalTtc: 80,
    invoicePaidTtc: 0, advanceRemainingTtc: 0, invoicePaymentMode: mode };
  assert.strictEqual(P.state(row), 'orange');
  assert.strictEqual(P.estimation(row), 0);
}

const zero = { invoiceNumber: '903', invoiceStatus: 'issued', invoiceTotalTtc: 0, invoicePaidTtc: 0 };
assert.strictEqual(P.state(zero), 'orange');
assert.strictEqual(P.estimation(zero), 0);

// Une « offre spéciale » payante n'est PAS un cadeau.
const promo = { invoiceNumber: '904', invoiceStatus: 'partially_paid', invoiceTotalTtc: 1200,
  invoicePaidTtc: 400, creditTotalTtc: 100, invoiceComment: 'Offre spéciale -20%' };
assert.strictEqual(P.isGift(promo), false);
assert.strictEqual(P.state(promo), 'orange');
assert.strictEqual(P.estimation(promo), 700);

// Comportements d'origine conservés.
assert.strictEqual(P.state({}), 'red');
assert.strictEqual(P.estimation({}), 0);
assert.strictEqual(P.state({ advanceRemainingTtc: 150 }), 'orange');
assert.strictEqual(P.estimation({ advanceRemainingTtc: 150 }), 0);
assert.strictEqual(P.state({ invoiceNumber: '905', invoiceStatus: 'paid', invoiceTotalTtc: 550, invoicePaidTtc: 550 }), 'green');
assert.strictEqual(P.estimation({ invoiceNumber: '905', invoiceStatus: 'paid', invoiceTotalTtc: 550, invoicePaidTtc: 550 }), 0);
assert.strictEqual(P.state({ invoiceNumber: '906', invoiceStatus: 'draft', invoiceTotalTtc: 300 }), 'red');
assert.strictEqual(P.state({ invoiceNumber: '907', invoiceStatus: 'cancelled', invoiceTotalTtc: 260 }), 'red');
assert.strictEqual(P.estimation({ invoiceNumber: '908', invoiceStatus: 'issued', invoiceTotalTtc: 200, invoicePaidTtc: 50 }), 150);
assert.strictEqual(P.estimation({ invoiceNumber: '909', invoiceStatus: 'issued', invoiceTotalTtc: 200, invoicePaidTtc: 500 }), 0);

// Champs serveur : la règle est identique des deux côtés.
const decorated = P.decorate({ invoiceNumber: '910', invoiceStatus: 'issued', invoiceTotalTtc: 120,
  invoicePaidTtc: 0, invoiceComment: 'Soin offert privilège' });
assert.strictEqual(decorated.planning_payment_state, 'orange');
assert.strictEqual(decorated.planning_estimation_ttc, 0);
assert.strictEqual(decorated.planning_gift, 1);

assert.strictEqual(P.format(0), '0,00 DT');
assert.strictEqual(P.matchesComment('Soin PRIVILÈGE'), true);
assert.strictEqual(P.matchesComment('Offre spéciale'), false);

console.log('planning-gift: all checks passed');
