'use strict';

const assert = require('node:assert/strict');
const status = require('../planning-status.js');

const cancelled = [
  'cancelled', 'canceled', 'Annulation', 'Annulé', 'ANNULÉE',
  'Déplacé', 'déplacée', 'moved', 'Reporté', 'Annulé pour déplacement',
  { status: 'Annulation' }
];
const active = [
  'planned', 'Présent', 'Pas Venu, Pas Prévenu', 'RDV offert',
  'Non annulé', 'report à confirmer', '', null, undefined, {}
];

for (const value of cancelled) assert.equal(status.isCancelled(value), true, `doit être barré : ${JSON.stringify(value)}`);
for (const value of active) assert.equal(status.isCancelled(value), false, `doit rester actif : ${JSON.stringify(value)}`);
assert.equal(status.normalize('  DÉPLACÉE—2026  '), 'deplacee 2026');
console.log(`planning-status : ${cancelled.length + active.length + 1} contrôles synthétiques réussis`);
