const test = require('node:test');
const assert = require('node:assert/strict');
const workflows = require('../crm-workflows');

test('les actions proposées sont complètes et dans l’ordre demandé', () => {
  assert.deepEqual(workflows.ACTIONS, [
    'À relancer', 'RDV confirmé', 'Terminé', 'Message vocal', 'Appel en absence',
    'SMS envoyé', 'Email envoyé', 'Pas venu RDV', 'Pas intéressé', 'Contact erroné',
    'Ne répond plus', 'Ne répond jamais'
  ]);
});

test('les types de suivi sont ceux demandés', () => {
  assert.deepEqual(workflows.TYPES, ['Échange client', 'Contact formulaire']);
});

test('les dates françaises et ISO sont normalisées sans conversion de fuseau', () => {
  assert.equal(workflows.toIsoDate('17/12/2026'), '2026-12-17');
  assert.equal(workflows.toIsoDate('2026-12-17 14:30:00'), '2026-12-17');
  assert.equal(workflows.toIsoDate('date invalide'), '');
});

test('les filtres client tiennent compte de l’action, du type, de la provenance et des dates', () => {
  const clients = [
    { id: 1, last_name: 'Ali', first_name: 'Sana', origin: 'Site', created_at: '2026-12-01' },
    { id: 2, last_name: 'Ben Salem', first_name: 'Amine', origin: 'Salon', created_at: '2026-12-15' }
  ];
  const followups = {
    'client:1': { action: 'À relancer', type: 'Échange client' },
    'client:2': { action: 'Terminé', type: 'Contact formulaire' }
  };
  assert.deepEqual(workflows.filterClients(clients, { action: 'À relancer' }, followups).map(c => c.id), [1]);
  assert.deepEqual(workflows.filterClients(clients, { type: 'Contact formulaire' }, followups).map(c => c.id), [2]);
  assert.deepEqual(workflows.filterClients(clients, { provenance: 'Salon' }, followups).map(c => c.id), [2]);
  assert.deepEqual(workflows.filterClients(clients, { from: '2026-12-10', to: '2026-12-31' }, followups).map(c => c.id), [2]);
  assert.deepEqual(workflows.filterClients(clients, { search: 'sana' }, followups).map(c => c.id), [1]);
});
