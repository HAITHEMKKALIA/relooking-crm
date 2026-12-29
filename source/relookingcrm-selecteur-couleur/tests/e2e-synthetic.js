const mysql = require('mysql2/promise');

const BASE = String(process.env.BASE_URL || 'http://127.0.0.1:7100').replace(/\/$/, '');
const PUBLIC_ACCESS = String(process.env.RELOOKING_PUBLIC_ACCESS || '').toLowerCase() === 'true';
const ADMIN_LOGIN = process.env.RELOOKING_ADMIN_LOGIN || 'fat';
const ADMIN_PASSWORD = process.env.RELOOKING_ADMIN_PASSWORD || '';
const stamp = `${Date.now()}`;
const login = `e2e_employee_${stamp}`;
const employeeName = `Employé Test E2E ${stamp}`;
const clientLastName = `CLIENT_TEST_E2E_${stamp}`;
const clientFirstName = 'Synthétique';
const serviceName = `Prestation Test E2E ${stamp}`;
const invoiceNumber = `E2E-${stamp}`;
const appointmentSourceRef = `E2E-APPOINTMENT-${stamp}`;
const expenseSourceRef = `E2E-EXPENSE-${stamp}`;
const followupRowKey = `e2e:${stamp}`;
const testDate = '2099-12-31';

const report = {
  base: BASE,
  synthetic: { login, employeeName, clientLastName, serviceName, invoiceNumber, appointmentSourceRef, expenseSourceRef, followupRowKey, testDate },
  steps: [], cleanup: [], failures: []
};
let pool;
let authToken = '';
let employeeId;
let clientId;
let serviceId;
let appointmentId;
let invoiceId;
let expenseId;
let followupCreated = false;

async function request(route, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (authToken && !headers.Authorization) headers.Authorization = `Bearer ${authToken}`;
  const response = await fetch(`${BASE}${route}`, { ...options, headers });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!response.ok) throw new Error(`${options.method || 'GET'} ${route} -> ${response.status} ${JSON.stringify(body)}`);
  return body;
}
function record(name, value) { report.steps.push({ name, ok: true, value }); }
function assert(condition, message) { if (!condition) throw new Error(message); }

async function cleanup() {
  if (!pool) return;
  try {
    if (invoiceId) {
      await pool.query('DELETE FROM crm_payments WHERE invoice_id=?', [invoiceId]);
      await pool.query('DELETE FROM crm_invoice_items WHERE invoice_id=?', [invoiceId]);
      await pool.query('DELETE FROM crm_invoices WHERE id=?', [invoiceId]);
      report.cleanup.push('facture, lignes et paiements supprimés');
    }
    if (appointmentId) {
      await pool.query('DELETE FROM crm_appointments WHERE id=?', [appointmentId]);
      report.cleanup.push('rendez-vous supprimé');
    }
    if (expenseId) {
      await pool.query('DELETE FROM crm_expenses WHERE id=?', [expenseId]);
      report.cleanup.push('dépense test supprimée');
    }
    if (followupCreated) {
      await pool.query('DELETE FROM crm_client_followups WHERE row_key=?', [followupRowKey]);
      report.cleanup.push('fiche de suivi test supprimée');
    }
    if (clientId) {
      await pool.query('DELETE FROM crm_clients WHERE id=?', [clientId]);
      report.cleanup.push('client supprimé');
    }
    if (serviceId) {
      await pool.query('DELETE FROM crm_services WHERE id=?', [serviceId]);
      report.cleanup.push('prestation test supprimée');
    }
    if (employeeId) {
      await pool.query('DELETE FROM relooking_auth_users WHERE id=?', [employeeId]);
      report.cleanup.push('employé test supprimé');
    }
    await pool.query('DELETE FROM crm_cash_closures WHERE closure_date=?', [testDate]);
    report.cleanup.push('clôture de caisse test supprimée');
  } catch (error) {
    report.failures.push(`nettoyage SQL: ${error.message}`);
  }
}

