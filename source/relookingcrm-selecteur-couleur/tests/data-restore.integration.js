// Validation post-restauration : agrégats uniquement, aucune valeur personnelle imprimée.
const assert = require('assert');
const mysql = require('mysql2/promise');
const { buildInvoiceFacts, summarize } = require('../invoice-rules');
const { buildLedger } = require('../cash-ledger');
const official = require('../data/official-db.json');
const cashSource = require('../data/cash-ledger.json');
const expected = { clients: 1058, services: 123, appointments: 11898, invoices: 862, cashMovements: 1388 };
function dbConfig() {
  const u = new URL(process.env.DATABASE_URL);
  return { host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: decodeURIComponent(u.pathname.slice(1)), ssl: { rejectUnauthorized: false }, dateStrings: true };
}
(async () => {
  const db = await mysql.createConnection(dbConfig());
  try {
    const count = async table => { const [[r]] = await db.query(`SELECT COUNT(*) n FROM \`${table}\``); return Number(r.n); };
    const actual = {
      clients: await count('crm_clients'), services: await count('crm_services'),
      appointments: await count('crm_appointments'), invoices: await count('crm_invoices'),
      invoiceItems: await count('crm_invoice_items'), payments: await count('crm_payments'),
      cashMovements: Number((await db.query("SELECT COUNT(*) n FROM crm_cash_movements WHERE source_ref LIKE 'legacy:%'"))[0][0].n),
      advances: await count('crm_advances'), expenses: await count('crm_expenses')
    };
    for (const k of Object.keys(expected)) assert.strictEqual(actual[k], expected[k], `${k}: volume restauré inattendu`);
    const facts = buildInvoiceFacts(official);
    const expectedItems = facts.reduce((n, f) => n + f.lines.length, 0);
    const expectedPayments = facts.reduce((n, f) => n + f.events.filter(e => e.amount > 0).length + (f.bankPaid > 0 ? 1 : 0), 0);
    assert.strictEqual(actual.invoiceItems, expectedItems);
    assert.strictEqual(actual.payments, expectedPayments);
    const [suggestions] = await db.query("SELECT COUNT(*) n, SUM(client_id IS NULL) unlinked, SUM(review_flag=1) flagged, SUM(review_reasons IS NOT NULL AND review_reasons<>'') explained FROM crm_cash_movements WHERE source_ref LIKE 'legacy:%' AND kind IN ('client_payment','client_advance')");
    const s = suggestions[0];
    assert(Number(s.n) > 0 && Number(s.unlinked) === Number(s.n) && Number(s.flagged) === Number(s.n) && Number(s.explained) === Number(s.n), 'Les rapprochements clients doivent rester non validés et expliqués.');
    const [balances] = await db.query("SELECT a.code, a.opening_balance + COALESCE(SUM(CASE WHEN m.voided_at IS NULL AND m.operation_date<='2026-12-14' THEN m.amount ELSE 0 END),0) balance FROM crm_cash_accounts a LEFT JOIN crm_cash_movements m ON m.account_id=a.id GROUP BY a.id,a.code,a.opening_balance");
    const b = Object.fromEntries(balances.map(r => [r.code, Number(r.balance)]));
    assert(Math.abs(b.caisse - 3453.473) < 0.0005, `Solde caisse inattendu: ${b.caisse}`);
    assert(Math.abs(b.banque - 2199.615) < 0.0005, `Solde banque inattendu: ${b.banque}`);
    const invoiceSummary = summarize(facts);
    assert.strictEqual(invoiceSummary.invoices, expected.invoices);
    assert.strictEqual(invoiceSummary.withFlags, 84, 'Les anomalies signalées ne doivent pas être masquées.');
    assert.strictEqual(await count('relooking_auth_users'), 6);
    console.log(JSON.stringify({ status: 'restore verification passed', counts: actual, clientSuggestions: Number(s.n), unvalidatedClientLinks: Number(s.unlinked), balances: { caisse: b.caisse, banque: b.banque }, invoicesWithReviewFlags: invoiceSummary.withFlags }, null, 2));
  } finally { await db.end(); }
})().catch(e => { console.error(e.stack || e.message); process.exitCode = 1; });
