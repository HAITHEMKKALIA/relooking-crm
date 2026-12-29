// Extrait du backend local actuel — points d'insertion pour cash.js.
// Aucune donnée métier ni aucun secret.

const fail = (status, code, extra) => Object.assign(new Error(code), { status, code, extra });
const isoDate = v => {
  const s = clean(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const money = v => Math.round(Number(v) * 1000) / 1000;

async function withTx(pool, fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const out = await fn(conn);
    await conn.commit();
    return out;
  } catch (e) { try { await conn.rollback(); } catch {} throw e; } finally { conn.release(); }
}

function registerCashRoutes(app, { getPool, billing, admin, officialFile }) {
  const route = (method, path, guard, handler) => app[method](`/api/business${path}`, guard, async (req, res) => {
    const pool = getPool();
    if (!pool) return res.status(503).json({ error: 'managed_database_required' });
    try { await handler(req, res, pool); } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.code, ...(e.extra || {}) });
      console.error('cash route', req.method, req.path, e.message);
      res.status(503).json({ error: 'cash_unavailable' });
    }
  });
  const user = req => req.user.login;

  // Route existante à conserver strictement inchangée.
  route('delete', '/cash/movements/:id', admin, async (req, res, pool) => {
    await withTx(pool, async conn => {
      const [[cur]] = await conn.query('SELECT * FROM crm_cash_movements WHERE id=? FOR UPDATE', [req.params.id]);
      if (!cur) throw fail(404, 'movement_not_found');
      if (cur.voided_at) return;
      if (cur.advance_id && cur.kind === 'client_advance') {
        const [[ap]] = await conn.query('SELECT COUNT(*) n FROM crm_advance_applications WHERE advance_id=?', [cur.advance_id]);
        if (ap.n) throw fail(409, 'advance_already_applied');
        const [[rf]] = await conn.query("SELECT COUNT(*) n FROM crm_cash_movements WHERE advance_id=? AND kind='refund' AND voided_at IS NULL", [cur.advance_id]);
        if (rf.n) throw fail(409, 'advance_has_refund');
      }
      const ids = [cur.id];
      if (cur.transfer_group) { const [mates] = await conn.query('SELECT id FROM crm_cash_movements WHERE transfer_group=?', [cur.transfer_group]); for (const m of mates) if (!ids.includes(m.id)) ids.push(m.id); }
      await conn.query(`UPDATE crm_cash_movements SET voided_at=NOW(),voided_by=? WHERE id IN (${ids.map(() => '?').join(',')}) AND voided_at IS NULL`, [user(req), ...ids]);
      if (cur.transfer_group) {
        const [fees] = await conn.query("SELECT id FROM crm_expenses WHERE note=? AND category='Frais bancaires'", [cur.transfer_group]);
        for (const f of fees) {
          await conn.query('UPDATE crm_cash_movements SET voided_at=COALESCE(voided_at,NOW()),voided_by=COALESCE(voided_by,?) WHERE expense_id=?', [user(req), f.id]);
          await conn.query('DELETE FROM crm_expenses WHERE id=?', [f.id]);
        }
      }
      if (cur.expense_id) await conn.query('UPDATE crm_cash_movements SET voided_at=COALESCE(voided_at,NOW()),voided_by=COALESCE(voided_by,?) WHERE expense_id=?', [user(req), cur.expense_id]);
      if (cur.expense_id) await conn.query('DELETE FROM crm_expenses WHERE id=?', [cur.expense_id]);
      if (cur.payment_id) { await conn.query('DELETE FROM crm_payments WHERE id=?', [cur.payment_id]); if (cur.invoice_id) await recomputeInvoice(conn, cur.invoice_id); }
      if (cur.advance_id && cur.kind === 'client_advance') await conn.query("UPDATE crm_advances SET status='void' WHERE id=?", [cur.advance_id]);
      else if (cur.advance_id) await refreshAdvance(conn, cur.advance_id);
    });
    res.json({ ok: true });
  });

  // Insérer ici la nouvelle route /cash/movements/:id/permanent.
}
