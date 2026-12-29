'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const files = [
  path.join(__dirname, '..', 'app.html'),
  path.join(__dirname, '..', '..', '..', 'deployment', 'frontend', 'dist', 'app.html'),
];

for (const file of files) {
  const html = fs.readFileSync(file, 'utf8');
  const start = html.indexOf('const normP=');
  const end = html.indexOf('function updateEstimation()', start);
  assert.ok(start >= 0 && end > start, `Bloc estimation introuvable dans ${file}`);
  const sandbox = {
    R: [
      { date: '2026-12-25', type: 'Rendez-vous', presta: 'BF PACK2', status: 'Présent' },
      { date: '2026-12-25', type: 'Rendez-vous', presta: 'BF PACK2', status: 'Annulation' },
      { date: '2026-12-26', type: 'Rendez-vous', presta: 'Pack radiofrequence visage', status: 'Présent' },
      { date: '2026-12-26', type: 'Rendez-vous', presta: 'Bilan + soin offre gratuite privilège', status: 'Présent' },
      { date: '2026-12-26', type: 'Rendez-vous', presta: '10 séances offertes', status: 'Présent' },
      { date: '2026-12-26', type: 'Occupé / Pause', presta: 'BF PACK2', status: 'planned' },
    ],
    RB: {},
    PR: [
      ['x', 'Bf pack2', '01:00:00', '20', '1 000,000'],
      ['x', 'Pack radiofrequence visage', '01:00:00', '6', '600,000'],
      ['x', 'Bilan + soin offre gratuite privilège', '01:00:00', '1', '0,000'],
      ['x', '10 séances offertes', '01:00:00', '10', '0,000'],
    ],
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(html.slice(start, end), context);
  assert.equal(context.dayEstimation('2026-12-25'), 100, 'Le rendez-vous barré doit rester dans l’estimation');
  assert.equal(context.dayEstimation('2026-12-26'), 100, 'Estimation du 26 conforme à l’original');
}

console.log('planning-estimation.test.js : OK');
