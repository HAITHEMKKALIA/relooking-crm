const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'source', 'relookingcrm-selecteur-couleur', 'app.html'), 'utf8');
const start = html.indexOf('const MOIS_FR=');
const end = html.indexOf('function doPdf', start);
assert(start >= 0 && end > start, 'Générateur PDF introuvable');
const num = value => Number(String(value == null ? '' : value).replace(/[\s\u00a0\u202f]/g, '').replace('DT', '').replace(',', '.')) || 0;
const r2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const fmt = value => {
  const n = r2(num(value)), parts = Math.abs(n).toFixed(2).split('.');
  return (n < 0 ? '-' : '') + parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ',' + parts[1];
};
const sandbox = {
  Blob, Uint8Array, console, LOGO_B64: html.match(/const LOGO_B64='([^']+)'/)[1], atob: value => Buffer.from(value, 'base64').toString('latin1'), num, r2, fmt,
  lt: () => { throw new Error('lt ne doit pas être utilisé pour une ligne officielle'); },
  tots: () => ({ ht: 588.24, tva: 111.76, rem: 0, av: 0, stamp: 0, net: 700, reste: 0 })
};
vm.createContext(sandbox);
vm.runInContext(html.slice(start, end) + '\nthis.pdfBlob = pdfBlob;', sandbox);
const invoice = {
  official: true, ref: '882', create: '12/11/2026', civ: 'Mlle', nom: 'MAAMER', prenom: 'Lilya', tel: '99365959',
  pay: 'Mixte', paid: 700, commentPdf: '',
  items: [
    { lib: 'Minceur - bilan + soin  offre gratuite privilège', qte: '1', officialUnitHt: 0, officialDiscountText: '-', officialTaxRate: 19, officialTotalTtc: 0 },
    { lib: 'Minceur - pack tonification 1 mois promo', qte: '1', officialUnitHt: 588.24, officialDiscountText: '-', officialTaxRate: 19, officialTotalTtc: 700 }
  ],
  totalsRows: [['Remise globale', '0 €'], ['Total HT', '588,24 DT'], ['Total Tva', '111,76 DT'], ['Total remise', '0,00 DT'], ['Total Avoir', '0,00 DT'], ['Total TTC remisé', '700,00 DT']],
  paymentTotalRows: [['Total Paiement', '700,00 DT'], ['Remise', '0,00 DT'], ['Reste à payer', '0,00 DT']],
  payments: [
    { method: 'Espèce', paidAtLabel: '12/11/2026', amount: 200 },
    { method: 'Espèce', paidAtLabel: '18/11/2026', amount: 200 },
    { method: 'Chèque', paidAtLabel: '16/12/2026', amount: 300 }
  ]
};

(async () => {
  const blob = sandbox.pdfBlob(invoice);
  const bytes = Buffer.from(await blob.arrayBuffer());
  const target = path.join(root, 'deployment', 'official-invoices', 'dev-invoice-882.pdf');
  fs.writeFileSync(target, bytes);
  const source = bytes.toString('latin1');
  for (const expected of ['Paiement n° 1', 'Paiement n° 2', 'Paiement n° 3', 'Chèque \\(1x\\)', '111,77 DT', '111,76 DT']) {
    assert(source.includes(expected), `Contenu PDF manquant : ${expected}`);
  }
  assert(!source.includes('Tél :'), 'Le téléphone ne doit pas être ajouté au PDF officiel');
  assert(!source.includes('0 ?'), 'Le symbole euro doit être normalisé en DT dans les montants PDF');
  assert(source.includes('/Subtype /Image'), 'Le logo doit être incorporé comme image PDF');
  assert.strictEqual((source.match(/Prestations/g) || []).length, 1, 'La section Prestations ne doit apparaître qu’une fois');
  console.log(JSON.stringify({ ok: true, file: target, bytes: bytes.length, payments: 3 }));
})().catch(error => { console.error(error); process.exitCode = 1; });
