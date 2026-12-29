/* État du symbole € au planning : règle métier pure, sans écriture de données. */
(function (root, factory) {
  const kit = factory();
  if (typeof module === 'object' && module.exports) module.exports = kit;
  if (root) root.RelookingPlanningPayment = kit;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const amount = value => {
    const parsed = Number(String(value == null ? '' : value).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'));
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  };

  function state(input = {}) {
    const status = String(input.invoiceStatus ?? input.invoice_status ?? '').toLowerCase();
    const hasInvoice = !['draft', 'cancelled'].includes(status) && Boolean(
      input.hasInvoice ?? input.has_invoice ?? input.invoiceId ?? input.invoice_id ??
      input.invoiceNumber ?? input.invoice_number ?? input.facn ?? input.invoiceTotalTtc ?? input.invoice_total_ttc
    );
    const total = amount(input.invoiceTotalTtc ?? input.invoice_total_ttc);
    const paid = amount(input.invoicePaidTtc ?? input.invoice_paid_ttc);
    const advance = amount(input.advanceRemainingTtc ?? input.client_advance_remaining_ttc);

    // Le vert est réservé à la totalité de la facture et reste prioritaire sur une avance.
    if (hasInvoice && ((total > 0 && paid + 0.000001 >= total) || (total === 0 && status === 'paid'))) return 'green';
    // « Facture déjà établie : Oui » suffit pour l'orange, même sans paiement enregistré.
    if (hasInvoice || advance > 0) return 'orange';
    return 'red';
  }

  return { state };
});