(async () => {
  try {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL est obligatoire pour ce scénario MySQL.');
    if (!PUBLIC_ACCESS && !ADMIN_PASSWORD) throw new Error('RELOOKING_ADMIN_PASSWORD est obligatoire en mode privé.');
    pool = await mysql.createPool(process.env.DATABASE_URL);

    if (!PUBLIC_ACCESS) {
      const auth = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ login: ADMIN_LOGIN, password: ADMIN_PASSWORD }) });
      authToken = auth.token;
      assert(authToken, 'connexion administrateur impossible');
      record('administrateur authentifié', { login: ADMIN_LOGIN });
    }

    const health = await request('/api/health');
    assert(health.persistence === 'managed-mysql', `persistance inattendue: ${health.persistence}`);
    record('santé et base réelle', health);

    const employee = await request('/api/auth/users', { method: 'POST', body: JSON.stringify({ name: employeeName, login, password: 'E2E-Test-Password-2026!', role: 'Employé', planning: true, billing: true, charts: true, online: false, color: '#123456' }) });
    employeeId = employee.id;
    assert(employee.displayName === employeeName && employee.login === login, 'employé test non créé');
    record('employé test créé', employee);

    const client = await request('/api/business/clients', { method: 'POST', body: JSON.stringify({ kind: 'Client', civility: 'Mme', lastName: clientLastName, firstName: clientFirstName, email: `e2e-${stamp}@example.invalid`, phone: '00000000', origin: 'Test E2E', city: 'Tunis', country: 'Tunisie', notes: 'Donnée synthétique à supprimer' }) });
    clientId = client.id;
    assert(client.last_name === clientLastName && client.first_name === clientFirstName, 'client test non créé');
    record('client test créé', client);

    const services = await request('/api/business/services');
    const existing = services.items.find(item => Number(item.price_ttc) > 0);
    let service = existing;
    if (!service) {
      service = await request('/api/business/services', { method: 'POST', body: JSON.stringify({ name: serviceName, category: 'Test', durationMinutes: 60, sessions: 1, priceTtc: 100 }) });
      serviceId = service.id;
      record('prestation test créée', service);
    } else {
      record('prestation existante réutilisée', { id: service.id, name: service.name, price_ttc: service.price_ttc });
    }

    const appointmentBody = { sourceRef: appointmentSourceRef, clientId, serviceId: service.id, employeeName, startsAt: `${testDate} 09:00:00`, endsAt: `${testDate} 10:00:00`, status: 'planned', room: 'Salle test', notes: 'Rendez-vous test initial' };
    const appointment = await request('/api/business/appointments', { method: 'POST', body: JSON.stringify(appointmentBody) });
    appointmentId = appointment.id;
    const duplicateAppointment = await request('/api/business/appointments', { method: 'POST', body: JSON.stringify(appointmentBody) });
    assert(Number(duplicateAppointment.id) === Number(appointmentId), 'double envoi du rendez-vous non idempotent');
    record('rendez-vous créé et double envoi neutralisé', appointment);

    const updatedAppointment = await request(`/api/business/appointments/${appointmentId}`, { method: 'PUT', body: JSON.stringify({ clientId, serviceId: service.id, employeeName, startsAt: `${testDate} 10:30:00`, endsAt: `${testDate} 11:30:00`, status: 'completed', room: 'Salle test modifiée', notes: 'Prestation réalisée pour le test' }) });
    assert(updatedAppointment.status === 'completed' && String(updatedAppointment.starts_at).includes('10:30'), 'rendez-vous non modifié');
    record('rendez-vous modifié et marqué réalisé', updatedAppointment);

    const appointments = await request(`/api/business/appointments?from=${testDate}&to=${testDate}`);
    assert(appointments.items.filter(item => item.source_ref === appointmentSourceRef).length === 1, 'rendez-vous dupliqué ou absent du planning serveur');
    assert(appointments.items.some(item => Number(item.id) === Number(appointmentId) && item.employee_name === employeeName && item.status === 'completed'), 'rendez-vous absent du planning serveur');
    record('rendez-vous unique retrouvé dans le planning serveur', { count: appointments.items.length });

    const invoice = await request('/api/business/invoices', { method: 'POST', body: JSON.stringify({ invoiceNumber, clientId, issuedAt: testDate, employeeName, items: [{ serviceId: service.id, label: service.name || serviceName, quantity: 1, unitPriceTtc: 100, discountTtc: 0, taxRate: 19 }] }) });
    invoiceId = invoice.id;
    assert(Number(invoice.total_ttc) === 100, `total facture inattendu: ${invoice.total_ttc}`);
    record('facture créée', invoice);

    const payment = await request(`/api/business/invoices/${invoiceId}/payments`, { method: 'POST', body: JSON.stringify({ amountTtc: 100, paidAt: `${testDate} 12:00:00`, method: 'Espèce', reference: `PAY-${stamp}`, note: 'Encaissement test' }) });
    assert(payment.ok === true, 'encaissement non enregistré');
    const invoices = await request(`/api/business/invoices?from=${testDate}&to=${testDate}`);
    const paidInvoice = invoices.items.find(item => Number(item.id) === Number(invoiceId));
    assert(paidInvoice && Number(paidInvoice.paid_ttc) === 100 && paidInvoice.status === 'paid', 'facture non soldée après encaissement');
    record('facture encaissée', paidInvoice);

    const expenseBody = { sourceRef: expenseSourceRef, date: testDate, category: 'Autre', label: 'Dépense test E2E', amountTtc: 12.34, paymentMethod: 'Espèce', beneficiary: 'Fournisseur test', note: 'Créée puis supprimée par le test' };
    const expense = await request('/api/business/expenses', { method: 'POST', body: JSON.stringify(expenseBody) });
    expenseId = expense.id;
    const duplicateExpense = await request('/api/business/expenses', { method: 'POST', body: JSON.stringify(expenseBody) });
    assert(Number(duplicateExpense.id) === Number(expenseId), 'double envoi de la dépense non idempotent');
    const updatedExpense = await request(`/api/business/expenses/${expenseId}`, { method: 'PUT', body: JSON.stringify({ ...expenseBody, amountTtc: 15 }) });
    assert(Number(updatedExpense.amount_ttc) === 15, 'dépense non modifiée');
    const expenses = await request(`/api/business/expenses?from=${testDate}&to=${testDate}`);
    assert(expenses.items.filter(item => item.source_ref === expenseSourceRef).length === 1, 'dépense dupliquée ou absente');
    record('dépense créée, modifiée et double envoi neutralisé', updatedExpense);

    await request(`/api/business/follow-ups/${encodeURIComponent(followupRowKey)}`, { method: 'PUT', body: JSON.stringify({ clientId, payload: { age: '40 ans', act: 'Actif', note: 'Suivi synthétique' } }) });
    followupCreated = true;
    const followups = await request('/api/business/follow-ups');
    assert(followups.items.some(item => item.row_key === followupRowKey && item.payload?.age === '40 ans'), 'fiche de suivi non persistée');
    record('fiche de suivi persistée', { rowKey: followupRowKey });

    const history = await request(`/api/business/clients/${clientId}/history`);
    assert(history.appointments.some(item => Number(item.id) === Number(appointmentId)), 'rendez-vous absent de l’historique client');
    const historyInvoice = history.invoices.find(item => Number(item.id) === Number(invoiceId));
    assert(historyInvoice && historyInvoice.items.length >= 1 && historyInvoice.payments.length === 1, 'facture, prestation ou paiement absent de l’historique client');
    record('historique client agrégé', { appointments: history.appointments.length, invoices: history.invoices.length });

    const result = await request(`/api/business/stats/result?from=${testDate}&to=${testDate}`);
    const resultRow = result.items.find(item => String(item.date).slice(0, 10) === testDate);
    assert(resultRow && Number(resultRow.totalTtc) >= 100 && Number(resultRow.paidTtc) >= 100 && Number(resultRow.expensesTtc) >= 15, 'résultat financier incomplet');
    assert(Math.abs(Number(resultRow.netTurnoverTtc) - (Number(resultRow.totalTtc) - Number(resultRow.expensesTtc))) < 0.02, 'résultat net facturé incohérent');
    assert(Math.abs(Number(resultRow.netCashTtc) - (Number(resultRow.paidTtc) - Number(resultRow.expensesTtc))) < 0.02, 'résultat net encaissé incohérent');
    record('résultat financier avec paiements et dépenses', resultRow);

    const close = await request('/api/business/cash/close', { method: 'POST', body: JSON.stringify({ date: testDate, note: 'Clôture synthétique E2E' }) });
    assert(Number(close.totalTtc) >= 100, 'clôture de caisse incohérente');
    record('caisse clôturée', close);

    await request(`/api/business/follow-ups/${encodeURIComponent(followupRowKey)}`, { method: 'DELETE' });
    followupCreated = false;
    await request(`/api/business/expenses/${expenseId}`, { method: 'DELETE' });
    expenseId = null;
    record('suppressions API des données synthétiques validées', { followup: true, expense: true });
  } catch (error) {
    report.failures.push(error.message);
  } finally {
    await cleanup();
    if (pool) await pool.end();
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.failures.length ? 1 : 0;
  }
})();
