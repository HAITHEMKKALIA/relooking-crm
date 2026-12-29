const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const business = require('../business');
const invoiceRules = require('../invoice-rules');

const snapshotPath = path.join(__dirname, 'managed-export.json');
const officialPath = path.join(__dirname, '..', 'data', 'official-db.json');
const DRY_RUN = process.argv.includes('--dry-run');
const ALLOWED_TABLES = new Set([
  'crm_migrations', 'relooking_state', 'relooking_official', 'relooking_auth_users',
  'crm_clients', 'crm_services', 'crm_appointments', 'crm_invoices',
  'crm_invoice_items', 'crm_payments', 'crm_cash_closures'
]);
const BUSINESS_TABLES = [
  'crm_clients', 'crm_services', 'crm_appointments', 'crm_invoices',
  'crm_invoice_items', 'crm_payments', 'crm_cash_movements', 'crm_advances',
  'crm_expenses'
];
const noUpdate = new Set(['id', 'migration_key', 'key', 'login', 'invoice_number', 'password_hash']);

function restoreValue(value) {
  return value && value.type === 'Buffer' ? Buffer.from(value.base64, 'base64') : value;
}
function ident(value) {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(value)) throw new Error(`Identifiant SQL invalide dans le snapshot: ${value}`);
  return `\`${value}\``;
}
function loadJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
async function countRows(conn, table) {
  const [[row]] = await conn.query(`SELECT COUNT(*) AS n FROM ${ident(table)}`);
  return Number(row.n);
}

(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  if (!fs.existsSync(snapshotPath) || !fs.existsSync(officialPath)) {
    throw new Error('Les deux sources de restauration requises doivent être présentes localement.');
  }
  const snapshot = loadJson(snapshotPath);
  const official = loadJson(officialPath);
  const order = snapshot.order || Object.keys(snapshot.tables || {});
  if (!snapshot.tables || !Array.isArray(order)) throw new Error('Snapshot invalide.');
  for (const table of order) {
    if (!ALLOWED_TABLES.has(table)) throw new Error(`Table inattendue dans le snapshot: ${table}`);
    const def = snapshot.tables[table];
    if (!def || !Array.isArray(def.columns) || !Array.isArray(def.rows)) throw new Error(`Définition invalide pour ${table}.`);
    def.columns.forEach(ident);
    for (const row of def.rows) if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`Ligne invalide dans ${table}.`);
  }
  if (!Array.isArray(official.CL) || !Array.isArray(official.LF) || !Array.isArray(official.RDV)) throw new Error('Export officiel incomplet.');

  const url = new URL(process.env.DATABASE_URL);
  const conn = await mysql.createConnection({
    host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password), database: decodeURIComponent(url.pathname.replace(/^\//, '')),
    ssl: { rejectUnauthorized: false }, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true
  });
  let inTransaction = false;
  let fkDisabled = false;
  try {
    const before = {};
    for (const table of BUSINESS_TABLES) before[table] = await countRows(conn, table);
    const occupied = Object.entries(before).filter(([, count]) => count !== 0);
    if (occupied.length) throw new Error(`Restauration refusée : la base métier n'est pas vide (${occupied.map(([t,n]) => `${t}=${n}`).join(', ')}).`);

    await conn.beginTransaction(); inTransaction = true;
    await conn.query('SET FOREIGN_KEY_CHECKS=0'); fkDisabled = true;
    for (const table of order) {
      const definition = snapshot.tables[table];
      if (!definition.rows.length) continue;
      const columns = definition.columns;
      if (!columns.length || columns.some(column => !definition.rows.every(row => Object.hasOwn(row, column)))) {
        throw new Error(`Colonnes ou valeurs incohérentes dans ${table}.`);
      }
      const names = columns.map(ident).join(',');
      const updates = table === 'relooking_auth_users'
        ? ''
        : columns.filter(column => !noUpdate.has(column)).map(column => `${ident(column)}=VALUES(${ident(column)})`).join(',');
      const sql = `INSERT INTO ${ident(table)} (${names}) VALUES (${columns.map(() => '?').join(',')}) ON DUPLICATE KEY UPDATE ${updates || '`id`=`id`'}`;
      for (const row of definition.rows) await conn.query(sql, columns.map(column => restoreValue(row[column])));
      // Conserver le mot de passe saisi pour le nouveau déploiement; restaurer les hashes d’employés seulement s’ils sont absents.
      if (table === 'relooking_auth_users') {
        for (const row of definition.rows) if (row.password_hash && row.id) {
          await conn.query('UPDATE relooking_auth_users SET password_hash=? WHERE id=? AND (password_hash IS NULL OR password_hash=\'\')', [restoreValue(row.password_hash), row.id]);
        }
      }
      console.log(`${table}: ${definition.rows.length} ligne(s) source`);
    }

    // Le snapshot conserve le premier état normalisé. Rejouer la normalisation métier version 9
    // depuis la source officielle, dans la même transaction, pour corriger les anciennes lignes/paiements générés.
    await business.seedInvoices(conn, official);
    const facts = invoiceRules.buildInvoiceFacts(official);
    const expectedItems = facts.reduce((sum, fact) => sum + fact.lines.length, 0);
    const expectedPayments = facts.reduce((sum, fact) => sum + fact.events.filter(event => event.amount > 0).length + (fact.bankPaid > 0 ? 1 : 0), 0);
    const checks = {};
    for (const table of ['crm_clients', 'crm_services', 'crm_appointments', 'crm_invoices', 'crm_invoice_items', 'crm_payments']) checks[table] = await countRows(conn, table);
    const expected = {
      crm_clients: official.CL.length,
      crm_appointments: official.RDV.length,
      crm_invoices: facts.length,
      crm_invoice_items: expectedItems,
      crm_payments: expectedPayments
    };
    for (const [table, count] of Object.entries(expected)) if (checks[table] !== count) throw new Error(`Contrôle ${table} en échec: ${checks[table]} au lieu de ${count}.`);

    if (DRY_RUN) { await conn.rollback(); inTransaction = false; }
    else { await conn.commit(); inTransaction = false; }
    console.log(JSON.stringify({ mode: DRY_RUN ? 'dry-run (annulé)' : 'import validé', exportedAt: snapshot.exportedAt, counts: checks, flags: invoiceRules.summarize(facts).byFlag }, null, 2));
  } catch (error) {
    if (inTransaction) { try { await conn.rollback(); } catch {} inTransaction = false; }
    throw error;
  } finally {
    if (fkDisabled) { try { await conn.query('SET FOREIGN_KEY_CHECKS=1'); } catch {} }
    await conn.end();
  }
})().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
