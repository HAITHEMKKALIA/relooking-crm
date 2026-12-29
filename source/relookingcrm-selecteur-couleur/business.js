const fs = require('fs');
const invoiceRules = require('./invoice-rules');
const cash = require('./cash');
const cashRules = require('./cash-rules');
const clientBalance = require('./client-balance');

const DEFAULT_PROVENANCES = ['connaissance','Convention BH bank','convention MAE','convention OACA','Facebook','Foire','Formulaire Site Internet','Google','Google Ads','Instagram','Média Radio','Parrainage','Passager','Pub presse','Réabonnement','recommandation','rencontre évènement','Télémarketing'];

function clean(value) {
  return String(value == null ? '' : value).trim();
}

function parseMoney(value) {
  const n = Number(String(value == null ? '' : value).replace(/\s/g, '').replace(',', '.').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0; // dinar tunisien : 3 décimales (millimes)
}

function parseDate(value) {
  const s = clean(value);
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

function dateTime(date, time = '09:00:00') {
  const d = parseDate(date) || new Date().toISOString().slice(0, 10);
  const t = /^(\d{1,2}):(\d{2})/.test(clean(time)) ? clean(time).slice(0, 5) + ':00' : '09:00:00';
  return `${d} ${t}`;
}

function splitName(row) {
  return { lastName: clean(row?.[2]), firstName: clean(row?.[3]) };
}

async function bulkInsert(pool, table, columns, rows, updateSql, batchSize = 250) {
  if (!rows.length) return;
  const marks = `(${columns.map(() => '?').join(',')})`;
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    const values = batch.flat();
    await pool.query(`INSERT INTO ${table}(${columns.join(',')}) VALUES ${batch.map(() => marks).join(',')} ON DUPLICATE KEY UPDATE ${updateSql}`, values);
  }
}

async function ensureBusinessSchema(pool, officialFile) {
  await pool.query(`CREATE TABLE IF NOT EXISTS crm_migrations (
    version INT PRIMARY KEY,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  const [versions] = await pool.query('SELECT version FROM crm_migrations');
  const done = new Set(versions.map((r) => r.version));
  try { await pool.query('ALTER TABLE crm_payments ADD COLUMN source_ref VARCHAR(80) NULL'); } catch (error) { if (!/Duplicate column|doesn't exist/i.test(error.message)) throw error; }
  try { await pool.query('CREATE UNIQUE INDEX crm_payments_source_ref_uq ON crm_payments(source_ref)'); } catch (error) { if (!/Duplicate key name|already exists|doesn't exist/i.test(error.message)) throw error; }
  if (!done.has(1)) {
    await pool.query(`CREATE TABLE IF NOT EXISTS crm_clients (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      source_ref VARCHAR(80) NULL UNIQUE,
      kind VARCHAR(30) NOT NULL DEFAULT 'Client',
      civility VARCHAR(20) NULL,
      last_name VARCHAR(160) NOT NULL,
      first_name VARCHAR(160) NOT NULL,
      email VARCHAR(255) NULL,
      phone VARCHAR(60) NULL,
      origin VARCHAR(120) NULL,
      address VARCHAR(255) NULL,
      postal_code VARCHAR(30) NULL,
      city VARCHAR(120) NULL,
      country VARCHAR(120) NULL,
      notes TEXT NULL,
      birth_date DATE NULL,
      reliability VARCHAR(40) NULL,
      vaccination VARCHAR(20) NULL,
      active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_clients_name (last_name, first_name),
      INDEX idx_clients_phone (phone),
      INDEX idx_clients_origin (origin)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await pool.query(`CREATE TABLE IF NOT EXISTS crm_services (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      source_ref VARCHAR(80) NULL UNIQUE,
      name VARCHAR(255) NOT NULL,
      category VARCHAR(120) NOT NULL DEFAULT 'Autre',
      duration_minutes INT NOT NULL DEFAULT 60,
      sessions INT NOT NULL DEFAULT 1,
      price_ttc DECIMAL(12,2) NOT NULL DEFAULT 0,
      active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_service_name (name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await pool.query(`CREATE TABLE IF NOT EXISTS crm_appointments (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      source_ref VARCHAR(80) NULL UNIQUE,
      client_id BIGINT UNSIGNED NULL,
      service_id BIGINT UNSIGNED NULL,
      employee_name VARCHAR(160) NULL,
      starts_at DATETIME NOT NULL,
      ends_at DATETIME NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'planned',
      room VARCHAR(80) NULL,
      notes TEXT NULL,
      created_by VARCHAR(80) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (client_id) REFERENCES crm_clients(id) ON DELETE SET NULL,
      FOREIGN KEY (service_id) REFERENCES crm_services(id) ON DELETE SET NULL,
      INDEX idx_appointments_time (starts_at, ends_at),
      INDEX idx_appointments_client (client_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await pool.query(`CREATE TABLE IF NOT EXISTS crm_invoices (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      source_ref VARCHAR(80) NULL UNIQUE,
      invoice_number VARCHAR(80) NOT NULL UNIQUE,
      client_id BIGINT UNSIGNED NULL,
      issued_at DATE NOT NULL,
      employee_name VARCHAR(160) NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'draft',
      subtotal_ht DECIMAL(12,2) NOT NULL DEFAULT 0,
      tax_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
      total_ttc DECIMAL(12,2) NOT NULL DEFAULT 0,
      paid_ttc DECIMAL(12,2) NOT NULL DEFAULT 0,
      created_by VARCHAR(80) NULL,
      pdf_comment TEXT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (client_id) REFERENCES crm_clients(id) ON DELETE SET NULL,
      INDEX idx_invoices_date (issued_at),
      INDEX idx_invoices_client (client_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await pool.query(`CREATE TABLE IF NOT EXISTS crm_invoice_items (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      invoice_id BIGINT UNSIGNED NOT NULL,
      service_id BIGINT UNSIGNED NULL,
      label VARCHAR(255) NOT NULL,
      quantity DECIMAL(10,2) NOT NULL DEFAULT 1,
      unit_price_ttc DECIMAL(12,2) NOT NULL DEFAULT 0,
      discount_ttc DECIMAL(12,2) NOT NULL DEFAULT 0,
      tax_rate DECIMAL(5,2) NOT NULL DEFAULT 19,
      FOREIGN KEY (invoice_id) REFERENCES crm_invoices(id) ON DELETE CASCADE,
      FOREIGN KEY (service_id) REFERENCES crm_services(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await pool.query(`CREATE TABLE IF NOT EXISTS crm_payments (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      source_ref VARCHAR(80) NULL UNIQUE,
      invoice_id BIGINT UNSIGNED NOT NULL,
      paid_at DATETIME NOT NULL,
      amount_ttc DECIMAL(12,2) NOT NULL,
      method VARCHAR(40) NOT NULL,
      reference VARCHAR(120) NULL,
      note VARCHAR(255) NULL,
      created_by VARCHAR(80) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (invoice_id) REFERENCES crm_invoices(id) ON DELETE CASCADE,
      INDEX idx_payments_date (paid_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await pool.query(`CREATE TABLE IF NOT EXISTS crm_cash_closures (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      closure_date DATE NOT NULL UNIQUE,
      closed_by VARCHAR(80) NOT NULL,
      total_ttc DECIMAL(12,2) NOT NULL DEFAULT 0,
      note VARCHAR(255) NULL,
      closed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await pool.query('INSERT INTO crm_migrations(version) VALUES (1)');
  }
  if (!done.has(2)) {
    await seedFromOfficial(pool, officialFile);
    await pool.query('INSERT INTO crm_migrations(version) VALUES (2)');
  }
  if (!done.has(3)) {
    await pool.query(`CREATE TABLE IF NOT EXISTS crm_expenses (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      source_ref VARCHAR(120) NULL UNIQUE,
      expense_date DATE NOT NULL,
      category VARCHAR(120) NOT NULL,
      label VARCHAR(255) NULL,
      amount_ttc DECIMAL(12,2) NOT NULL,
      payment_method VARCHAR(40) NOT NULL,
      beneficiary VARCHAR(160) NULL,
      note TEXT NULL,
      created_by VARCHAR(80) NOT NULL,
      updated_by VARCHAR(80) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_expenses_date (expense_date),
      INDEX idx_expenses_category (category),
      INDEX idx_expenses_author (created_by)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await pool.query(`CREATE TABLE IF NOT EXISTS crm_client_followups (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      row_key VARCHAR(80) NOT NULL UNIQUE,
      client_id BIGINT UNSIGNED NULL,
      payload_json LONGTEXT NOT NULL,
      created_by VARCHAR(80) NOT NULL,
      updated_by VARCHAR(80) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (client_id) REFERENCES crm_clients(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await pool.query('INSERT INTO crm_migrations(version) VALUES (3)');
  }
  if (!done.has(4)) {
    await migrateLegacyState(pool);
    await pool.query('INSERT INTO crm_migrations(version) VALUES (4)');
  }
  if (!done.has(5)) {
    await pool.query(`CREATE TABLE IF NOT EXISTS crm_provenances (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(120) NOT NULL UNIQUE,
      active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await bulkInsert(pool, 'crm_provenances', ['name'], DEFAULT_PROVENANCES.map(name => [name]), 'name=VALUES(name)');
    await pool.query('INSERT INTO crm_migrations(version) VALUES (5)');
  }
  if (!done.has(6)) {
    // Relations : employés (FK vers relooking_auth_users), lignes de facture -> prestations, nettoyage des paiements.
    for (const table of ['crm_appointments', 'crm_invoices']) {
      try { await pool.query(`ALTER TABLE ${table} ADD COLUMN employee_id VARCHAR(80) NULL`); } catch (error) { if (!/Duplicate column/i.test(error.message)) throw error; }
      try { await pool.query(`ALTER TABLE ${table} ADD CONSTRAINT fk_${table}_employee FOREIGN KEY (employee_id) REFERENCES relooking_auth_users(id) ON DELETE SET NULL`); } catch (error) { if (!/Duplicate|already exists/i.test(error.message)) throw error; }
      try { await pool.query(`CREATE INDEX idx_${table}_employee ON ${table}(employee_id)`); } catch (error) { if (!/Duplicate key name|already exists/i.test(error.message)) throw error; }
      await pool.query(`UPDATE ${table} t JOIN relooking_auth_users u ON LOWER(TRIM(u.employee_name))=LOWER(TRIM(t.employee_name)) SET t.employee_id=u.id WHERE t.employee_id IS NULL`);
    }
    await pool.query('UPDATE crm_invoice_items i JOIN crm_services s ON LOWER(TRIM(s.name))=LOWER(TRIM(i.label)) SET i.service_id=s.id WHERE i.service_id IS NULL');
    // L'import d'origine avait stocké le téléphone du client dans le mode de paiement.
    await pool.query("UPDATE crm_payments SET method='Autre' WHERE method REGEXP '^[0-9+ ]{6,}$'");
    await pool.query('UPDATE crm_appointments a LEFT JOIN crm_services s ON s.id=a.service_id SET a.ends_at=DATE_ADD(a.starts_at, INTERVAL COALESCE(s.duration_minutes,60) MINUTE) WHERE a.ends_at<=a.starts_at');
    await pool.query('INSERT INTO crm_migrations(version) VALUES (6)');
  }
  if (!done.has(7)) {
    // Trésorerie : comptes caisse/banque, journal signé, avances clients, catégories et banques de chèques.
    await cash.ensureCashSchema(pool);
    await pool.query('INSERT INTO crm_migrations(version) VALUES (7)');
  }
  if (!done.has(8)) {
    // Précision des montants : le dinar a 3 décimales, comme le journal de trésorerie (migration 7).
    for (const sql of [
      'ALTER TABLE crm_services MODIFY price_ttc DECIMAL(12,3) NOT NULL DEFAULT 0',
      'ALTER TABLE crm_invoices MODIFY subtotal_ht DECIMAL(12,3) NOT NULL DEFAULT 0, MODIFY tax_amount DECIMAL(12,3) NOT NULL DEFAULT 0, MODIFY total_ttc DECIMAL(12,3) NOT NULL DEFAULT 0, MODIFY paid_ttc DECIMAL(12,3) NOT NULL DEFAULT 0',
      'ALTER TABLE crm_invoice_items MODIFY unit_price_ttc DECIMAL(12,3) NOT NULL DEFAULT 0, MODIFY discount_ttc DECIMAL(12,3) NOT NULL DEFAULT 0',
      'ALTER TABLE crm_payments MODIFY amount_ttc DECIMAL(12,3) NOT NULL',
      'ALTER TABLE crm_expenses MODIFY amount_ttc DECIMAL(12,3) NOT NULL',
      'ALTER TABLE crm_cash_closures MODIFY total_ttc DECIMAL(12,3) NOT NULL DEFAULT 0'
    ]) await pool.query(sql);
    await pool.query('INSERT INTO crm_migrations(version) VALUES (8)');
  }
  if (!done.has(9)) {
    // Facturation → trésorerie : commentaire interne et mode de paiement conservés sur la facture, puis réimport corrigé
    // (prestations réelles, paiements réellement encaissés au lieu du total TTC des non soldées).
    await ensureInvoiceColumns(pool);
    if (fs.existsSync(officialFile)) await seedInvoices(pool, JSON.parse(fs.readFileSync(officialFile, 'utf8')));
    await pool.query('INSERT INTO crm_migrations(version) VALUES (9)');
  }
  if (!done.has(10)) {
    for (const sql of [
      'ALTER TABLE crm_clients ADD COLUMN reliability VARCHAR(40) NULL',
      'ALTER TABLE crm_clients ADD COLUMN vaccination VARCHAR(20) NULL'
    ]) {
      try { await pool.query(sql); }
      catch (error) { if (!/Duplicate column/i.test(error.message)) throw error; }
    }
    await pool.query('INSERT INTO crm_migrations(version) VALUES (10)');
  }
  // Les évolutions additives de trésorerie doivent aussi s’appliquer aux bases déjà en version 10.
  await cash.ensureCashSchema(pool);
  await ensureInvoiceColumns(pool);
  await ensureCreditSchema(pool);
  await ensureQuoteSchema(pool);
}

async function ensureCreditSchema(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS crm_credits (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    invoice_id BIGINT UNSIGNED NOT NULL,
    amount_ttc DECIMAL(12,3) NOT NULL,
    credit_type VARCHAR(60) NOT NULL,
    method VARCHAR(40) NULL,
    comment VARCHAR(255) NOT NULL,
    created_by VARCHAR(80) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (invoice_id) REFERENCES crm_invoices(id) ON DELETE CASCADE,
    INDEX idx_credits_invoice (invoice_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}
// Devis séparés des factures : aucun enregistrement dans crm_payments ni dans le journal de caisse.
async function ensureQuoteSchema(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS crm_quotes (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    quote_number VARCHAR(80) NOT NULL UNIQUE,
    client_id BIGINT UNSIGNED NOT NULL,
    issued_at DATE NOT NULL,
    valid_until DATE NULL,
    employee_name VARCHAR(160) NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'saved',
    subtotal_ht DECIMAL(12,3) NOT NULL DEFAULT 0,
    tax_amount DECIMAL(12,3) NOT NULL DEFAULT 0,
    total_ttc DECIMAL(12,3) NOT NULL DEFAULT 0,
    discount_ttc DECIMAL(12,3) NOT NULL DEFAULT 0,
    internal_comment TEXT NULL,
    pdf_comment TEXT NULL,
    created_by VARCHAR(80) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (client_id) REFERENCES crm_clients(id) ON DELETE CASCADE,
    INDEX idx_quotes_date (issued_at),
    INDEX idx_quotes_client (client_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await pool.query(`CREATE TABLE IF NOT EXISTS crm_quote_items (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    quote_id BIGINT UNSIGNED NOT NULL,
    service_id BIGINT UNSIGNED NULL,
    label VARCHAR(255) NOT NULL,
    quantity DECIMAL(10,2) NOT NULL DEFAULT 1,
    unit_price_ttc DECIMAL(12,3) NOT NULL DEFAULT 0,
    discount_ttc DECIMAL(12,3) NOT NULL DEFAULT 0,
    tax_rate DECIMAL(5,2) NOT NULL DEFAULT 19,
    sessions_count INT NOT NULL DEFAULT 1,
    position INT NOT NULL DEFAULT 1,
    FOREIGN KEY (quote_id) REFERENCES crm_quotes(id) ON DELETE CASCADE,
    FOREIGN KEY (service_id) REFERENCES crm_services(id) ON DELETE SET NULL,
    INDEX idx_quote_items_quote (quote_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}
// Garde la colonne employee_id synchronisée avec employee_name après chaque écriture.
async function syncEmployee(pool, table, id) {
  if (!['crm_appointments', 'crm_invoices'].includes(table)) return;
  try { await pool.query(`UPDATE ${table} t LEFT JOIN relooking_auth_users u ON LOWER(TRIM(u.employee_name))=LOWER(TRIM(t.employee_name)) SET t.employee_id=u.id WHERE t.id=?`, [id]); } catch {}
}

async function seedFromOfficial(pool, officialFile) {
  if (!fs.existsSync(officialFile)) return;
  const data = JSON.parse(fs.readFileSync(officialFile, 'utf8'));
  const clients = Array.isArray(data.CL) ? data.CL : [];
  const clientRowsToInsert = [];
  for (let i = 0; i < clients.length; i += 1) {
    const row = clients[i];
    const { lastName, firstName } = splitName(row);
    if (!lastName && !firstName) continue;
    clientRowsToInsert.push([`CL:${i + 1}`, clean(row[0]) || 'Client', clean(row[1]), lastName || 'Inconnu', firstName || 'Inconnu', clean(row[4]), clean(row[5]), clean(row[6]), clean(row[8])]);
  }
  await bulkInsert(pool, 'crm_clients', ['source_ref','kind','civility','last_name','first_name','origin','address','phone','postal_code','active'], clientRowsToInsert.map((r) => [...r, 1]), 'last_name=VALUES(last_name),first_name=VALUES(first_name),origin=VALUES(origin),phone=VALUES(phone)');
  const services = new Map();
  for (const row of (Array.isArray(data.RDV) ? data.RDV : [])) {
    const name = clean(row[6]);
    if (name) services.set(name.toLowerCase(), { name, category: 'Import', duration: 60 });
  }
  for (const row of (Array.isArray(data.AP) ? data.AP : [])) {
    const name = clean(row[2]);
    if (name) services.set(name.toLowerCase(), { name, category: 'Import', duration: Number(row[7]) || 60 });
  }
  await bulkInsert(pool, 'crm_services', ['name','category','duration_minutes'], [...services.values()].map((service) => [service.name, service.category, service.duration]), 'duration_minutes=VALUES(duration_minutes)');
  const [clientRows] = await pool.query('SELECT id,last_name,first_name FROM crm_clients');
  const clientMap = new Map(clientRows.map((r) => [`${clean(r.last_name).toLowerCase()}|${clean(r.first_name).toLowerCase()}`, r.id]));
  const [serviceRows] = await pool.query('SELECT id,name FROM crm_services');
  const serviceMap = new Map(serviceRows.map((r) => [clean(r.name).toLowerCase(), r.id]));
  const appointmentRows = [];
  for (let i = 0; i < (Array.isArray(data.RDV) ? data.RDV.length : 0); i += 1) {
    const row = data.RDV[i];
    const names = `${clean(row[4]).toLowerCase()}|${clean(row[5]).toLowerCase()}`;
    const clientId = clientMap.get(names) || null;
    const serviceId = serviceMap.get(clean(row[6]).toLowerCase()) || null;
    const start = dateTime(row[0], clean(row[2]).split('-')[0]);
    const end = dateTime(row[0], clean(row[2]).split('-')[1] || clean(row[2]).split('-')[0]);
    appointmentRows.push([`RDV:${i + 1}`, clientId, serviceId, clean(row[7]), start, end, clean(row[13]) || 'planned', clean(row[10])]);
  }
  await bulkInsert(pool, 'crm_appointments', ['source_ref','client_id','service_id','employee_name','starts_at','ends_at','status','notes'], appointmentRows, 'client_id=VALUES(client_id),service_id=VALUES(service_id),employee_name=VALUES(employee_name)');
  await seedInvoices(pool, data);
}

// Factures importées : prestations réelles (INVL), paiements réels (journal de caisse CRM + part banque déduite),
// total TTC, mode de paiement et commentaire interne. Rejouable : les anciennes lignes importées sont remplacées.
async function ensureInvoiceColumns(pool) {
  const [existing] = await pool.query('SHOW COLUMNS FROM crm_invoices');
  const names = new Set(existing.map(column => column.Field));
  for (const [name, definition] of [['internal_comment', 'VARCHAR(255) NULL'], ['payment_mode', 'VARCHAR(40) NULL'], ['pdf_comment', 'TEXT NULL']]) {
    if (!names.has(name)) await pool.query(`ALTER TABLE crm_invoices ADD COLUMN ${name} ${definition}`);
  }
}

async function seedInvoices(pool, data) {
  await ensureInvoiceColumns(pool);
  const facts = invoiceRules.buildInvoiceFacts(data);
  const [clientRows] = await pool.query('SELECT id,last_name,first_name FROM crm_clients');
  const clientMap = new Map(clientRows.map((r) => [`${clean(r.last_name).toLowerCase()}|${clean(r.first_name).toLowerCase()}`, r.id]));
  const status = (f) => (f.cancelled ? 'cancelled' : f.totalTtc > 0 ? (f.remaining <= 0.0005 && f.paidTtc > 0 ? 'paid' : f.paidTtc > 0 ? 'partially_paid' : 'issued') : (f.settled ? 'paid' : 'issued'));
  const invoiceRowsToInsert = facts.map((f) => [`LF:${f.lfIndex}`, f.number, clientMap.get(`${f.lastName.toLowerCase()}|${f.firstName.toLowerCase()}`) || null, f.date || new Date().toISOString().slice(0, 10), f.employee, status(f), f.totalTtc, f.paidTtc, f.comment.slice(0, 255) || null, f.mode.slice(0, 40) || null]);
  await bulkInsert(pool, 'crm_invoices', ['source_ref','invoice_number','client_id','issued_at','employee_name','status','total_ttc','paid_ttc','internal_comment','payment_mode'], invoiceRowsToInsert, 'client_id=VALUES(client_id),employee_name=VALUES(employee_name),status=VALUES(status),total_ttc=VALUES(total_ttc),paid_ttc=VALUES(paid_ttc),internal_comment=VALUES(internal_comment),payment_mode=VALUES(payment_mode)');
  const [invoiceRows] = await pool.query('SELECT id,invoice_number FROM crm_invoices');
  const invoiceMap = new Map(invoiceRows.map((r) => [clean(r.invoice_number), r.id]));
  const [svcRows] = await pool.query('SELECT id,name FROM crm_services');
  const serviceIdByLabel = new Map(svcRows.map((r) => [clean(r.name).toLowerCase(), r.id]));
  // Prestations : une ligne par prestation de la facture, au prix TTC réellement facturé (remise déduite).
  await pool.query("DELETE FROM crm_invoice_items WHERE invoice_id IN (SELECT id FROM crm_invoices WHERE source_ref LIKE 'LF:%')");
  const itemRows = [];
  for (const f of facts) {
    const invoiceId = invoiceMap.get(f.number);
    if (!invoiceId) continue;
    for (const l of f.lines) itemRows.push([invoiceId, serviceIdByLabel.get(l.label.toLowerCase()) || null, l.label || 'Prestation', l.quantity || 1, l.ttc, 0, 19]);
  }
  await bulkInsert(pool, 'crm_invoice_items', ['invoice_id','service_id','label','quantity','unit_price_ttc','discount_ttc','tax_rate'], itemRows, 'label=VALUES(label)');
  // Paiements : uniquement de l'argent réellement encaissé. L'ancien import créait un paiement égal au total TTC des non soldées.
  await pool.query("DELETE FROM crm_payments WHERE source_ref LIKE 'NS:%' OR source_ref LIKE 'KM:%' OR source_ref LIKE 'BK:%'");
  const METHOD = { espece: 'Espèce', cheque: 'Chèque', carte: 'Carte bancaire', virement: 'Virement' };
  const paymentRows = [];
  for (const f of facts) {
    const invoiceId = invoiceMap.get(f.number);
    if (!invoiceId) continue;
    f.events.filter((e) => e.amount > 0).forEach((e, k) => paymentRows.push([`KM:${f.number}:${k + 1}`, invoiceId, `${e.date} ${e.time}`, e.amount, METHOD[e.method], 'Caisse CRM', clean(e.label).slice(0, 255), e.by || null]));
    if (f.bankPaid > 0) paymentRows.push([`BK:${f.number}`, invoiceId, `${f.date} 12:00:00`, f.bankPaid, METHOD[f.bankMethod], f.mode, `Part banque déduite : total payé − encaissements de la caisse (${f.mode})`, f.employee || null]);
  }
  await bulkInsert(pool, 'crm_payments', ['source_ref','invoice_id','paid_at','amount_ttc','method','reference','note','created_by'], paymentRows, 'invoice_id=VALUES(invoice_id),amount_ttc=VALUES(amount_ttc),method=VALUES(method)');
  await pool.query(`UPDATE crm_invoices i SET paid_ttc=(SELECT COALESCE(SUM(p.amount_ttc),0) FROM crm_payments p WHERE p.invoice_id=i.id)`);
}

async function migrateLegacyState(pool) {
  const keys = ['relooking_depenses_v1','relooking_pm_v1','relooking_newclients_v1','relooking_rdv_v1','relooking_business_links_v1'];
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(`SELECT state_key,state_json FROM relooking_state WHERE state_key IN (${keys.map(() => '?').join(',')}) FOR UPDATE`, keys);
    const legacy = {};
    for (const row of rows) {
      try {
        let value = JSON.parse(row.state_json);
        if (typeof value === 'string') value = JSON.parse(value);
        legacy[row.state_key] = value;
      } catch { legacy[row.state_key] = null; }
    }
    const expenses = Array.isArray(legacy.relooking_depenses_v1) ? legacy.relooking_depenses_v1 : [];
    for (let i = 0; i < expenses.length; i += 1) {
      const item = expenses[i]; const date = parseDate(item?.d); const amount = parseMoney(item?.amt);
      if (!date || !clean(item?.cat) || amount <= 0) continue;
      await conn.query(`INSERT IGNORE INTO crm_expenses(source_ref,expense_date,category,label,amount_ttc,payment_method,beneficiary,note,created_by,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?)`, [`legacy-expense:${clean(item.id) || i}`,date,clean(item.cat),clean(item.lib)||null,amount,clean(item.mode)||'Espèce',clean(item.ben)||null,clean(item.note)||null,'legacy-import','legacy-import']);
    }
    const followups = legacy.relooking_pm_v1 && typeof legacy.relooking_pm_v1 === 'object' && !Array.isArray(legacy.relooking_pm_v1) ? legacy.relooking_pm_v1 : {};
    for (const [rowKey, payload] of Object.entries(followups)) {
      if (!payload || typeof payload !== 'object') continue;
      await conn.query(`INSERT IGNORE INTO crm_client_followups(row_key,payload_json,created_by,updated_by) VALUES(?,?,?,?)`, [rowKey.slice(0,80),JSON.stringify(payload),'legacy-import','legacy-import']);
    }
    const newClients = Array.isArray(legacy.relooking_newclients_v1) ? legacy.relooking_newclients_v1 : [];
    for (let i = 0; i < newClients.length; i += 1) {
      const item = newClients[i]; if (!clean(item?.nom) || !clean(item?.prenom)) continue;
      await conn.query(`INSERT IGNORE INTO crm_clients(source_ref,kind,civility,last_name,first_name,email,phone,origin,address,postal_code,city,country,notes,birth_date,active) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`, [`NC:${clean(item.ts) || 'legacy'}:${i}`,'Client',clean(item.civ),clean(item.nom).toUpperCase(),clean(item.prenom),clean(item.mail)||null,clean(item.tel)||null,clean(item.prov)||null,clean(item.adr)||null,clean(item.cp)||null,clean(item.ville)||null,clean(item.pays)||null,clean(item.com)||null,parseDate(item.ann)]);
    }
    const appointments = Array.isArray(legacy.relooking_rdv_v1) ? legacy.relooking_rdv_v1 : [];
    if (appointments.length) {
      const [clientRows] = await conn.query('SELECT id,last_name,first_name FROM crm_clients WHERE active=1');
      const [serviceRows] = await conn.query('SELECT id,name FROM crm_services WHERE active=1');
      const clientMap = new Map(clientRows.map(row => [`${clean(row.last_name)} ${clean(row.first_name)}`.toLocaleLowerCase(),row.id]));
      const serviceMap = new Map(serviceRows.map(row => [clean(row.name).toLocaleLowerCase(),row.id]));
      const time = minutes => `${String(Math.floor(Number(minutes || 0)/60)).padStart(2,'0')}:${String(Number(minutes || 0)%60).padStart(2,'0')}:00`;
      for (let i = 0; i < appointments.length; i += 1) {
        const item = appointments[i]; const date = parseDate(item?.date); if (!date) continue;
        const start = Number(item.start) || 540; const duration = Math.max(1,Number(item.dur) || 60);
        const clientId = clientMap.get(clean(item.client).toLocaleLowerCase()) || null;
        const serviceId = serviceMap.get(clean(item.presta).toLocaleLowerCase()) || null;
        const metadata = { type:clean(item.type)||'Rendez-vous',pt:clean(item.pt),presta:clean(item.presta),fac:clean(item.fac)||'Non',facn:clean(item.facn),ent:Boolean(item.ent),mail:clean(item.mail)||'Non' };
        const notes = `[CRM_META]${JSON.stringify(metadata)}${clean(item.info)?`\n${clean(item.info)}`:''}`;
        await conn.query(`INSERT IGNORE INTO crm_appointments(source_ref,client_id,service_id,employee_name,starts_at,ends_at,status,room,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)`, [`LOCAL:${clean(item.id) || i}`,clientId,serviceId,clean(item.emp)||null,`${date} ${time(start)}`,`${date} ${time(start+duration)}`,clean(item.status)||'planned',clean(item.cab)||null,notes,'legacy-import']);
      }
    }
    await conn.query(`DELETE FROM relooking_state WHERE state_key IN (${keys.map(() => '?').join(',')})`, keys);
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

function requirePool(getPool, res) {
  const pool = getPool();
  if (!pool) { res.status(503).json({ error: 'managed_database_required' }); return null; }
  return pool;
}

function registerBusinessRoutes(app, { getPool, requireAuth, requireAdmin, officialFile }) {
  const auth = requireAuth;
  const admin = requireAdmin;
  const permission = name => (req, res, next) => auth(req, res, () => {
    if (req.user?.role === 'admin' || req.user?.permissions?.[name]) return next();
    return res.status(403).json({ error: 'permission_denied', permission: name });
  });
  const billing = permission('billing');
  const planning = permission('planning');
  const charts = permission('charts');
  // Autorisations détaillées : chaque employé n'accède qu'à ce qui lui est explicitement accordé.
  const anyOf = (...names) => (req, res, next) => auth(req, res, () => {
    if (req.user?.role === 'admin' || names.some(n => req.user?.permissions?.[n])) return next();
    return res.status(403).json({ error: 'permission_denied', permission: names.join('|') });
  });
  const clientsRead = anyOf('clients_view', 'billing', 'planning');
  const clientsEdit = permission('clients_edit');
  const planningCancel = permission('planning_cancel');
  const invoicesEdit = permission('invoices_edit');
  const invoiceUpsert = (req, res, next) => req.body?.isNew === true ? next() : invoicesEdit(req, res, next);
  const invoicesRead = anyOf('billing', 'invoices_list');
  const cashAccess = permission('cash');
  const sameEmployee = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const ownOnly = req => req.user?.role !== 'admin' && !req.user?.permissions?.planning_all;
  // Sans « agendas de tous les employés » : seulement ses propres rendez-vous (création, modification, annulation).
  const apptScope = async (req, res, next) => {
    if (!ownOnly(req)) return next();
    const me = req.user?.employeeName;
    if ((req.method === 'POST' || req.method === 'PUT') && !sameEmployee((req.body || {}).employeeName, me)) return res.status(403).json({ error: 'permission_denied', permission: 'planning_all' });
    if ((req.method === 'PUT' || req.method === 'DELETE') && req.params.id) {
      const pool = getPool();
      if (!pool) return next();
      try {
        const [rows] = await pool.query('SELECT employee_name FROM crm_appointments WHERE id=?', [req.params.id]);
        if (rows[0] && !sameEmployee(rows[0].employee_name, me)) return res.status(403).json({ error: 'permission_denied', permission: 'planning_all' });
      } catch { return res.status(503).json({ error: 'appointments_unavailable' }); }
    }
    next();
  };

  app.get('/api/business/clients', clientsRead, async (req, res) => {
    const pool = requirePool(getPool, res); if (!pool) return;
    try {
      const q = `%${clean(req.query.q)}%`; const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50)); const offset = Math.max(0, Number(req.query.offset) || 0);
      const [rows] = await pool.query(`SELECT id,source_ref,kind,civility,last_name,first_name,email,phone,origin,address,postal_code,city,country,notes,birth_date,reliability,vaccination,active,created_at,updated_at FROM crm_clients WHERE active=1 AND (?='' OR last_name LIKE ? OR first_name LIKE ? OR phone LIKE ? OR email LIKE ?) ORDER BY last_name,first_name LIMIT ? OFFSET ?`, [clean(req.query.q), q, q, q, q, limit, offset]);
      res.json({ items: rows, limit, offset });
    } catch { res.status(503).json({ error: 'clients_unavailable' }); }
  });

  app.post('/api/business/clients', clientsEdit, async (req, res) => {
    const pool = requirePool(getPool, res); if (!pool) return;
    const b = req.body || {}; if (!clean(b.lastName) || !clean(b.firstName)) return res.status(400).json({ error: 'name_required' });
    try { const [r] = await pool.query(`INSERT INTO crm_clients(kind,civility,last_name,first_name,email,phone,origin,address,postal_code,city,country,notes,birth_date,reliability,vaccination) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [clean(b.kind) || 'Client', clean(b.civility), clean(b.lastName), clean(b.firstName), clean(b.email) || null, clean(b.phone) || null, clean(b.origin) || null, clean(b.address) || null, clean(b.postalCode) || null, clean(b.city) || null, clean(b.country) || null, clean(b.notes) || null, parseDate(b.birthDate), clean(b.reliability) || null, clean(b.vaccination) || null]); const [rows] = await pool.query('SELECT * FROM crm_clients WHERE id=?', [r.insertId]); res.status(201).json(rows[0]); } catch (e) { res.status(e.code === 'ER_DUP_ENTRY' ? 409 : 503).json({ error: 'client_create_failed' }); }
  });

  app.get('/api/business/clients/:id/history', clientsRead, async (req, res) => {
    const pool = requirePool(getPool, res); if (!pool) return;
    const clientId = Number(req.params.id); if (!Number.isInteger(clientId) || clientId <= 0) return res.status(400).json({ error: 'invalid_client_id' });
    try {
      const [clients] = await pool.query('SELECT * FROM crm_clients WHERE id=? AND active=1', [clientId]);
      if (!clients[0]) return res.status(404).json({ error: 'client_not_found' });
      const [appointments] = await pool.query(`SELECT a.id,a.starts_at,a.ends_at,a.status,a.room,a.notes,a.employee_name,a.created_by,a.service_id,s.name service_name,s.duration_minutes,s.sessions FROM crm_appointments a LEFT JOIN crm_services s ON s.id=a.service_id WHERE a.client_id=? ORDER BY a.starts_at DESC`, [clientId]);
      const [invoiceRows] = await pool.query('SELECT i.*,COALESCE((SELECT SUM(cr.amount_ttc) FROM crm_credits cr WHERE cr.invoice_id=i.id),0) credit_total FROM crm_invoices i WHERE i.client_id=? ORDER BY i.issued_at DESC,i.id DESC', [clientId]);
      const invoiceIds = invoiceRows.map(row => row.id);
      let items = []; let payments = []; let credits = [];
      if (invoiceIds.length) {
        const marks = invoiceIds.map(() => '?').join(',');
        [items] = await pool.query(`SELECT * FROM crm_invoice_items WHERE invoice_id IN (${marks}) ORDER BY id`, invoiceIds);
        [payments] = await pool.query(`SELECT * FROM crm_payments WHERE invoice_id IN (${marks}) ORDER BY paid_at DESC,id DESC`, invoiceIds);
        [credits] = await pool.query(`SELECT * FROM crm_credits WHERE invoice_id IN (${marks}) ORDER BY created_at,id`, invoiceIds);
      }
      const [cashMovements] = await pool.query(`SELECT id,operation_date,kind,amount,voided_at voidedAt FROM crm_cash_movements WHERE client_id=? AND kind IN ('client_payment','client_advance','refund') ORDER BY operation_date,id`, [clientId]);
      const unvaluedAppointments = appointments.filter(item => item.status === 'Présent');
      const balance = clientBalance.computeBalance({ movements: cashMovements, invoices: invoiceRows, unvaluedAppointments });
      const [unassigned] = await pool.query(`SELECT counterparty,kind,ROUND(SUM(amount),3) amount,COUNT(*) movements FROM crm_cash_movements WHERE client_id IS NULL AND voided_at IS NULL AND kind IN ('client_payment','client_advance') AND amount>0 AND counterparty IS NOT NULL AND TRIM(counterparty)<>'' GROUP BY counterparty,kind ORDER BY MAX(operation_date) DESC LIMIT 1000`);
      const [activeClients] = await pool.query('SELECT id,last_name,first_name,phone FROM crm_clients WHERE active=1 AND id<>?', [clientId]);
      const clientSuggestions = clientBalance.suggestClients(`${clients[0].last_name} ${clients[0].first_name}`, activeClients).slice(0, 8);
      const matchSuggestions = unassigned.map(row => {
        const candidates = clientBalance.suggestClients(row.counterparty, [clients[0]]);
        const candidate = candidates.find(item => Number(item.id) === clientId);
        return candidate ? { label: row.counterparty, kind: row.kind, amount: Number(row.amount), movements: Number(row.movements), candidate } : null;
      }).filter(Boolean).sort((a, b) => b.candidate.score - a.candidate.score);
      const invoices = invoiceRows.map(invoice => ({ ...invoice, items: items.filter(item => item.invoice_id === invoice.id), payments: payments.filter(payment => payment.invoice_id === invoice.id).concat(credits.filter(credit => credit.invoice_id === invoice.id && credit.credit_type === 'Remboursement').map(credit => ({ id: `credit-${credit.id}`, invoice_id: credit.invoice_id, paid_at: credit.created_at, amount_ttc: -Number(credit.amount_ttc), method: credit.method, note: `Avoir — ${credit.comment}`, created_by: credit.created_by }))) }));
      res.json({ client: clients[0], appointments, invoices, balance, balancePolicy: 'receipts-minus-issued-invoices; attended-session-pricing-unavailable', clientSuggestions, matchSuggestions, generatedAt: new Date().toISOString() });
    } catch { res.status(503).json({ error: 'client_history_unavailable' }); }
  });

  app.get('/api/business/clients/:id', clientsRead, async (req, res) => { const pool = requirePool(getPool, res); if (!pool) return; try { const [rows] = await pool.query('SELECT * FROM crm_clients WHERE id=? AND active=1', [req.params.id]); if (!rows[0]) return res.status(404).json({ error: 'client_not_found' }); res.json(rows[0]); } catch { res.status(503).json({ error: 'client_unavailable' }); } });
  app.put('/api/business/clients/:id', clientsEdit, async (req, res) => { const pool = requirePool(getPool, res); if (!pool) return; const b = req.body || {}; try { const [r] = await pool.query(`UPDATE crm_clients SET civility=?,last_name=?,first_name=?,email=?,phone=?,origin=?,address=?,postal_code=?,city=?,country=?,notes=?,birth_date=?,reliability=?,vaccination=? WHERE id=? AND active=1`, [clean(b.civility), clean(b.lastName), clean(b.firstName), clean(b.email) || null, clean(b.phone) || null, clean(b.origin) || null, clean(b.address) || null, clean(b.postalCode) || null, clean(b.city) || null, clean(b.country) || null, clean(b.notes) || null, parseDate(b.birthDate), clean(b.reliability) || null, clean(b.vaccination) || null, req.params.id]); if (!r.affectedRows) return res.status(404).json({ error: 'client_not_found' }); const [rows] = await pool.query('SELECT * FROM crm_clients WHERE id=?', [req.params.id]); res.json(rows[0]); } catch { res.status(503).json({ error: 'client_update_failed' }); } });
  app.delete('/api/business/clients/:id', admin, async (req, res) => { const pool = requirePool(getPool, res); if (!pool) return; try { const [r] = await pool.query('UPDATE crm_clients SET active=0 WHERE id=? AND active=1', [req.params.id]); if (!r.affectedRows) return res.status(404).json({ error: 'client_not_found' }); res.json({ ok: true }); } catch { res.status(503).json({ error: 'client_delete_failed' }); } });

  app.get('/api/business/services', auth, async (req, res) => { const pool = requirePool(getPool, res); if (!pool) return; try { const [rows] = await pool.query('SELECT * FROM crm_services WHERE active=1 ORDER BY category,name'); res.json({ items: rows }); } catch { res.status(503).json({ error: 'services_unavailable' }); } });
  app.post('/api/business/services', admin, async (req, res) => { const pool = requirePool(getPool, res); if (!pool) return; const b=req.body||{}; if(!clean(b.name))return res.status(400).json({error:'service_name_required'}); try { const [r]=await pool.query('INSERT INTO crm_services(name,category,duration_minutes,sessions,price_ttc) VALUES(?,?,?,?,?)',[clean(b.name),clean(b.category)||'Autre',Number(b.durationMinutes)||60,Number(b.sessions)||1,parseMoney(b.priceTtc)]); const [rows]=await pool.query('SELECT * FROM crm_services WHERE id=?',[r.insertId]); res.status(201).json(rows[0]); } catch(e){res.status(e.code==='ER_DUP_ENTRY'?409:503).json({error:'service_create_failed'});} });
  app.put('/api/business/services/:id', admin, async (req,res)=>{const pool=requirePool(getPool,res);if(!pool)return;const b=req.body||{};try{const [r]=await pool.query('UPDATE crm_services SET name=?,category=?,duration_minutes=?,sessions=?,price_ttc=?,active=? WHERE id=?',[clean(b.name),clean(b.category)||'Autre',Number(b.durationMinutes)||60,Number(b.sessions)||1,parseMoney(b.priceTtc),b.active===false?0:1,req.params.id]);if(!r.affectedRows)return res.status(404).json({error:'service_not_found'});const [rows]=await pool.query('SELECT * FROM crm_services WHERE id=?',[req.params.id]);res.json(rows[0]);}catch{res.status(503).json({error:'service_update_failed'});}});

  app.get('/api/business/appointments', planning, async (req,res)=>{const pool=requirePool(getPool,res);if(!pool)return;try{const from=parseDate(req.query.from),to=parseDate(req.query.to);const own=ownOnly(req)?(req.user.employeeName||'__aucun__'):null;const [rows]=await pool.query(`SELECT a.*,c.last_name,c.first_name,s.name service_name,i.id invoice_id,i.invoice_number,i.total_ttc invoice_total_ttc,i.paid_ttc invoice_paid_ttc,i.status invoice_status FROM crm_appointments a LEFT JOIN crm_clients c ON c.id=a.client_id LEFT JOIN crm_services s ON s.id=a.service_id LEFT JOIN crm_invoices i ON i.invoice_number=CASE WHEN a.notes LIKE '[CRM_META]%' THEN NULLIF(JSON_UNQUOTE(JSON_EXTRACT(SUBSTRING_INDEX(SUBSTRING(a.notes,11),'\n',1),'$.facn')),'') ELSE NULL END WHERE (? IS NULL OR DATE(a.starts_at)>=?) AND (? IS NULL OR DATE(a.starts_at)<=?) AND (? IS NULL OR a.employee_name=?) ORDER BY a.starts_at`,[from,from,to,to,own,own]);res.json({items:rows});}catch{res.status(503).json({error:'appointments_unavailable'});}});
  app.post('/api/business/appointments', planning, apptScope, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;const b=req.body||{};
    if(!b.startsAt||!b.endsAt)return res.status(400).json({error:'appointment_fields_required'});
    const sourceRef=clean(b.sourceRef).slice(0,80)||null;
    try{
      const [r]=await pool.query(`INSERT INTO crm_appointments(source_ref,client_id,service_id,employee_name,starts_at,ends_at,status,room,notes,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)`,[sourceRef,b.clientId||null,b.serviceId||null,clean(b.employeeName)||null,clean(b.startsAt),clean(b.endsAt),clean(b.status)||'planned',clean(b.room)||null,clean(b.notes)||null,req.user.login]);
      await syncEmployee(pool,'crm_appointments',r.insertId);const [rows]=await pool.query('SELECT * FROM crm_appointments WHERE id=?',[r.insertId]);res.status(201).json(rows[0]);
    }catch(e){
      if(e.code==='ER_DUP_ENTRY'&&sourceRef){
        try{const [rows]=await pool.query('SELECT * FROM crm_appointments WHERE source_ref=?',[sourceRef]);if(rows[0])return res.status(200).json(rows[0]);}catch{}
      }
      res.status(e.code==='ER_DUP_ENTRY'?409:503).json({error:'appointment_create_failed'});
    }
  });
  app.put('/api/business/appointments/:id', planning, apptScope, async (req,res)=>{const pool=requirePool(getPool,res);if(!pool)return;const b=req.body||{};try{const [r]=await pool.query('UPDATE crm_appointments SET client_id=?,service_id=?,employee_name=?,starts_at=?,ends_at=?,status=?,room=?,notes=? WHERE id=?',[b.clientId||null,b.serviceId||null,clean(b.employeeName)||null,clean(b.startsAt),clean(b.endsAt),clean(b.status)||'planned',clean(b.room)||null,clean(b.notes)||null,req.params.id]);if(!r.affectedRows)return res.status(404).json({error:'appointment_not_found'});await syncEmployee(pool,'crm_appointments',req.params.id);const [rows]=await pool.query('SELECT * FROM crm_appointments WHERE id=?',[req.params.id]);res.json(rows[0]);}catch{res.status(503).json({error:'appointment_update_failed'});}});
  app.delete('/api/business/appointments/:id', planningCancel, apptScope, async (req,res)=>{const pool=requirePool(getPool,res);if(!pool)return;try{const [r]=await pool.query("UPDATE crm_appointments SET status='cancelled' WHERE id=?",[req.params.id]);if(!r.affectedRows)return res.status(404).json({error:'appointment_not_found'});res.json({ok:true});}catch{res.status(503).json({error:'appointment_cancel_failed'});}});
  // Nettoyage admin strictement ciblé : uniquement un RDV local annulé, avec confirmation de sa référence exacte.
  app.delete('/api/business/appointments/:id/permanent', admin, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;
    const sourceRef=clean(req.query.sourceRef).slice(0,80);
    if(!sourceRef.startsWith('LOCAL:'))return res.status(400).json({error:'local_source_ref_required'});
    try{
      const [rows]=await pool.query('SELECT id,source_ref,status FROM crm_appointments WHERE id=?',[req.params.id]);
      const row=rows[0];if(!row)return res.status(404).json({error:'appointment_not_found'});
      if(row.source_ref!==sourceRef||row.status!=='cancelled')return res.status(409).json({error:'appointment_cleanup_mismatch'});
      await pool.query('DELETE FROM crm_appointments WHERE id=? AND source_ref=? AND status=\'cancelled\'',[row.id,sourceRef]);
      res.json({ok:true,id:row.id});
    }catch{res.status(503).json({error:'appointment_cleanup_failed'});}
  });

  // Devis : lecture et création transactionnelle, sans paiement ni mouvement de trésorerie.
  const readQuotes = async (pool, { from = null, to = null, search = '', id = null } = {}) => {
    const where = [], params = [];
    if (from) { where.push('q.issued_at>=?'); params.push(from); }
    if (to) { where.push('q.issued_at<=?'); params.push(to); }
    if (id) { where.push('q.id=?'); params.push(id); }
    if (search) { where.push('(q.quote_number LIKE ? OR c.last_name LIKE ? OR c.first_name LIKE ?)'); const like = `%${search}%`; params.push(like, like, like); }
    const [rows] = await pool.query(`SELECT q.*,c.last_name,c.first_name,c.phone,c.civility FROM crm_quotes q JOIN crm_clients c ON c.id=q.client_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY q.issued_at DESC,q.id DESC LIMIT 500`, params);
    if (!rows.length) return [];
    const marks = rows.map(() => '?').join(',');
    const [items] = await pool.query(`SELECT * FROM crm_quote_items WHERE quote_id IN (${marks}) ORDER BY quote_id,position,id`, rows.map(row => row.id));
    return rows.map(quote => ({ ...quote, items: items.filter(item => item.quote_id === quote.id) }));
  };
  app.get('/api/business/quotes', invoicesRead, async (req, res) => {
    const pool = requirePool(getPool, res); if (!pool) return;
    try { res.json({ items: await readQuotes(pool, { from: parseDate(req.query.from), to: parseDate(req.query.to), search: clean(req.query.search).slice(0, 120) }) }); }
    catch (error) { console.error('quote list', error.message); res.status(503).json({ error: 'quotes_unavailable' }); }
  });
  app.get('/api/business/quotes/:id', invoicesRead, async (req, res) => {
    const pool = requirePool(getPool, res); if (!pool) return;
    try { const rows = await readQuotes(pool, { id: Number(req.params.id) || 0 }); if (!rows[0]) return res.status(404).json({ error: 'quote_not_found' }); res.json(rows[0]); }
    catch (error) { console.error('quote detail', error.message); res.status(503).json({ error: 'quote_unavailable' }); }
  });
  app.post('/api/business/quotes', billing, async (req, res) => {
    const pool = requirePool(getPool, res); if (!pool) return;
    const b = req.body || {}, sourceItems = Array.isArray(b.items) ? b.items : [], clientId = Number(b.clientId), employee = clean(b.employeeName).slice(0, 160);
    if (!Number.isSafeInteger(clientId) || clientId <= 0 || !employee || !sourceItems.length) return res.status(400).json({ error: 'quote_fields_required' });
    const items = sourceItems.map((item, index) => {
      const quantity = parseMoney(item.quantity), unit = parseMoney(item.unitPriceTtc), gross = Math.max(0, quantity * unit), discount = Math.min(gross, Math.max(0, parseMoney(item.discountTtc)));
      return { serviceId: Number(item.serviceId) > 0 ? Number(item.serviceId) : null, label: clean(item.label).slice(0, 255), quantity, unit, discount, taxRate: 19, sessions: Math.max(1, Number.parseInt(item.sessions, 10) || 1), position: index + 1, gross };
    });
    if (items.some(item => !item.label || item.quantity <= 0 || item.unit < 0)) return res.status(400).json({ error: 'quote_items_invalid' });
    const issuedAt = parseDate(b.issuedAt), validUntil = b.validUntil ? parseDate(b.validUntil) : null;
    if (!issuedAt || (b.validUntil && !validUntil)) return res.status(400).json({ error: 'quote_date_invalid' });
    const validDate = validUntil || (() => { const d = new Date(issuedAt + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 30); return d.toISOString().slice(0, 10); })();
    const grossTotal = items.reduce((sum, item) => sum + item.gross, 0), lineDiscount = items.reduce((sum, item) => sum + item.discount, 0);
    const globalDiscount = Math.min(Math.max(0, grossTotal - lineDiscount), Math.max(0, parseMoney(b.globalDiscountTtc))), discount = lineDiscount + globalDiscount;
    const total = Math.round((grossTotal - discount) * 1000) / 1000, ht = Math.round((total / 1.19) * 1000) / 1000, tax = Math.round((total - ht) * 1000) / 1000;
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [clients] = await conn.query('SELECT id FROM crm_clients WHERE id=? AND active=1', [clientId]);
      if (!clients[0]) { await conn.rollback(); return res.status(404).json({ error: 'client_not_found' }); }
      const [[next]] = await conn.query("SELECT COALESCE(MAX(CAST(quote_number AS UNSIGNED)),100000)+1 next_number FROM crm_quotes WHERE quote_number REGEXP '^[0-9]+$'");
      const number = String(next.next_number);
      const [created] = await conn.query(`INSERT INTO crm_quotes(quote_number,client_id,issued_at,valid_until,employee_name,status,subtotal_ht,tax_amount,total_ttc,discount_ttc,internal_comment,pdf_comment,created_by) VALUES(?,?,?,?,?,'saved',?,?,?,?,?,?,?)`, [number, clientId, issuedAt, validDate, employee, ht, tax, total, discount, clean(b.note).slice(0, 4000) || null, clean(b.pdfComment).slice(0, 4000) || null, req.user.login]);
      for (const item of items) await conn.query(`INSERT INTO crm_quote_items(quote_id,service_id,label,quantity,unit_price_ttc,discount_ttc,tax_rate,sessions_count,position) VALUES(?,?,?,?,?,?,?,?,?)`, [created.insertId, item.serviceId, item.label, item.quantity, item.unit, item.discount, item.taxRate, item.sessions, item.position]);
      await conn.commit();
      const rows = await readQuotes(pool, { id: created.insertId });
      res.status(201).json({ ok: true, item: rows[0] });
    } catch (error) {
      try { await conn.rollback(); } catch {}
      console.error('quote create', error.message);
      res.status(error.code === 'ER_DUP_ENTRY' ? 409 : 503).json({ error: error.code === 'ER_DUP_ENTRY' ? 'quote_number_taken' : 'quote_create_failed' });
    } finally { conn.release(); }
  });

  app.get('/api/business/invoices', invoicesRead, async (req,res)=>{const pool=requirePool(getPool,res);if(!pool)return;try{
    if(req.query.full==='1'){
      const [all]=await pool.query(`SELECT i.*,c.last_name,c.first_name,c.phone,c.civility,COALESCE((SELECT SUM(cr.amount_ttc) FROM crm_credits cr WHERE cr.invoice_id=i.id),0) credit_total FROM crm_invoices i LEFT JOIN crm_clients c ON c.id=i.client_id ORDER BY i.issued_at DESC,i.id DESC`);
      const [lines]=await pool.query('SELECT invoice_id,label,quantity,unit_price_ttc,discount_ttc,tax_rate FROM crm_invoice_items ORDER BY id');
      const [payments]=await pool.query('SELECT id,invoice_id,paid_at,amount_ttc,method,reference,note,created_by FROM crm_payments ORDER BY paid_at,id');
      const [credits]=await pool.query('SELECT id,invoice_id,amount_ttc,credit_type,method,comment,created_by,created_at FROM crm_credits ORDER BY created_at,id');
      const by=new Map();for(const l of lines){if(!by.has(l.invoice_id))by.set(l.invoice_id,[]);by.get(l.invoice_id).push(l);}
      const paymentsBy=new Map();for(const p of payments){if(!paymentsBy.has(p.invoice_id))paymentsBy.set(p.invoice_id,[]);paymentsBy.get(p.invoice_id).push(p);}
      for(const c of credits){
        const history=[c.created_at,c.created_by||'',c.credit_type,'',`${c.credit_type==='Remboursement'?'-':'+' }${Number(c.amount_ttc).toFixed(3)} DT`,c.comment];
        if(!paymentsBy.has(c.invoice_id))paymentsBy.set(c.invoice_id,[]);
        paymentsBy.get(c.invoice_id).history=(paymentsBy.get(c.invoice_id).history||[]).concat([history]);
        if(c.credit_type==='Remboursement')paymentsBy.get(c.invoice_id).push({id:`credit-${c.id}`,invoice_id:c.invoice_id,paid_at:c.created_at,amount_ttc:-Number(c.amount_ttc),method:c.method,reference:`CREDIT:${c.id}`,note:`Avoir — ${c.comment}`,created_by:c.created_by});
      }
      return res.json({items:all.map(i=>({...i,lines:by.get(i.id)||[],payments:paymentsBy.get(i.id)||[],payment_history:(paymentsBy.get(i.id)||[]).history||[]}))});
    }const from=parseDate(req.query.from),to=parseDate(req.query.to);const [rows]=await pool.query(`SELECT i.*,c.last_name,c.first_name FROM crm_invoices i LEFT JOIN crm_clients c ON c.id=i.client_id WHERE (? IS NULL OR i.issued_at>=?) AND (? IS NULL OR i.issued_at<=?) ORDER BY i.issued_at DESC,i.id DESC LIMIT 500`,[from,from,to,to]);res.json({items:rows});}catch{res.status(503).json({error:'invoices_unavailable'});}});
  app.post('/api/business/invoices', billing, async (req,res)=>{const pool=requirePool(getPool,res);if(!pool)return;const b=req.body||{},items=Array.isArray(b.items)?b.items:[];if(!b.clientId||!items.length)return res.status(400).json({error:'invoice_fields_required'});const conn=await pool.getConnection();try{await conn.beginTransaction();const [n]=await conn.query("SELECT COALESCE(MAX(CAST(invoice_number AS UNSIGNED)),0)+1 next_number FROM crm_invoices WHERE invoice_number REGEXP '^[0-9]+$'");const number=clean(b.invoiceNumber)||String(n[0].next_number);let total=0;for(const item of items)total+=Math.max(0,parseMoney(item.unitPriceTtc)*Math.max(0,Number(item.quantity)||1)-parseMoney(item.discountTtc));const ht=Math.round((total/1.19)*1000)/1000;const [r]=await conn.query(`INSERT INTO crm_invoices(invoice_number,client_id,issued_at,employee_name,status,subtotal_ht,tax_amount,total_ttc,paid_ttc,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)`,[number,b.clientId,parseDate(b.issuedAt)||new Date().toISOString().slice(0,10),clean(b.employeeName)||null,'issued',ht,total-ht,total,0,req.user.login]);for(const item of items)await conn.query(`INSERT INTO crm_invoice_items(invoice_id,service_id,label,quantity,unit_price_ttc,discount_ttc,tax_rate) VALUES(?,?,?,?,?,?,?)`,[r.insertId,item.serviceId||null,clean(item.label)||'Prestation',Number(item.quantity)||1,parseMoney(item.unitPriceTtc),parseMoney(item.discountTtc),Number(item.taxRate)||19]);await conn.commit();await syncEmployee(pool,'crm_invoices',r.insertId);const [rows]=await pool.query('SELECT * FROM crm_invoices WHERE id=?',[r.insertId]);res.status(201).json(rows[0]);}catch(e){await conn.rollback();res.status(e.code==='ER_DUP_ENTRY'?409:503).json({error:'invoice_create_failed'});}finally{conn.release();}});
  app.post('/api/business/invoices/:id/payments', billing, async (req,res)=>{const pool=requirePool(getPool,res);if(!pool)return;const amount=parseMoney(req.body?.amountTtc);if(amount<=0)return res.status(400).json({error:'payment_amount_required'});const conn=await pool.getConnection();try{await conn.beginTransaction();const payMethod=clean(req.body?.method)||'Espèce';if(payMethod.toLowerCase()==='avance'){await conn.rollback();return res.status(400).json({error:'use_advance_apply'});}if(!cashRules.normalizeMethod(payMethod)){await conn.rollback();return res.status(400).json({error:'unknown_payment_method'});}const [inv]=await conn.query('SELECT total_ttc,paid_ttc,client_id,invoice_number FROM crm_invoices WHERE id=? FOR UPDATE',[req.params.id]);if(!inv[0]){await conn.rollback();return res.status(404).json({error:'invoice_not_found'});}if(Number(inv[0].paid_ttc)+amount>Number(inv[0].total_ttc)+0.01){await conn.rollback();return res.status(400).json({error:'payment_exceeds_balance'});}const [pr]=await conn.query('INSERT INTO crm_payments(invoice_id,paid_at,amount_ttc,method,reference,note,created_by) VALUES(?,?,?,?,?,?,?)',[req.params.id,clean(req.body.paidAt)||new Date(),amount,payMethod,clean(req.body.reference)||null,clean(req.body.note)||null,req.user.login]);await cash.recordPaymentMovement(conn,{paymentId:pr.insertId,invoiceId:Number(req.params.id),invoiceNumber:inv[0].invoice_number,clientId:inv[0].client_id,method:payMethod,amount,paidAt:clean(req.body.paidAt)||new Date(),description:clean(req.body.note)||null,user:req.user.login});await cash.recomputeInvoice(conn,Number(req.params.id));await conn.commit();res.status(201).json({ok:true,amountTtc:amount});}catch(e){try{await conn.rollback();}catch{}res.status(e.status||503).json({error:e.status?e.code:'payment_create_failed'});}finally{conn.release();}});

  app.post('/api/business/invoices/:id/credits', billing, invoicesEdit, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;
    const amount=parseMoney(req.body?.amountTtc),creditType=clean(req.body?.creditType),comment=clean(req.body?.comment).slice(0,255);
    if(amount<=0)return res.status(400).json({error:'credit_amount_required'});
    if(!['Régularisation','Régularisation Facture + encaissement','Remboursement'].includes(creditType))return res.status(400).json({error:'credit_type_invalid'});
    if(!comment)return res.status(400).json({error:'credit_comment_required'});
    const refund=creditType==='Remboursement',method=refund?cashRules.normalizeMethod(req.body?.method):null;
    if(refund&&!method)return res.status(400).json({error:'unknown_payment_method'});
    const conn=await pool.getConnection();
    try{
      await conn.beginTransaction();
      const [rows]=await conn.query('SELECT id,invoice_number,client_id,total_ttc,paid_ttc FROM crm_invoices WHERE id=? FOR UPDATE',[req.params.id]);
      const invoice=rows[0];if(!invoice){await conn.rollback();return res.status(404).json({error:'invoice_not_found'});}
      const [[totals]]=await conn.query('SELECT COALESCE(SUM(amount_ttc),0) credit FROM crm_credits WHERE invoice_id=?',[invoice.id]);
      if(Number(totals.credit)+amount>Number(invoice.total_ttc)+0.0005){await conn.rollback();return res.status(400).json({error:'credit_exceeds_total'});}
      if(refund&&amount>Number(invoice.paid_ttc)+0.0005){await conn.rollback();return res.status(400).json({error:'refund_exceeds_paid'});}
      const [created]=await conn.query('INSERT INTO crm_credits(invoice_id,amount_ttc,credit_type,method,comment,created_by) VALUES(?,?,?,?,?,?)',[invoice.id,amount,creditType,refund?clean(req.body.method).slice(0,40):null,comment,req.user.login]);
      let movementId=null;
      if(refund){const accounts=await cash.accountMap(conn),account=accounts.get(method==='espece'?'caisse':'banque');movementId=await cash.insertMovement(conn,{sourceRef:`CREDIT:${created.insertId}`,date:new Date().toISOString().slice(0,10),accountId:account.id,amount:-amount,method,kind:'refund',clientId:invoice.client_id,invoiceId:invoice.id,description:`Avoir facture ${invoice.invoice_number} — ${comment}`,createdBy:req.user.login});}
      await cash.recomputeInvoice(conn,invoice.id);
      const [[after]]=await conn.query('SELECT id,invoice_number,total_ttc,paid_ttc,status,(SELECT COALESCE(SUM(amount_ttc),0) FROM crm_credits WHERE invoice_id=?) credit_total FROM crm_invoices WHERE id=?',[invoice.id,invoice.id]);
      await conn.commit();res.status(201).json({ok:true,id:created.insertId,movementId,invoice:after});
    }catch(e){try{await conn.rollback();}catch{}res.status(e.status||503).json({error:e.status?e.code:'credit_create_failed'});}finally{conn.release();}
  });

  // Pont Factures (écran navigateur) -> base : la facture saisie à l'écran est enregistrée dans crm_invoices et chaque encaissement
  // supplémentaire crée le paiement ET son mouvement de trésorerie, dans la même transaction. Un montant versé qui diminue n'est pas
  // appliqué automatiquement (il faudrait annuler un mouvement de caisse, réservé à l'administrateur) : la réponse le signale.
  app.put('/api/business/invoices/by-number/:number', billing, invoiceUpsert, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;
    const number=clean(req.params.number),b=req.body||{},items=Array.isArray(b.items)?b.items:[];
    if(!number||number.length>80||!items.length)return res.status(400).json({error:'invoice_fields_required'});
    const total=parseMoney(b.totalTtc),stamp=Math.max(0,Math.min(total,parseMoney(b.stampTtc))),paidWanted=Math.min(Math.max(0,parseMoney(b.paidTtc)),total);
    if(total<0)return res.status(400).json({error:'invoice_total_invalid'});
    const payMethod=clean(b.method).slice(0,40),internalComment=clean(b.note).slice(0,255)||null,pdfComment=clean(b.pdfComment).slice(0,4000)||null,wantsCash=paidWanted>0.0004;
    const conn=await pool.getConnection();
    try{
      await conn.beginTransaction();
      const last=clean(b.client?.lastName).toUpperCase(),first=clean(b.client?.firstName);
      let clientId=null;
      if(b.clientId!=null&&b.clientId!==''){
        const id=Number(b.clientId);if(!Number.isSafeInteger(id)||id<=0){await conn.rollback();return res.status(400).json({error:'invalid_client_id'});}
        const [selected]=await conn.query('SELECT id FROM crm_clients WHERE active=1 AND id=?',[id]);if(!selected[0]){await conn.rollback();return res.status(404).json({error:'client_not_found'});}clientId=selected[0].id;
      }else if(last){const [c]=await conn.query('SELECT id FROM crm_clients WHERE active=1 AND UPPER(TRIM(last_name))=? AND LOWER(TRIM(first_name))=LOWER(?) LIMIT 2',[last,first]);if(c.length===1)clientId=c[0].id;}
      const issuedAt=parseDate(b.issuedAt)||new Date().toISOString().slice(0,10),taxable=Math.max(0,total-stamp),ht=Math.round((taxable/1.19)*1000)/1000,tax=Math.round((taxable-ht)*1000)/1000,employee=clean(b.employeeName)||null;
      let [inv]=await conn.query('SELECT id,paid_ttc,client_id FROM crm_invoices WHERE invoice_number=? FOR UPDATE',[number]);
      let invoiceId,created=false;
      // Créer demande le droit « billing » ; modifier une facture existante demande aussi « invoices_edit ».
      if(inv.length&&b.isNew){await conn.rollback();return res.status(409).json({error:'invoice_number_taken'});}
      if(inv.length&&req.user.role!=='admin'&&!req.user.permissions?.invoices_edit){await conn.rollback();return res.status(403).json({error:'permission_denied',permission:'invoices_edit'});}
      if(!inv.length){
        const [r]=await conn.query(`INSERT INTO crm_invoices(source_ref,invoice_number,client_id,issued_at,employee_name,status,subtotal_ht,tax_amount,total_ttc,paid_ttc,created_by,internal_comment,payment_mode,pdf_comment) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[`FRONT:${number}`,number,clientId,issuedAt,employee,'issued',ht,tax,total,0,req.user.login,internalComment,payMethod||null,pdfComment]);
        invoiceId=r.insertId;created=true;
      }else{
        invoiceId=inv[0].id;
        await conn.query('UPDATE crm_invoices SET client_id=COALESCE(?,client_id),issued_at=?,employee_name=?,subtotal_ht=?,tax_amount=?,total_ttc=?,internal_comment=?,payment_mode=?,pdf_comment=? WHERE id=?',[clientId,issuedAt,employee,ht,tax,total,internalComment,payMethod||null,pdfComment,invoiceId]);
        await conn.query('DELETE FROM crm_invoice_items WHERE invoice_id=?',[invoiceId]);
      }
      for(const item of items){
        const qty=Math.max(0,Number(String(item.quantity).replace(',','.'))||1),unit=parseMoney(item.unitPriceTtc),discount=Math.min(parseMoney(item.discountTtc),unit*qty);
        const [svc]=await conn.query('SELECT id FROM crm_services WHERE LOWER(TRIM(name))=LOWER(TRIM(?)) LIMIT 1',[clean(item.label)]);
        await conn.query('INSERT INTO crm_invoice_items(invoice_id,service_id,label,quantity,unit_price_ttc,discount_ttc,tax_rate) VALUES(?,?,?,?,?,?,?)',[invoiceId,svc[0]?.id||null,clean(item.label).slice(0,255)||'Prestation',qty,unit,discount,Number(item.taxRate)===0?0:19]);
      }
      await syncEmployee(conn,'crm_invoices',invoiceId);
      const [[sum]]=await conn.query('SELECT COALESCE(SUM(amount_ttc),0) paid FROM crm_payments WHERE invoice_id=?',[invoiceId]);
      const delta=Math.round((paidWanted-Number(sum.paid))*1000)/1000,warnings=[];
      if(delta>0.0004){
        if(!cashRules.normalizeMethod(payMethod)){await conn.rollback();return res.status(400).json({error:'unknown_payment_method',method:payMethod});}
        const paidAt=new Date();
        const [pr]=await conn.query('INSERT INTO crm_payments(invoice_id,paid_at,amount_ttc,method,note,created_by) VALUES(?,?,?,?,?,?)',[invoiceId,paidAt,delta,payMethod,clean(b.note)||null,req.user.login]);
        await cash.recordPaymentMovement(conn,{paymentId:pr.insertId,invoiceId,invoiceNumber:number,clientId,method:payMethod,amount:delta,paidAt,description:`Facture ${number}`,user:req.user.login});
      }else if(delta<-0.0004)warnings.push('payment_decrease_requires_cash_correction');
      await cash.recomputeInvoice(conn,invoiceId);
      await conn.commit();
      const [rows]=await pool.query('SELECT id,invoice_number,client_id,total_ttc,paid_ttc,status FROM crm_invoices WHERE id=?',[invoiceId]);
      res.status(created?201:200).json({...rows[0],warnings});
    }catch(e){
      try{await conn.rollback();}catch{}
      console.error('invoice sync',e.message);
      res.status(e.status||503).json({error:e.status?e.code:'invoice_sync_failed'});
    }finally{conn.release();}
  });

  const expenseBody = body => ({
    sourceRef: clean(body?.sourceRef).slice(0,120) || null,
    date: parseDate(body?.date),
    category: clean(body?.category),
    label: clean(body?.label) || null,
    amount: parseMoney(body?.amountTtc),
    method: clean(body?.paymentMethod) || 'Espèce',
    beneficiary: clean(body?.beneficiary) || null,
    note: clean(body?.note) || null
  });
  app.get('/api/business/expenses', cashAccess, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;
    const from=parseDate(req.query.from),to=parseDate(req.query.to);
    try{const [rows]=await pool.query(`SELECT * FROM crm_expenses WHERE (? IS NULL OR expense_date>=?) AND (? IS NULL OR expense_date<=?) ORDER BY expense_date DESC,id DESC LIMIT 2000`,[from,from,to,to]);res.json({items:rows});}catch{res.status(503).json({error:'expenses_unavailable'});}
  });
  const chequeFields = body => ({ chequeBank: clean(body?.chequeBank) || null, chequeNumber: clean(body?.chequeNumber) || null });
  // Chaque dépense crée, modifie ou annule son mouvement de trésorerie dans la même transaction : le mode de paiement détermine caisse ou banque.
  app.post('/api/business/expenses', cashAccess, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;const b=expenseBody(req.body);
    if(!b.date||!b.category||b.amount<=0)return res.status(400).json({error:'expense_fields_required'});
    if(!cashRules.normalizeMethod(b.method))return res.status(400).json({error:'expense_method_required'});
    const conn=await pool.getConnection();
    try{
      await conn.beginTransaction();
      const [r]=await conn.query(`INSERT INTO crm_expenses(source_ref,expense_date,category,label,amount_ttc,payment_method,beneficiary,note,created_by,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?)`,[b.sourceRef,b.date,b.category,b.label,b.amount,b.method,b.beneficiary,b.note,req.user.login,req.user.login]);
      await cash.recordExpenseMovement(conn,{expenseId:r.insertId,date:b.date,amount:b.amount,method:b.method,category:b.category,label:b.label,beneficiary:b.beneficiary,user:req.user.login,...chequeFields(req.body)});
      await conn.commit();
      const [rows]=await pool.query('SELECT * FROM crm_expenses WHERE id=?',[r.insertId]);res.status(201).json(rows[0]);
    }catch(e){
      try{await conn.rollback();}catch{}
      if(e.code==='ER_DUP_ENTRY'&&b.sourceRef){
        try{const [rows]=await pool.query('SELECT * FROM crm_expenses WHERE source_ref=?',[b.sourceRef]);if(rows[0])return res.status(200).json(rows[0]);}catch{}
      }
      res.status(e.status||(e.code==='ER_DUP_ENTRY'?409:503)).json({error:e.status?e.code:'expense_create_failed'});
    }finally{conn.release();}
  });
  app.put('/api/business/expenses/:id', cashAccess, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;const b=expenseBody(req.body);
    if(!b.date||!b.category||b.amount<=0)return res.status(400).json({error:'expense_fields_required'});
    if(!cashRules.normalizeMethod(b.method))return res.status(400).json({error:'expense_method_required'});
    const conn=await pool.getConnection();
    try{
      await conn.beginTransaction();
      const [r]=await conn.query(`UPDATE crm_expenses SET expense_date=?,category=?,label=?,amount_ttc=?,payment_method=?,beneficiary=?,note=?,updated_by=? WHERE id=?`,[b.date,b.category,b.label,b.amount,b.method,b.beneficiary,b.note,req.user.login,req.params.id]);
      if(!r.affectedRows){await conn.rollback();return res.status(404).json({error:'expense_not_found'});}
      await cash.syncExpenseMovement(conn,{expenseId:Number(req.params.id),date:b.date,amount:b.amount,method:b.method,category:b.category,label:b.label,beneficiary:b.beneficiary,user:req.user.login,...chequeFields(req.body)});
      await conn.commit();
      const [rows]=await pool.query('SELECT * FROM crm_expenses WHERE id=?',[req.params.id]);res.json(rows[0]);
    }catch(e){try{await conn.rollback();}catch{}res.status(e.status||503).json({error:e.status?e.code:'expense_update_failed'});}finally{conn.release();}
  });
  app.delete('/api/business/expenses/:id', cashAccess, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;
    const conn=await pool.getConnection();
    try{
      await conn.beginTransaction();
      await cash.voidExpenseMovement(conn,Number(req.params.id),req.user.login);
      const [r]=await conn.query('DELETE FROM crm_expenses WHERE id=?',[req.params.id]);
      if(!r.affectedRows){await conn.rollback();return res.status(404).json({error:'expense_not_found'});}
      await conn.commit();res.json({ok:true});
    }catch(e){try{await conn.rollback();}catch{}res.status(503).json({error:'expense_delete_failed'});}finally{conn.release();}
  });

  app.get('/api/business/follow-ups', charts, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;
    try{const [rows]=await pool.query('SELECT * FROM crm_client_followups ORDER BY row_key');const items=rows.map(row=>{let payload={};try{payload=typeof row.payload_json==='string'?JSON.parse(row.payload_json):row.payload_json;}catch{}return{...row,payload};});res.json({items});}catch{res.status(503).json({error:'followups_unavailable'});}
  });
  app.put('/api/business/follow-ups/:rowKey', charts, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;const rowKey=clean(req.params.rowKey).slice(0,80),payload=req.body?.payload;
    if(!rowKey||!payload||typeof payload!=='object'||Array.isArray(payload))return res.status(400).json({error:'followup_fields_required'});
    try{await pool.query(`INSERT INTO crm_client_followups(row_key,client_id,payload_json,created_by,updated_by) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE client_id=VALUES(client_id),payload_json=VALUES(payload_json),updated_by=VALUES(updated_by)`,[rowKey,Number(req.body?.clientId)||null,JSON.stringify(payload),req.user.login,req.user.login]);const [rows]=await pool.query('SELECT * FROM crm_client_followups WHERE row_key=?',[rowKey]);res.json(rows[0]);}catch{res.status(503).json({error:'followup_save_failed'});}
  });
  app.delete('/api/business/follow-ups/:rowKey', charts, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;
    try{const [r]=await pool.query('DELETE FROM crm_client_followups WHERE row_key=?',[req.params.rowKey]);if(!r.affectedRows)return res.status(404).json({error:'followup_not_found'});res.json({ok:true});}catch{res.status(503).json({error:'followup_delete_failed'});}
  });

  app.get('/api/business/stats/result', charts, async (req,res)=>{
    const pool=requirePool(getPool,res);if(!pool)return;const from=parseDate(req.query.from)||'1970-01-01',to=parseDate(req.query.to)||'2999-12-31';
    try{
      if(await cash.hasMovements(pool))return res.json(await cash.resultFromMovements(pool,from,to));
      const [rows]=await pool.query(`SELECT d.date,ROUND(SUM(d.totalTtc),2) totalTtc,ROUND(SUM(d.paidTtc),2) paidTtc,ROUND(SUM(d.expensesTtc),2) expensesTtc,ROUND(SUM(d.totalTtc-d.expensesTtc),2) netTurnoverTtc,ROUND(SUM(d.paidTtc-d.expensesTtc),2) netCashTtc FROM (
        SELECT issued_at date,total_ttc totalTtc,0 paidTtc,0 expensesTtc FROM crm_invoices WHERE issued_at BETWEEN ? AND ? AND status IN ('issued','partially_paid','paid')
        UNION ALL
        SELECT DATE(p.paid_at) date,0 totalTtc,p.amount_ttc paidTtc,0 expensesTtc FROM crm_payments p JOIN crm_invoices i ON i.id=p.invoice_id WHERE DATE(p.paid_at) BETWEEN ? AND ? AND i.status IN ('issued','partially_paid','paid')
        UNION ALL
        SELECT expense_date date,0 totalTtc,0 paidTtc,amount_ttc expensesTtc FROM crm_expenses WHERE expense_date BETWEEN ? AND ?
      ) d GROUP BY d.date ORDER BY d.date`,[from,to,from,to,from,to]);
      const totals=rows.reduce((sum,row)=>({totalTtc:sum.totalTtc+Number(row.totalTtc),paidTtc:sum.paidTtc+Number(row.paidTtc),expensesTtc:sum.expensesTtc+Number(row.expensesTtc),netTurnoverTtc:sum.netTurnoverTtc+Number(row.netTurnoverTtc),netCashTtc:sum.netCashTtc+Number(row.netCashTtc)}),{totalTtc:0,paidTtc:0,expensesTtc:0,netTurnoverTtc:0,netCashTtc:0});
      for(const key of Object.keys(totals))totals[key]=Math.round(totals[key]*100)/100;
      res.json({from,to,items:rows,totals});
    }catch{res.status(503).json({error:'result_stats_unavailable'});}
  });

  // Trésorerie : /cash/*, /advances/* (dont la clôture de caisse étendue).
  cash.registerCashRoutes(app,{getPool,billing,admin,officialFile});
  app.get('/api/business/stats/turnover', charts, async (req,res)=>{const pool=requirePool(getPool,res);if(!pool)return;try{const from=parseDate(req.query.from)||'1970-01-01',to=parseDate(req.query.to)||'2999-12-31';const [rows]=await pool.query(`SELECT issued_at date,COUNT(*) invoices,ROUND(SUM(subtotal_ht),2) subtotalHt,ROUND(SUM(tax_amount),2) taxAmount,ROUND(SUM(total_ttc),2) totalTtc,ROUND(SUM(paid_ttc),2) paidTtc FROM crm_invoices WHERE issued_at BETWEEN ? AND ? GROUP BY issued_at ORDER BY issued_at`,[from,to]);res.json({from,to,items:rows});}catch{res.status(503).json({error:'stats_unavailable'});}});
}

module.exports = { ensureBusinessSchema, registerBusinessRoutes, seedFromOfficial, seedInvoices, DEFAULT_PROVENANCES };
