const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const tables = [
  'crm_migrations',
  'relooking_state',
  'relooking_official',
  'relooking_auth_users',
  'crm_clients',
  'crm_services',
  'crm_appointments',
  'crm_invoices',
  'crm_invoice_items',
  'crm_payments',
  'crm_cash_closures',
  'crm_expenses',
  'crm_client_followups',
  'crm_provenances',
  'crm_cash_accounts',
  'crm_advances',
  'crm_cash_movements',
  'crm_advance_applications',
  'crm_expense_categories',
  'crm_cheque_banks'
];
const outputDir = path.resolve(__dirname);

function jsonValue(value) {
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value)) return { type: 'Buffer', base64: value.toString('base64') };
  return value;
}
function sqlQuote(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? '1' : '0';
  return `'${String(value).replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
}

(async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const db = await mysql.createConnection({ uri: process.env.DATABASE_URL, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true });
  const snapshot = { exportedAt: new Date().toISOString(), tables: {}, order: tables };
  const schema = ['-- Relooking CRM managed database export', `-- Exported at ${snapshot.exportedAt}`, 'SET FOREIGN_KEY_CHECKS=0;'];
  for (const table of tables) {
    const [createRows] = await db.query(`SHOW CREATE TABLE \`${table}\``);
    const createSql = createRows[0][Object.keys(createRows[0]).find((key) => key.toLowerCase().startsWith('create table'))];
    schema.push(`DROP TABLE IF EXISTS \`${table}\`;`, `${createSql};`);
    const [rows] = await db.query(`SELECT * FROM \`${table}\``);
    const columns = rows.length ? Object.keys(rows[0]) : (await db.query(`SHOW COLUMNS FROM \`${table}\``))[0].map((column) => column.Field);
    snapshot.tables[table] = { columns, rows: rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, jsonValue(value)]))) };
    if (rows.length) {
      const columnSql = columns.map((column) => `\`${column}\``).join(',');
      for (const row of rows) schema.push(`INSERT INTO \`${table}\` (${columnSql}) VALUES (${columns.map((column) => sqlQuote(row[column])).join(',')});`);
    }
  }
  schema.push('SET FOREIGN_KEY_CHECKS=1;');
  fs.writeFileSync(path.join(outputDir, 'managed-export.json'), JSON.stringify(snapshot, null, 2) + '\n');
  fs.writeFileSync(path.join(outputDir, 'schema.sql'), schema.join('\n') + '\n');
  await db.end();
  console.log(JSON.stringify({ output: ['database/managed-export.json', 'database/schema.sql'], tables: Object.fromEntries(Object.entries(snapshot.tables).map(([name, value]) => [name, value.rows.length])) }, null, 2));
})().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
