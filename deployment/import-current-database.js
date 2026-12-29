'use strict';

// Restauration locale vers une NOUVELLE base MySQL vide. Aucune donnée n'est envoyée au chat.
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const snapshotPath = path.join(__dirname, 'managed-export.json');
const dryRun = process.argv.includes('--dry-run');

function ident(value) {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(value)) throw new Error(`Identifiant SQL invalide : ${value}`);
  return `\`${value}\``;
}
function value(value) {
  return value && value.type === 'Buffer' ? Buffer.from(value.base64, 'base64') : value;
}

(async () => {
  if (!process.env.TARGET_DATABASE_URL) throw new Error('TARGET_DATABASE_URL est requis');
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  const tables = snapshot.order || Object.keys(snapshot.tables || {});
  if (!tables.length) throw new Error('Snapshot vide');

  const connection = await mysql.createConnection({
    uri: process.env.TARGET_DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true
  });
  let transaction = false;
  let foreignKeysDisabled = false;
  try {
    const seededTables = new Set([
      'crm_migrations', 'relooking_auth_users', 'crm_provenances',
      'crm_cash_accounts', 'crm_expense_categories', 'crm_cheque_banks'
    ]);
    for (const table of tables) {
      const [existing] = await connection.query(`SELECT COUNT(*) AS n FROM ${ident(table)}`);
      if (Number(existing[0].n) !== 0 && !seededTables.has(table)) {
        throw new Error(`Restauration refusée : ${table} contient déjà ${existing[0].n} ligne(s)`);
      }
    }

    await connection.beginTransaction();
    transaction = true;
    await connection.query('SET FOREIGN_KEY_CHECKS=0');
    foreignKeysDisabled = true;

    for (const table of tables) {
      const definition = snapshot.tables[table];
      if (!definition || !Array.isArray(definition.columns) || !Array.isArray(definition.rows)) {
        throw new Error(`Définition invalide pour ${table}`);
      }
      const columns = definition.columns;
      columns.forEach(ident);
      if (table === 'crm_migrations') continue;
      if (!definition.rows.length) continue;
      const verb = seededTables.has(table) ? 'REPLACE INTO' : 'INSERT INTO';
      const sql = `${verb} ${ident(table)} (${columns.map(ident).join(',')}) VALUES (${columns.map(() => '?').join(',')})`;
      for (const row of definition.rows) {
        await connection.query(sql, columns.map(column => value(row[column])));
      }
      console.log(`${table}: ${definition.rows.length} ligne(s) restaurée(s)`);
    }

    for (const table of tables) {
      const [count] = await connection.query(`SELECT COUNT(*) AS n FROM ${ident(table)}`);
      const expected = table === 'crm_migrations' ? Math.max(Number(count[0].n), snapshot.tables[table].rows.length) : snapshot.tables[table].rows.length;
      if (Number(count[0].n) !== expected) throw new Error(`Contrôle ${table} : ${count[0].n} au lieu de ${expected}`);
    }

    if (dryRun) await connection.rollback();
    else await connection.commit();
    transaction = false;
    console.log(dryRun ? 'Dry-run validé et annulé.' : 'Restauration complète validée.');
  } catch (error) {
    if (transaction) {
      try { await connection.rollback(); } catch {}
    }
    throw error;
  } finally {
    if (foreignKeysDisabled) {
      try { await connection.query('SET FOREIGN_KEY_CHECKS=1'); } catch {}
    }
    await connection.end();
  }
})().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
