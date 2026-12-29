/* Factures — données officielles persistées : détail, séances, règlements et historiques. */
(function () {
  'use strict';
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = value => Number(String(value == null ? '' : value).replace(/[\s\u00a0\u202f]/g, '').replace('DT', '').replace('%', '').replace(',', '.')) || 0;
  const r2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  const fmt = value => {
    const n = r2(num(value)), parts = Math.abs(n).toFixed(2).split('.');
    return (n < 0 ? '-' : '') + parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ',' + parts[1];
  };
  const frDate = value => {
    const m = String(value || '').match(/(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(value || '').slice(0, 10);
  };
  const frDateTime = value => {
    const m = String(value || '').match(/(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]} - ${m[4]}:${m[5]}` : frDate(value);
  };
  const array = value => {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') { try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; } }
    return [];
  };
  const cells = row => Array.isArray(row) ? row : array(row?.payload_json || row?.payload || row?.cells);
  const textCells = row => cells(row).map(cell => String(cell == null ? '' : cell));

  function fromServer(v) {
    const ref = String(v.invoice_number || v.number || '');
    const official = v.official_uid != null || v.officialUid != null || /^OFF:/.test(String(v.source_ref || v.sourceRef || ''));
    const lines = array(v.lines);
    const payments = array(v.payments).map((p, index) => ({
      id: p.id || null, position: Number(p.position) || index + 1,
      label: p.note || p.label || `Facture ${ref} - Règlement n° ${index + 1}`,
      method: p.method || p.payment_method || '', paidAt: p.paid_at || p.paidAt || '',
      paidAtLabel: p.paid_at_label || p.paidAtLabel || frDate(p.paid_at || p.paidAt),
      amount: num(p.amount_ttc ?? p.amountTtc ?? p.amount)
    })).sort((a, b) => a.position - b.position);
    const items = lines.map((line, index) => {
      const quantity = num(line.quantity) || 1;
      const lineTotal = num(line.line_total_ttc ?? line.lineTotalTtc) || Math.max(0, num(line.unit_price_ttc ?? line.unitPriceTtc) * quantity - num(line.discount_ttc ?? line.discountTtc));
      const discountValue = num(line.discount_ttc ?? line.discountTtc);
      const discountText = line.discount_text || line.discountText || (discountValue ? fmt(discountValue) + ' DT' : '-');
      const taxRate = num(line.tax_rate ?? line.taxRate ?? 19), unitHt = num(line.unit_price_ht ?? line.unitPriceHt);
      let percent = 0, grossTotal = lineTotal;
      if (discountText.includes('%')) {
        percent = num(discountText);
        if (percent > 0 && percent < 100) grossTotal = lineTotal / (1 - percent / 100);
        else if (percent >= 100 && unitHt > 0) grossTotal = unitHt * (1 + taxRate / 100) * quantity;
      } else if (discountText !== '-' && num(discountText) > 0) {
        grossTotal = lineTotal + num(discountText);
        percent = grossTotal ? 100 * num(discountText) / grossTotal : 0;
      }
      const grossUnit = grossTotal / quantity, discountAmount = Math.max(0, r2(grossTotal - lineTotal));
      const item = {
        lib: line.label || 'Prestation', sea: String(line.sessions_count ?? line.sessions ?? 1),
        qte: String(quantity), rem: String(percent || 0), ttc: String(grossUnit), position: Number(line.position) || index + 1
      };
      if (official) Object.assign(item, {
        officialDiscountText: discountText, officialTaxRate: line.tax_rate ?? line.taxRate ?? 19,
        officialUnitHt: unitHt, officialTotalTtc: lineTotal, officialDiscountPercent: percent,
        officialGrossUnitTtc: grossUnit, officialDiscountTtc: discountAmount
      });
      return item;
    });
    let sessions = array(v.sessions).map((s, index) => ({
      position: Number(s.position) || index + 1, number: s.session_number ?? s.sessionNumber ?? index + 1,
      label: s.label || '', startsAt: s.starts_at || s.startsAt || '',
      startsAtLabel: s.starts_at_label || s.startsAtLabel || frDateTime(s.starts_at || s.startsAt), room: s.room || ''
    })).sort((a, b) => a.position - b.position);
    if (!sessions.length) {
      sessions = array(window.RelookingBusiness?.state?.appointments).filter(r => String(r.facn || r.invoiceNumber || '') === ref && r.status !== 'cancelled').map((r, index) => {
        const minutes = Number(r.start) || 0;
        const time = String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
        return { position: index + 1, number: r.sessionIndex || index + 1, label: r.presta || '', startsAt: String(r.date || '') + ' ' + time, startsAtLabel: String(r.date || '').split('-').reverse().join('/') + ' ' + time, room: r.cab || '' };
      });
    }
    const invoiceHistory = array(v.invoiceHistory || v.invoice_history).map(textCells);
    const paymentHistory = array(v.paymentHistory || v.payment_history).map(textCells);
    const total = num(v.total_ttc ?? v.totalTtc);
    const paid = payments.length ? r2(payments.reduce((sum, p) => sum + p.amount, 0)) : num(v.paid_ttc ?? v.paidTtc);
    const credit = num(v.credit_total ?? v.creditTotal);
    const remaining = num(v.remaining_ttc ?? v.remainingTtc) || Math.max(0, r2(total - paid - credit));
    return {
      id: v.id || null, ref, official, officialUid: v.official_uid || v.officialUid || null, sourceRef: v.source_ref || v.sourceRef || '',
      total, remaining,
      officialStatus: v.official_status || v.officialStatus || (v.status === 'cancelled' || remaining <= 0.005 ? 'Soldée' : 'Non soldée'),
      create: frDate(v.issued_at || v.issuedAt), modif: frDate(v.modified_on || v.modifiedAt), clientId: v.client_id,
      civ: v.civility || '', nom: v.last_name || '', prenom: v.first_name || '', tel: v.phone || '',
      emp: v.employee_name || '', items, pay: v.payment_mode || '', paid,
      stamp: 0, avoir: credit, comment: v.internal_comment || '', commentPdf: v.pdf_comment || v.pdfComment || '',
      payments, sessions, totalsRows: array(v.totals).map(textCells), paymentTotalRows: array(v.paymentTotals || v.payment_totals).map(textCells),
      invoiceHistory, paymentHistory, vouchers: array(v.vouchers).map(textCells),
      hist: invoiceHistory.map(row => ({ s: row[0] === 'Oui', by: row[1] || '', w: row[2] || '', net: row[3] || '', note: row[4] || '' }))
    };
  }

  function sync(items, context) {
    const { LF, NS, DB, ST } = context;
    const invoices = items.map(fromServer).filter(I => I.ref);
    if (!invoices.length) return { count: 0, sessions: 0, payments: 0 };
    const order = new Map(invoices.map((I, index) => [I.ref, index]));
    const rows = invoices.map(I => [I.officialStatus === 'Soldée' ? 1 : 0, I.create, I.modif, I.ref, I.civ, I.nom, I.prenom,
      I.items.map(item => item.lib.replace(/^[^-]+-\s*/, '')), I.pay, fmt(I.total), I.comment, I.emp]);
    LF.splice(0, LF.length, ...rows);
    NS.splice(0, NS.length, ...invoices.filter(I => I.officialStatus !== 'Soldée' && I.remaining > 0.005).map(I => [I.create, I.ref !== '' && Number.isFinite(Number(I.ref)) ? Number(I.ref) : I.ref, I.nom, I.prenom, I.tel, I.emp, fmt(I.total), fmt(I.paid), fmt(I.remaining), I.comment]));
    Object.keys(ST).forEach(key => { if (!order.has(key)) delete ST[key]; });
    DB.INVL = DB.INVL || {};
    for (const I of invoices) {
      ST[I.ref] = I;
      DB.INVL[I.ref] = I.items.map(item => [item.lib, item.sea, item.qte, item.rem, item.ttc]);
    }
    return { count: invoices.length, sessions: invoices.reduce((n, I) => n + I.sessions.length, 0), payments: invoices.reduce((n, I) => n + I.payments.length, 0) };
  }

  function table(columns, rows, widths) {
    const body = rows || `<div style="grid-column:1/-1;padding:14px;color:#999;font-style:italic">Aucune donnée</div>`;
    return sm2(G(widths || `repeat(${columns.length},1fr)`, columns, body, 0));
  }
  const rawRows = (rows, columns, transform) => rows.map((raw, index) => {
    const row = transform ? transform(raw, index) : raw;
    return Array.from({ length: columns }, (_, i) => fc(esc(row[i] == null || row[i] === '' ? '—' : row[i]))).join('');
  }).join('');

  function render(I) {
    const target = document.getElementById('v-fxv');
    if (!target) return false;
    const action = (label, name, color) => `<span class="b1" data-act="${name}" data-ref="${esc(I.ref)}" style="${color};cursor:pointer">${label}</span>`;
    const blue = 'background:#147f88;border-color:#2a9aa4;color:#fff', red = 'background:#a31515;border-color:#c23636;color:#fff', orange = 'background:#ee901d;border-color:#c9760f;color:#fff', green = 'background:#1f7a3a;border-color:#2fa356;color:#fff';
    const itemRows = I.items.map(item => [item.lib, item.sea, item.qte, item.officialDiscountText || '-', String(item.officialTaxRate).replace('.', ',') + '%', fmt(item.officialUnitHt) + ' DT', fmt(item.officialTotalTtc) + ' DT']).map(row => row.map(value => fc(esc(value))).join('')).join('');
    const totals = I.totalsRows.length ? I.totalsRows.map(row => tr(esc(row[0] || ''), esc(row[1] || ''), /Total TTC/i.test(row[0] || '') ? 1 : 0)).join('') : tr('Total TTC remisé', fmt(I.items.reduce((n, item) => n + item.officialTotalTtc, 0)) + ' DT', 1);
    const paymentRows = rawRows(I.payments.map(p => [p.label, p.method, p.paidAtLabel, fmt(p.amount) + ' DT']), 4);
    const paymentTotals = I.paymentTotalRows.map(row => tr(esc(row[0] || ''), esc(row[row.length - 1] || ''), /Reste à payer/i.test(row[0] || '') ? 1 : 0)).join('');
    const paymentCount = I.payments.length;
    const main = `<section class="p"><div class="ph" style="font-size:16px;padding-left:16px"><span>Facture n° ${esc(I.ref)}</span><span style="display:flex;gap:6px">${action('Faire un avoir / annuler la facture', 'av', orange)}${action('Ajouter/Modifier paiements', 'ed', red)}</span></div>`
      + `<div class="inv-hd"><div class="inv-cli">${esc((I.civ + ' ' + I.nom + ' ' + I.prenom).trim())}${I.tel ? '<br>☎ ' + esc(I.tel) : ''}<br>TUNISIE</div><div class="inv-meta">${kv('Date', esc(I.create)) + kv('Facture n°', esc(I.ref)) + kv('Type de paiement', esc(I.pay)) + kv('Employé', esc(I.emp))}</div></div>`
      + `<div class="inv-sec">Prestations</div>` + table(['Libellé', 'Séances', 'Qté', 'Remise', 'TVA', 'UHT', 'TTC remisé'], itemRows, '1fr 70px 46px 84px 58px 88px 96px')
      + `<div class="inv-tot">${totals}<div class="inv-strip">PAIEMENT EN ${paymentCount} FOIS</div>`
      + table(['Règlements', 'Type de paiement', 'Date', 'Montant'], paymentRows, '1.5fr 1fr 1fr 1fr') + paymentTotals + `</div>`
      + `<div class="ff">${action('🖨 Générer la facture PDF', 'pdf', blue)}${action('✉ Envoyer par WhatsApp', 'wa', green)}</div></section>`;
    const displayedSessions = I.sessions.length ? I.sessions : array(window.RelookingBusiness?.state?.appointments).filter(r => String(r.facn || r.invoiceNumber || '') === String(I.ref) && r.status !== 'cancelled').map((r, index) => {
      const minutes = Number(r.start) || 0;
      const time = String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
      return { number: r.sessionIndex || index + 1, label: r.presta || '', startsAtLabel: String(r.date || '').split('-').reverse().join('/') + ' ' + time, room: r.cab || '' };
    });
    const sessionRows = displayedSessions.map(s => {
      const appointment = window.RelookingClientOfficial?.findAppointmentForSession(I, s);
      const action = appointment ? `<button type="button" data-official-rdv="${esc(appointment.official_event_id || appointment.id)}" title="Voir le rendez-vous correspondant">⌕</button>` : '—';
      return [s.number, s.label, s.startsAtLabel, s.room].map(value => fc(esc(value == null || value === '' ? '—' : value))).join('') + fc(action, 'text-align:center');
    }).join('');
    const invoiceHistoryRows = I.invoiceHistory.map(row => {
      const status = row[0] === 'Oui' ? '<span style="color:#1f9d3a;font-size:16px" title="Oui">✔</span>' : row[0] === 'Non' ? '<span style="color:#c23636;font-size:16px" title="Non">⊗</span>' : '—';
      const download = row[4] ? '<span title="Télécharger la facture" style="color:#555;font-size:15px">⬇</span>' : '—';
      return fc(status, 'text-align:center') + fc(esc(row[1] || '—')) + fc(esc(row[2] || '—')) + fc(esc(row[3] || '—'), 'text-align:right') + fc(download, 'text-align:center');
    }).join('');
    const paymentHistoryRows = I.paymentHistory.map(row => row.length === 1
      ? `<div style="grid-column:1/-1;padding:8px 12px;font-weight:700">${esc(row[0])}</div>`
      : rawRows([row], 6)).join('');
    const side = P('Séances correspondantes à cette facture', table(['N°', 'Libéllé', 'Date et heure', 'Cabine', 'Action'], sessionRows, '42px 1fr 150px 120px 60px'))
      + P('Bons correspondants à cette facture', table(['N°', 'Prestation', 'Montant restant', 'Bénéficiaire', 'Date utilisé', 'Commentaire'], rawRows(I.vouchers, 6), '45px 1fr 100px 100px 100px 130px'))
      + P('Historique de modification de cette facture', table(['Soldé', 'Modifié par', 'Dernière modification', 'Net à payer', 'Action'], invoiceHistoryRows, '55px 1fr 150px 100px 60px'))
      + P('Historique de modification des paiements', table(['Date', 'Modifier par', 'Mode', 'Ancienne donnée', 'Nouvelle donnée', 'Donnée modifié'], paymentHistoryRows, '120px 100px 80px 110px 110px 1fr'));
    target.innerHTML = `<div class="inv2"><div class="inv2-main">${main}</div><div class="inv2-side">${side}</div></div>`;
    return true;
  }

  window.RelookingInvoiceOfficial = { fromServer, sync, render, fmt, num };
})();
