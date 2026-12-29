// Reprise des 1 390 opérations de trésorerie (data/cash-ledger.json, issu de relooking_operations_classees.xlsx).
//
//   DATABASE_URL=mysql://... node database/import-cash-ledger.js [--dry-run] [--no-check]
//
// - Rejouable : source_ref = legacy:<id> empêche tout doublon (mouvements, avances et dépenses liés).
// - Une seule transaction : si les soldes finaux ne valent pas caisse 3 453,473 DT et banque 2 199,615 DT
//   au 14/12/2026, tout est annulé. --no-check désactive ce contrôle (nouvelle reprise après usage du CRM).
// - --dry-run exécute tout puis annule : affiche les chiffres sans rien écrire.
const path = require('path');
const mysql = require('mysql2/promise');
const rules = require('../cash-rules');
const cash = require('../cash');
const business = require('../business');
const { buildLedger } = require('../cash-ledger');
const data = require('../data/cash-ledger.json');

const DRY = process.argv.includes('--dry-run');
const NO_CHECK = process.argv.includes('--no-check');
const EXPECTED = { date: '2026-12-14', caisse: 3453.473, banque: 2199.615 };
const METHOD_LABEL = { espece: 'Espèce', carte: 'Carte bancaire', virement: 'Virement', cheque: 'Chèque' };

function databaseConfig() {
  const url = new URL(process.env.DATABASE_URL);
  return { host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: decodeURIComponent(url.pathname.replace(/^\//, '')), ssl: { rejectUnauthorized: false }, dateStrings: true, waitForConnections: true, connectionLimit: 4 };
}

(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const pool = mysql.createPool(databaseConfig());
  await business.ensureBusinessSchema(pool, path.join(__dirname, '..', 'data', 'official-db.json'));
  const [clients] = await pool.query('SELECT id,last_name,first_name FROM crm_clients WHERE active=1');
  const ledger = buildLedger(data.rows, clients);
  const conn = await pool.getConnection();
  const report = { openings: ledger.openings.length, inserted: 0, skipped: 0, advances: 0, expenses: 0, stats: ledger.stats };
  try {
    await conn.beginTransaction();
    const accounts = await cash.accountMap(conn);
    for (const o of ledger.openings) await conn.query('UPDATE crm_cash_accounts SET opening_date=?,opening_balance=?,opening_set=1 WHERE code=?', [o.date, o.amount, o.account]);
    const [existing] = await conn.query("SELECT source_ref FROM crm_cash_movements WHERE source_ref LIKE 'legacy:%'");
    const done = new Set(existing.map(r => r.source_ref));
    const legacyId = m => Number(m.sourceRef.split(':')[1]);
    const ordered = [...ledger.movements].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : legacyId(a) - legacyId(b)));
    for (const m of ordered) {
      if (done.has(m.sourceRef)) { report.skipped += 1; continue; }
      let advanceId = null; let expenseId = null;
      if (m.advance) {
        const [a] = await conn.query('INSERT INTO crm_advances(client_id,client_label,received_at,amount,status,note) VALUES(?,?,?,?,?,?)', [m.advance.clientId, m.advance.clientLabel, m.advance.receivedAt, m.advance.amount, 'open', m.advance.note]);
        advanceId = a.insertId; report.advances += 1;
      }
      if (m.kind === 'expense') {
        const [x] = await conn.query('INSERT INTO crm_expenses(source_ref,expense_date,category,label,amount_ttc,payment_method,beneficiary,note,created_by,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?)', [`legacy-cash:${legacyId(m)}`, m.date, m.category, m.description, Math.abs(m.amount), METHOD_LABEL[m.method], m.counterparty, null, 'import-cash-ledger', 'import-cash-ledger']);
        expenseId = x.insertId; report.expenses += 1;
      }
      const id = await cash.insertMovement(conn, { ...m, accountId: accounts.get(m.account).id, advanceId, expenseId, createdBy: 'import-cash-ledger' });
      if (expenseId) await conn.query('UPDATE crm_expenses SET movement_id=? WHERE id=?', [id, expenseId]);
      if (m.chequeBank) await conn.query('INSERT IGNORE INTO crm_cheque_banks(name) VALUES(?)', [rules.clean(m.chequeBank).slice(0, 60)]);
      report.inserted += 1;
    }
    // Contrôle chiffré final.
    const caisse = await conn.query('SELECT (SELECT opening_balance FROM crm_cash_accounts WHERE code=?) + COALESCE((SELECT SUM(m.amount) FROM crm_cash_movements m JOIN crm_cash_accounts a ON a.id=m.account_id WHERE a.code=? AND m.voided_at IS NULL AND m.operation_date<=?),0) b', ['caisse', 'caisse', EXPECTED.date]).then(([r]) => Number(r[0].b));
    const banque = await conn.query('SELECT (SELECT opening_balance FROM crm_cash_accounts WHERE code=?) + COALESCE((SELECT SUM(m.amount) FROM crm_cash_movements m JOIN crm_cash_accounts a ON a.id=m.account_id WHERE a.code=? AND m.voided_at IS NULL AND m.operation_date<=?),0) b', ['banque', 'banque', EXPECTED.date]).then(([r]) => Number(r[0].b));
    report.balances = { date: EXPECTED.date, caisse: Math.round(caisse * 1000) / 1000, banque: Math.round(banque * 1000) / 1000, total: Math.round((caisse + banque) * 1000) / 1000 };
    const ok = Math.abs(caisse - EXPECTED.caisse) < 0.0005 && Math.abs(banque - EXPECTED.banque) < 0.0005;
    if (!ok && !NO_CHECK) throw new Error(`Contrôle échoué : caisse ${report.balances.caisse} (attendu ${EXPECTED.caisse}), banque ${report.balances.banque} (attendu ${EXPECTED.banque}). Rien n'a été écrit.`);
    if (DRY) { await conn.rollback(); report.dryRun = true; } else await conn.commit();
    console.log(JSON.stringify(report, null, 2));
  } catch (e) {
    try { await conn.rollback(); } catch {}
    throw e;
  } finally { conn.release(); await pool.end(); }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
