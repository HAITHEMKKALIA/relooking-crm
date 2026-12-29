// À exécuter uniquement dans manus-webdev-test : simule une ancienne table déjà migrée.
const assert = require('assert');
const path = require('path');
const mysql = require('mysql2/promise');
const business = require('../business');
function config() {
  const u = new URL(process.env.DATABASE_URL);
  return { host:u.hostname, port:Number(u.port||3306), user:decodeURIComponent(u.username), password:decodeURIComponent(u.password), database:decodeURIComponent(u.pathname.slice(1)), ssl:{rejectUnauthorized:false} };
}
(async()=>{
  const pool=mysql.createPool(config());
  try {
    await pool.query('ALTER TABLE crm_cash_movements DROP COLUMN review_reasons');
    await business.ensureBusinessSchema(pool,path.join(__dirname,'..','data','official-db.json'));
    const [cols]=await pool.query("SHOW COLUMNS FROM crm_cash_movements LIKE 'review_reasons'");
    assert.strictEqual(cols.length,1,'le démarrage doit réparer la colonne absente sur un ancien schéma');
    console.log('cash-schema-migration: migration additive réussie');
  } finally { await pool.end(); }
})().catch(e=>{console.error(e.stack||e.message);process.exitCode=1});
