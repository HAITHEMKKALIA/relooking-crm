// Présentation métier des règlements de factures dans le journal de Trésorerie.
// Aucune écriture n'est modifiée : les champs displayKind/displayDescription sont seulement ajoutés à la réponse API.
const { clean, toMillimes } = require('./cash-rules');

const PAYMENT_KINDS = new Set(['client_payment', 'client_advance']);
const asDate = value => value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);

function extractInvoiceNumber(description) {
  const text = clean(description);
  let match = text.match(/^OFFICIAL:SYNC:(?:\d{4}-\d{2}-\d{2}|INVOICE):(\d+)(?::[A-Z0-9_-]+)+$/i);
  if (match) return match[1];
  match = text.match(/^Facture\s+(?:n[°o]\s*)?(\d+)$/i);
  return match ? match[1] : null;
}

function isAutomaticDescription(description) {
  const text = clean(description);
  return !text || /^OFFICIAL:SYNC:/i.test(text) || /^Facture\s+(?:n[°o]\s*)?\d+$/i.test(text);
}

function serviceLabel(lines) {
  const rows = Array.isArray(lines) ? lines : [];
  const amount = line => Number(line.unit_price_ttc ?? line.unitPriceTtc ?? 0) * (Number(line.quantity) || 1) - Number(line.discount_ttc ?? line.discountTtc ?? 0);
  const selected = rows.find(line => amount(line) > 0.0005 && clean(line.label)) || rows.find(line => clean(line.label));
  if (!selected) return '';
  // Les imports officiels préfixent parfois le libellé par son type : « Minceur - BF pack1 ».
  return clean(selected.label).replace(/^[^-]{2,50}\s+-\s+/, '').slice(0, 180);
}

function resolveInvoice(movement, invoicesById, invoicesByNumber) {
  if (movement.invoiceId != null && invoicesById.has(String(movement.invoiceId))) return invoicesById.get(String(movement.invoiceId));
  const number = extractInvoiceNumber(movement.description);
  return number && invoicesByNumber.get(String(number)) || null;
}

function presentMovements(movements, invoices, invoiceLines, relatedMovements) {
  const invoiceRows = Array.isArray(invoices) ? invoices : [];
  const invoicesById = new Map(invoiceRows.map(invoice => [String(invoice.id), invoice]));
  const invoicesByNumber = new Map(invoiceRows.map(invoice => [String(invoice.invoice_number ?? invoice.invoiceNumber), invoice]));
  const linesByInvoice = new Map();
  for (const line of invoiceLines || []) {
    const key = String(line.invoice_id ?? line.invoiceId);
    if (!linesByInvoice.has(key)) linesByInvoice.set(key, []);
    linesByInvoice.get(key).push(line);
  }

  // Reconstitue la chronologie de chaque facture, y compris les versements hors page courante.
  const groups = new Map();
  for (const movement of relatedMovements || []) {
    if (!PAYMENT_KINDS.has(movement.kind) || movement.voidedAt || Number(movement.amount) <= 0) continue;
    const invoice = resolveInvoice(movement, invoicesById, invoicesByNumber);
    if (!invoice) continue;
    const key = String(invoice.id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(movement);
  }

  const presentationByMovement = new Map();
  for (const [invoiceId, rows] of groups) {
    const invoice = invoicesById.get(invoiceId);
    rows.sort((a, b) => asDate(a.date).localeCompare(asDate(b.date)) || Number(a.id) - Number(b.id));
    const total = toMillimes(invoice.total_ttc ?? invoice.totalTtc ?? 0);
    const paid = toMillimes(invoice.paid_ttc ?? invoice.paidTtc ?? 0);
    const settled = total > 0 && (paid >= total || invoice.status === 'paid');
    const cashSum = rows.reduce((sum, row) => sum + toMillimes(Math.abs(Number(row.amount) || 0)), 0);
    // Une imputation d'avance réduit la facture sans créer de mouvement d'argent : elle entre dans ce socle non monétaire.
    const nonCashBase = Math.max(0, paid - cashSum);
    let cumulative = nonCashBase;
    rows.forEach((row, index) => {
      const before = cumulative;
      cumulative += toMillimes(Math.abs(Number(row.amount) || 0));
      const reachesTotal = total > 0 && before < total && cumulative >= total;
      const isFinal = settled && (reachesTotal || (index === rows.length - 1 && cumulative >= total));
      const kind = isFinal ? 'client_payment' : 'client_advance';
      const number = clean(invoice.invoice_number ?? invoice.invoiceNumber);
      const service = serviceLabel(linesByInvoice.get(invoiceId));
      const suffix = service ? ` — ${service}` : '';
      presentationByMovement.set(String(row.id), {
        displayKind: kind,
        displayDescription: `${isFinal ? 'Solde de la facture' : 'Avance sur facture'} n° ${number}${suffix}`.slice(0, 255)
      });
    });
  }

  return (movements || []).map(movement => {
    const result = { ...movement };
    if (!PAYMENT_KINDS.has(movement.kind)) return result;
    const calculated = presentationByMovement.get(String(movement.id));
    if (calculated) {
      result.displayKind = calculated.displayKind;
      if (isAutomaticDescription(movement.description)) result.displayDescription = calculated.displayDescription;
      return result;
    }
    // Même si la facture n'existe plus, ne jamais exposer la référence technique de synchronisation.
    const number = extractInvoiceNumber(movement.description);
    if (number && isAutomaticDescription(movement.description)) {
      result.displayDescription = `${movement.kind === 'client_advance' ? 'Avance sur facture' : 'Règlement de la facture'} n° ${number}`;
    }
    return result;
  });
}

module.exports = { extractInvoiceNumber, isAutomaticDescription, serviceLabel, presentMovements };
