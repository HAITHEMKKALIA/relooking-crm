// Transformation pure du classeur (data/cash-ledger.json) en journal de trésorerie.
// Aucun accès base : testable sans MySQL (tests/cash-ledger.test.js) et utilisée par database/import-cash-ledger.js.
const rules = require('./cash-rules');
const { clean, plain, nameKeys, normalizeMethod, groupUuid } = rules;

const OPENING = "Solde d'ouverture";
const CATEGORY_MAP = { 'Autre dépense': 'Autre', 'CNSS, fiscalité, banque': 'CNSS et fiscalité' };
const KIND_BY_CATEGORY = {
  'Avance client': 'client_advance',
  'Règlement client': 'client_payment',
  'Solde / tranche de cure': 'client_payment',
  'Apport associée': 'owner_in',
  'Retrait associée': 'owner_out',
  'Virement interne': 'transfer',
  'Virement interne non apparié': 'transfer',
  'Avance versée (salaire)': 'advance_paid',
  'Avance versée (sponsoring)': 'advance_paid'
};

// clients : [{id, last_name, first_name}]
function buildClientIndex(clients) {
  const index = new Map();
  for (const c of clients) {
    for (const key of new Set(nameKeys(c.last_name, c.first_name))) {
      if (!key) continue;
      if (!index.has(key)) index.set(key, new Set());
      index.get(key).add(c.id);
    }
  }
  return index;
}
function matchClient(index, label) {
  const key = plain(label);
  const ids = key ? index.get(key) : null;
  if (!ids || !ids.size) return { status: 'absent', id: null };
  if (ids.size === 1) return { status: 'unique', id: [...ids][0] };
  return { status: 'multiple', id: null };
}

function buildLedger(rows, clients = []) {
  const index = buildClientIndex(clients);
  const openings = [];
  const movements = [];
  const stats = { clientMatch: { unique: 0, multiple: 0, absent: 0 }, flagged: 0, transfersPaired: 0, transfersUnpaired: 0, advances: 0 };
  const groups = new Map();
  for (const r of rows) if (r.transferGroup) groups.set(r.transferGroup, (groups.get(r.transferGroup) || 0) + 1);
  for (const code of groups.keys()) if (groups.get(code) === 2) stats.transfersPaired += 1;

  for (const r of rows) {
    if (r.category === OPENING) {
      openings.push({ account: r.account, date: r.date, amount: r.amount, sourceRef: `legacy:${r.id}` });
      continue;
    }
    const kind = KIND_BY_CATEGORY[r.category] || 'expense';
    const method = normalizeMethod(r.mode);
    if (!method) throw new Error(`Mode de paiement inconnu ligne ${r.id} : ${r.mode}`);
    const expectedAccount = rules.accountCodeFor(method);
    if (r.account !== expectedAccount) throw new Error(`Compte incohérent ligne ${r.id} : ${r.account} / ${method}`);
    const sign = rules.KIND_SIGN[kind];
    if (sign && Math.sign(r.amount) !== sign) throw new Error(`Signe incohérent ligne ${r.id} (${kind}) : ${r.amount}`);

    const m = {
      sourceRef: `legacy:${r.id}`, date: r.date, account: r.account, amount: r.amount, method, kind,
      counterparty: clean(r.counterparty) || null, description: clean(r.description).slice(0, 255) || null,
      transferGroup: null, chequeBank: clean(r.chequeBank) || null, chequeNumber: clean(r.chequeNumber) || null,
      category: null, clientId: null, advance: null, reviewFlag: 0, reviewReasons: []
    };
    if (kind === 'expense') m.category = CATEGORY_MAP[r.category] || r.category;
    if (kind === 'transfer') {
      if (r.transferGroup && groups.get(r.transferGroup) === 2) m.transferGroup = groupUuid(r.transferGroup);
      else { m.reviewFlag = 1; m.reviewReasons.push('virement non apparié'); stats.transfersUnpaired += 1; }
    }
    if (kind === 'client_payment' || kind === 'client_advance') {
      const found = matchClient(index, r.counterparty);
      stats.clientMatch[found.status] += 1;
      // Un nom, même unique après normalisation, reste une suggestion à confirmer par une personne.
      m.clientId = null;
      m.reviewFlag = 1;
      if (found.status === 'unique') m.reviewReasons.push(`Correspondance suggérée vers le client #${found.id} — validation requise`);
      else m.reviewReasons.push(found.status === 'absent' ? 'client absent du CRM' : 'plusieurs fiches CRM');
    }
    if (kind === 'client_advance') {
      m.advance = { clientId: m.clientId, clientLabel: m.clientId ? null : (clean(r.counterparty) || null), receivedAt: r.date, amount: Math.abs(r.amount), note: m.description };
      stats.advances += 1;
    }
    if (clean(r.flag)) { m.reviewFlag = 1; m.reviewReasons.push(clean(r.flag)); }
    if (m.reviewFlag) stats.flagged += 1;
    movements.push(m);
  }
  return { openings, movements, stats };
}

// Résumé chiffré utilisé par le contrôle de reprise.
function summarize(ledger, upToDate) {
  const acc = { caisse: 0, banque: 0 };
  for (const o of ledger.openings) acc[o.account] += rules.toMillimes(o.amount);
  for (const m of ledger.movements) if (!upToDate || m.date <= upToDate) acc[m.account] += rules.toMillimes(m.amount);
  return { caisse: rules.fromMillimes(acc.caisse), banque: rules.fromMillimes(acc.banque), total: rules.fromMillimes(acc.caisse + acc.banque) };
}
function monthTotals(ledger, month) {
  let debit = 0; let credit = 0;
  for (const m of ledger.movements) if (m.date.startsWith(month)) { const v = rules.toMillimes(m.amount); if (v < 0) debit += v; else credit += v; }
  return { debit: rules.fromMillimes(debit), credit: rules.fromMillimes(credit), balance: rules.fromMillimes(debit + credit) };
}

module.exports = { buildLedger, summarize, monthTotals, matchClient, buildClientIndex };
