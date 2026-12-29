'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');

async function main() {
  assert.equal(process.env.MANUS_WEBDEV_TEST_ACTIVE, '1', 'Refus d’écrire hors environnement isolé');
  const password = process.env.CRM_TEST_PASSWORD;
  assert.ok(password && process.env.DATABASE_URL, 'Paramètres de test isolé manquants');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = `${salt}:${crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex')}`;
  const pool = mysql.createPool(process.env.DATABASE_URL);
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS relooking_auth_users (
      id VARCHAR(80) PRIMARY KEY, login VARCHAR(100) NOT NULL UNIQUE,
      display_name VARCHAR(160) NOT NULL, employee_name VARCHAR(160) NOT NULL,
      role VARCHAR(30) NOT NULL DEFAULT 'employee', legacy_role VARCHAR(40) NOT NULL DEFAULT 'Employé',
      can_schedule TINYINT(1) NOT NULL DEFAULT 1, can_bill TINYINT(1) NOT NULL DEFAULT 0,
      can_chart TINYINT(1) NOT NULL DEFAULT 0, can_online_sale TINYINT(1) NOT NULL DEFAULT 0,
      contract_end DATE NULL, color VARCHAR(30) NOT NULL DEFAULT '#1a2fa0',
      password_hash VARCHAR(220) NULL, active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await pool.query(`INSERT INTO relooking_auth_users
      (id,login,display_name,employee_name,role,legacy_role,can_schedule,can_bill,can_chart,can_online_sale,color,password_hash)
      VALUES('admin-fat','fat','Test Admin','Test Admin','admin','Administrateur',1,1,1,1,'#123456',?)`, [hash]);
  } finally {
    await pool.end();
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
