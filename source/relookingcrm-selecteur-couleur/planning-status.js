/* Relooking CRM — reconnaissance unique des rendez-vous annulés ou déplacés. */
(function (root, factory) {
  const kit = factory();
  if (typeof module === 'object' && module.exports) module.exports = kit;
  if (root) root.RelookingPlanningStatus = kit;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const CANCELLED = new Set([
    'annulation', 'annule', 'annulee', 'rdv annule', 'rdv annulee',
    'cancelled', 'canceled', 'cancel',
    'deplace', 'deplacee', 'deplacement', 'rdv deplace', 'rdv deplacee',
    'moved', 'reporte', 'reportee'
  ]);

  function normalize(status) {
    return String(status == null ? '' : status)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function isCancelled(status) {
    const value = normalize(status && typeof status === 'object' ? status.status : status);
    return CANCELLED.has(value) || /^annulee? (?:pour |par )?deplacement$/.test(value);
  }

  return { normalize, isCancelled };
});
