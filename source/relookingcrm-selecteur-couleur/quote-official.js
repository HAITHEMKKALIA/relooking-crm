/* Devis — liste, création, calculs et PDF, sans encaissement. */
(function () {
  'use strict';
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = value => Number(String(value == null ? '' : value).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.').replace(/[^0-9.-]/g, '')) || 0;
  const r2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  const fmt = value => { const n = r2(num(value)), parts = Math.abs(n).toFixed(2).split('.'); return (n < 0 ? '-' : '') + parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ',' + parts[1]; };
  const money = value => fmt(value) + ' DT';
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const fr = value => { const m = String(value || '').match(/(\d{4})-(\d{2})-(\d{2})/); return m ? m[3] + '/' + m[2] + '/' + m[1] : String(value || ''); };
  const state = { quotes: [], items: [], selectedId: null, loading: false, saving: false };
  const clients = () => Array.isArray(window.RelookingBusiness?.state?.clients) ? window.RelookingBusiness.state.clients : [];
  const services = () => Array.isArray(window.RelookingBusiness?.state?.services) ? window.RelookingBusiness.state.services : [];
  const employees = () => Array.isArray(window.RelookingReferences?.employees) ? window.RelookingReferences.employees : [];
  const catalogEntry = service => { for (const [category, rows] of Object.entries(window.RelookingServiceCatalog || {})) { const row = (rows || []).find(item => item[0] === service.name); if (row) return { category, row }; } return null; };
  const serviceCategory = service => catalogEntry(service)?.category || service.category || 'Autre';
  const servicePrice = service => { const entry = catalogEntry(service); return entry ? num(entry.row[1]) : num(service.price_ttc); };
  const clientName = quote => `${quote.civility ? quote.civility + ' ' : ''}${quote.last_name || ''} ${quote.first_name || ''}`.trim();
  const lineGross = item => Math.max(0, num(item.quantity) * num(item.unitPriceTtc));
  const lineDiscount = item => item.discountMode === '%' ? Math.min(lineGross(item), lineGross(item) * Math.max(0, num(item.discount)) / 100) : Math.min(lineGross(item), Math.max(0, num(item.discount)));
  function totals() {
    const gross = state.items.reduce((sum, item) => sum + lineGross(item), 0);
    const lines = state.items.reduce((sum, item) => sum + lineDiscount(item), 0);
    const global = Math.min(Math.max(0, gross - lines), Math.max(0, num(document.getElementById('dv-global-discount')?.value)));
    const total = r2(gross - lines - global), ht = r2(total / 1.19), tax = r2(total - ht);
    return { gross, lines, global, discount: r2(lines + global), total, ht, tax, net: total };
  }
  const css = `
#v-ld,#v-dv{padding:18px 16px 32px;box-sizing:border-box;color:#ddd}#v-ld .q-panel,#v-dv .q-panel{background:#151b1e;border:1px solid #3c4b52;margin-bottom:16px}#v-ld .q-head,#v-dv .q-head{background:#080d0f;color:#fff;padding:12px 15px;font-weight:700;text-transform:uppercase}#v-ld .q-filters{display:grid;grid-template-columns:150px 150px minmax(220px,1fr) auto;gap:10px;padding:14px}#v-ld label,#v-dv label{display:grid;gap:5px;font-size:12px;font-weight:700;color:#b7c6cc}#v-ld input,#v-ld select,#v-dv input,#v-dv select,#v-dv textarea{box-sizing:border-box;width:100%;min-height:36px;background:#242d31;color:#fff;border:1px solid #60727b;padding:7px 9px;font:13px Roboto,Arial}#v-dv textarea{min-height:70px;resize:vertical}#v-ld button,#v-dv button{min-height:38px;border:1px solid #3ba0aa;background:#147f88;color:#fff;padding:8px 15px;font-weight:700;cursor:pointer}#v-ld button:hover,#v-dv button:hover{filter:brightness(1.12)}#v-ld button:focus-visible,#v-dv button:focus-visible,#v-ld input:focus-visible,#v-dv input:focus-visible,#v-dv select:focus-visible,#v-dv textarea:focus-visible{outline:2px solid #e18ab7;outline-offset:2px}#v-ld button:disabled,#v-dv button:disabled{opacity:.55;cursor:wait}#v-ld .q-secondary,#v-dv .q-secondary{background:#39464b;border-color:#65777f}#v-ld .q-table{overflow:auto}#v-ld table,#v-dv table{width:100%;border-collapse:collapse;font-size:12px}#v-ld th,#v-dv th{background:#28343a;color:#fff;padding:9px;text-align:left}#v-ld td,#v-dv td{padding:9px;border-bottom:1px solid #34434a;vertical-align:top}#v-ld .q-empty{padding:24px;text-align:center;color:#b7c6cc;font-style:italic}#v-dv .q-layout{display:grid;grid-template-columns:minmax(0,2fr) minmax(280px,1fr);gap:16px}#v-dv .q-fields{display:grid;grid-template-columns:2fr 1fr 1fr;gap:10px;padding:14px}#v-dv .q-client{grid-column:1/-1}#v-dv .q-pickers{display:grid;grid-template-columns:1fr 2fr auto;gap:8px;padding:0 14px 14px}#v-dv .q-line-head{background:#147f88;color:#fff;padding:8px 11px;font-weight:700;text-transform:uppercase}#v-dv .q-line-grid{display:grid;grid-template-columns:70px minmax(150px,1fr) 70px 70px 100px 110px 38px;gap:7px;align-items:end;padding:10px;border-bottom:1px solid #34434a}#v-dv .q-line-title{grid-column:1/-1;font-weight:700;color:#d7edf0}#v-dv .q-line-delete{padding:7px!important;min-height:36px!important;background:#9c3138!important;border-color:#c3545b!important}#v-dv .q-totals{padding:14px}#v-dv .q-total-row{display:grid;grid-template-columns:1fr 120px;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid #34434a;text-align:right}#v-dv .q-total-row strong{color:#fff}#v-dv .q-grand{background:#743052;color:#fff;padding:10px;font-size:15px}#v-dv .q-comments{display:grid;gap:12px;padding:14px}#v-dv .q-actions{display:flex;justify-content:flex-end;gap:8px;padding:0 14px 14px}#v-ld .q-detail{padding:16px}#v-ld .q-detail-actions{display:flex;gap:8px;margin-bottom:12px}.q-status{min-height:22px;padding:0 14px 10px;color:#7fd36a}.q-status[data-error="1"]{color:#ff9292}@media(max-width:900px){#v-dv .q-layout{grid-template-columns:1fr}#v-ld .q-filters{grid-template-columns:1fr 1fr}#v-dv .q-line-grid{grid-template-columns:65px 1fr 60px 65px}#v-dv .q-line-grid>*{min-width:0}}@media(max-width:520px){#v-ld,#v-dv{padding:10px 8px 24px}#v-ld .q-filters,#v-dv .q-fields,#v-dv .q-pickers{grid-template-columns:1fr}#v-dv .q-client{grid-column:auto}#v-dv .q-line-grid{grid-template-columns:1fr 1fr}#v-dv .q-line-title{grid-column:1/-1}}`;
  const style = document.createElement('style'); style.id = 'quote-official-style'; style.textContent = css; document.head.appendChild(style);
  const anchor = document.getElementById('v-av');
  if (!anchor) return;
  const list = document.createElement('div'); list.className = 'v'; list.id = 'v-ld';
  const form = document.createElement('div'); form.className = 'v'; form.id = 'v-dv';
  anchor.insertAdjacentElement('afterend', form); anchor.insertAdjacentElement('afterend', list);
  NG.fac.v.push('ld', 'dv'); C.push('ld', 'dv'); OK.push('ld', 'dv'); NV.ld = 4; NV.dv = 4;
  function detailHtml(quote) {
    if (!quote) return '';
    const rows = quote.items.map(item => `<tr><td>${esc(item.label)}</td><td>${esc(item.quantity)}</td><td>${money(item.discount_ttc)}</td><td>${money(Math.max(0, num(item.unit_price_ttc) * num(item.quantity) - num(item.discount_ttc)))}</td></tr>`).join('');
    return `<section class="q-panel q-detail" data-q-selected="${esc(quote.id)}"><div class="q-head">Détail du devis n° ${esc(quote.quote_number)}</div><div class="q-detail-actions"><button type="button" data-q-pdf="${esc(quote.id)}">AFFICHER LE PDF</button><button type="button" class="q-secondary" data-q-close-detail>FERMER LE DÉTAIL</button></div><p><b>Client :</b> ${esc(clientName(quote))}<br><b>Employé :</b> ${esc(quote.employee_name)}<br><b>Date :</b> ${fr(quote.issued_at)} · <b>Validité :</b> ${fr(quote.valid_until)}</p><div class="q-table"><table><thead><tr><th>Prestation</th><th>Qté</th><th>Remise</th><th>TTC remisé</th></tr></thead><tbody>${rows}</tbody></table></div><p><b>Total HT :</b> ${money(quote.subtotal_ht)} · <b>TVA :</b> ${money(quote.tax_amount)} · <b>Net à payer :</b> ${money(quote.total_ttc)}</p>${quote.internal_comment ? `<p><b>Commentaire interne :</b><br>${esc(quote.internal_comment)}</p>` : ''}${quote.pdf_comment ? `<p><b>Commentaire visible sur le PDF :</b><br>${esc(quote.pdf_comment)}</p>` : ''}</section>`;
  }
  function renderList() {
    const host = document.getElementById('v-ld'); if (!host) return;
    const rows = state.quotes.map(quote => `<tr><td>${fr(quote.issued_at)}</td><td>${esc(quote.quote_number)}</td><td>${esc(quote.employee_name)}</td><td>${esc(clientName(quote))}</td><td><b>Prestations</b><ol>${quote.items.map(item => `<li>${esc(item.label)} (x${esc(item.quantity)})</li>`).join('')}</ol></td><td>${money(quote.total_ttc)}</td><td>${esc(quote.internal_comment || '')}</td><td><button type="button" data-q-pdf="${esc(quote.id)}">PDF</button> <button type="button" class="q-secondary" data-q-detail="${esc(quote.id)}">VOIR LE DÉTAIL</button></td></tr>`).join('');
    const selected = state.quotes.find(quote => String(quote.id) === String(state.selectedId));
    host.innerHTML = `<section class="q-panel"><div class="q-head">Liste des devis</div><form class="q-filters" id="q-filters"><label>Période du<input type="date" id="q-from" value="${esc(state.from || today())}"></label><label>Au<input type="date" id="q-to" value="${esc(state.to || today())}"></label><label>Devis n° ou nom du client<input id="q-search" value="${esc(state.search || '')}" placeholder="Entrez le numéro du devis ou le nom du client"></label><button type="submit">RECHERCHER</button></form><div class="q-table"><table><thead><tr><th>Date</th><th>Réf</th><th>Employé</th><th>Client</th><th>Produit(s) / prestation(s)</th><th>Total TTC</th><th>Commentaire</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table>${!rows.length ? '<div class="q-empty">Aucun devis sur cette période.</div>' : ''}</div></section>${detailHtml(selected)}<div class="q-status" id="q-list-status">${state.loading ? 'Chargement des devis…' : ''}</div>`;
  }
  async function loadList() {
    state.loading = true; renderList();
    try {
      const query = new URLSearchParams(); if (state.from) query.set('from', state.from); if (state.to) query.set('to', state.to); if (state.search) query.set('search', state.search);
      const data = await window.api('/api/business/quotes?' + query.toString()); state.quotes = Array.isArray(data.items) ? data.items : [];
    } catch (error) { state.quotes = []; const status = document.getElementById('q-list-status'); if (status) { status.dataset.error = '1'; status.textContent = 'Chargement des devis impossible : ' + error.message; } throw error; }
    finally { state.loading = false; renderList(); }
    return state.quotes;
  }
  function renderLines() {
    const host = document.getElementById('dv-lines'); if (!host) return;
    host.innerHTML = state.items.map((item, index) => `<div class="q-line"><div class="q-line-head">${index + 1}) — ${esc(item.category)} — ${esc(item.label)}</div><div class="q-line-grid"><div class="q-line-title">${esc(item.label)}</div><label>Qté<input data-q-line="${index}" data-q-field="quantity" inputmode="decimal" value="${esc(item.quantity)}"></label><label>Remise<span style="display:grid;grid-template-columns:1fr 62px"><input data-q-line="${index}" data-q-field="discount" inputmode="decimal" value="${esc(item.discount)}"><select data-q-line="${index}" data-q-field="discountMode" aria-label="Unité de remise"><option${item.discountMode === 'DT' ? ' selected' : ''}>DT</option><option${item.discountMode === '%' ? ' selected' : ''}>%</option></select></span></label><label>Séances<input data-q-line="${index}" data-q-field="sessions" inputmode="numeric" value="${esc(item.sessions)}"></label><label>TVA<input value="19,00%" disabled></label><label>TTC<input data-q-unit="${index}" value="${money(item.unitPriceTtc)}" disabled></label><label>TTC remisé<input data-q-net="${index}" value="${money(lineGross(item) - lineDiscount(item))}" disabled></label><button type="button" class="q-line-delete" data-q-delete="${index}" title="Supprimer cette prestation" aria-label="Supprimer ${esc(item.label)}">×</button></div></div>`).join('') || '<div class="q-empty">Ajoutez au moins une prestation.</div>';
  }
  function renderTotals() {
    const t = totals();
    const values = { command: t.gross, discount: t.discount, ht: t.ht, tax: t.tax, total: t.total, net: t.net };
    Object.entries(values).forEach(([key, value]) => { const target = document.querySelector(`[data-q-total="${key}"]`); if (target) target.textContent = money(value); });
    document.querySelectorAll('[data-q-unit]').forEach(input => { const index = Number(input.dataset.qUnit); input.value = money(state.items[index]?.unitPriceTtc); });
    document.querySelectorAll('[data-q-net]').forEach(input => { const item = state.items[Number(input.dataset.qNet)]; input.value = money(item ? lineGross(item) - lineDiscount(item) : 0); });
    return t;
  }
  function renderForm() {
    state.items = []; state.saving = false;
    const host = document.getElementById('v-dv'); if (!host) return;
    const next = Math.max(100000, ...state.quotes.map(quote => Number(quote.quote_number) || 0)) + 1;
    const clientOptions = clients().map(client => `<option value="${esc(client.id)}">${esc(`${client.civility ? client.civility + ' ' : ''}${client.last_name} ${client.first_name}`.trim())}${client.phone ? ' — ' + esc(client.phone) : ''}</option>`).join('');
    const employeeOptions = employees().map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join('');
    const categories = [...new Set(services().map(serviceCategory))].sort();
    host.innerHTML = `<div class="q-layout"><div><section class="q-panel"><div class="q-head">Deviser</div><div class="q-fields"><label class="q-client">Client<select id="dv-client"><option value="">-- Sélectionner un client --</option>${clientOptions}</select></label><label>Employé<select id="dv-employee"><option value="">-- Sélectionner un employé --</option>${employeeOptions}</select></label><label>Date<input type="date" id="dv-date" value="${today()}"></label><label>N° de devis<input id="dv-number" value="${next}" disabled></label></div><div class="q-pickers"><label>Type de prestation<select id="dv-category"><option value="">-- Sélectionner un type de prestation --</option>${categories.map(category => `<option>${esc(category)}</option>`).join('')}</select></label><label>Prestation<select id="dv-service" disabled><option value="">-- Type non sélectionné --</option></select></label><button type="button" id="dv-add">AJOUTER</button></div><div id="dv-lines"></div></section></div><aside><section class="q-panel"><div class="q-head">Total</div><div class="q-totals"><div class="q-total-row"><span>Total commande</span><strong data-q-total="command">0,00 DT</strong></div><label class="q-total-row"><span>Remise globale</span><input id="dv-global-discount" inputmode="decimal" value="0"></label><div class="q-total-row"><span>Total remise</span><strong data-q-total="discount">0,00 DT</strong></div><div class="q-total-row"><span>Total HT remisé</span><strong data-q-total="ht">0,00 DT</strong></div><div class="q-total-row"><span>Total TVA remisé</span><strong data-q-total="tax">0,00 DT</strong></div><div class="q-total-row q-grand"><span>Net à payer</span><strong data-q-total="total">0,00 DT</strong></div><span data-q-total="net" hidden>0,00 DT</span></div></section><section class="q-panel"><div class="q-head">Commentaire interne non visible par le client</div><div class="q-comments"><textarea id="dv-note" placeholder="Commentaire interne"></textarea><div class="q-head">Commentaire visible par le client sur le PDF</div><textarea id="dv-pdf-comment" placeholder="Commentaire visible sur le PDF"></textarea></div><div class="q-actions"><button type="button" class="q-secondary" id="dv-cancel">ANNULER</button><button type="button" id="dv-save">ENREGISTRER LE DEVIS</button></div></section><div class="q-status" id="dv-status" role="status"></div></aside></div>`;
    renderLines(); renderTotals();
  }
  function selectClient(id) { const select = document.getElementById('dv-client'); if (!select) return false; select.value = String(id); return select.value === String(id); }
  function addService(id) {
    const service = services().find(item => String(item.id) === String(id)); if (!service) throw new Error('Prestation introuvable');
    const sessions = Number((/(\d+)\s*s[ée]ances?/i.exec(service.name) || [])[1]) || service.sessions || 1;
    state.items.push({ serviceId: service.id, category: serviceCategory(service), label: service.name, quantity: '1', discount: '0', discountMode: 'DT', sessions, unitPriceTtc: servicePrice(service) });
    renderLines(); renderTotals(); return state.items[state.items.length - 1];
  }
  function pdf(id) {
    const quote = state.quotes.find(item => String(item.id) === String(id)); if (!quote) throw new Error('Devis introuvable');
    const rows = quote.items.map(item => [item.label, String(item.quantity).replace('.', ','), money(item.discount_ttc), '19,00%', money(item.unit_price_ttc), money(Math.max(0, num(item.unit_price_ttc) * num(item.quantity) - num(item.discount_ttc)))]);
    const table = window.RelookingExport.matrix(['Prestation', 'Qté', 'Remise', 'TVA', 'TTC', 'TTC remisé'], rows, [160, 42, 75, 55, 85, 106]);
    table.title = 'Prestations';
    const gross = quote.items.reduce((sum, item) => sum + num(item.unit_price_ttc) * num(item.quantity), 0);
    table.totals = [['Total commande', money(gross)], ['Total remise', money(quote.discount_ttc)], ['Total HT remisé', money(quote.subtotal_ht)], ['Total TVA remisé', money(quote.tax_amount)], ['Net à payer', money(quote.total_ttc)]];
    window.RelookingExport.pdf({ title: 'DEVIS N° ' + quote.quote_number, file: 'Relooking_devis_' + quote.quote_number, kvs: [['Client', clientName(quote), false], ['Date', fr(quote.issued_at), false], ['Validité', '30 jours — jusqu’au ' + fr(quote.valid_until), false], ['Employé', quote.employee_name, true]], note: quote.pdf_comment || '', tables: [table] });
    return { number: quote.quote_number, commentPdf: quote.pdf_comment || '', internalExcluded: true };
  }
  async function save() {
    if (state.saving) return null;
    const clientId = Number(document.getElementById('dv-client')?.value), employeeName = document.getElementById('dv-employee')?.value || '', issuedAt = document.getElementById('dv-date')?.value;
    const status = document.getElementById('dv-status');
    if (!clientId || !employeeName || !state.items.length) { if (status) { status.dataset.error = '1'; status.textContent = 'Sélectionnez un client, un employé et ajoutez au moins une prestation.'; } throw new Error('quote_fields_required'); }
    state.saving = true; const button = document.getElementById('dv-save'); if (button) button.disabled = true;
    try {
      const t = totals();
      const payload = { clientId, employeeName, issuedAt, globalDiscountTtc: t.global, note: document.getElementById('dv-note').value, pdfComment: document.getElementById('dv-pdf-comment').value, items: state.items.map(item => ({ serviceId: item.serviceId, label: item.label, quantity: num(item.quantity), unitPriceTtc: num(item.unitPriceTtc), discountTtc: r2(lineDiscount(item)), sessions: Number(item.sessions) || 1 })) };
      const data = await window.api('/api/business/quotes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      state.selectedId = data.item.id; state.from = issuedAt; state.to = issuedAt; state.search = '';
      await loadList(); if (status) { delete status.dataset.error; status.textContent = 'Votre devis est enregistré'; }
      window.go('ld'); return data.item;
    } catch (error) { if (status) { status.dataset.error = '1'; status.textContent = 'Enregistrement du devis impossible : ' + error.message; } throw error; }
    finally { state.saving = false; if (button) button.disabled = false; }
  }
  form.addEventListener('input', event => {
    const input = event.target.closest('[data-q-line]'); if (input) { const item = state.items[Number(input.dataset.qLine)]; if (item) item[input.dataset.qField] = input.value; }
    renderTotals();
  });
  form.addEventListener('change', event => {
    if (event.target.id === 'dv-category') {
      const select = document.getElementById('dv-service'), category = event.target.value, options = services().filter(service => serviceCategory(service) === category);
      select.innerHTML = '<option value="">-- Sélectionner une prestation --</option>' + options.map(service => `<option value="${esc(service.id)}">${esc(service.name)} — ${money(servicePrice(service))}</option>`).join(''); select.disabled = !category;
    }
    if (event.target.matches('[data-q-line]')) { const input = event.target, item = state.items[Number(input.dataset.qLine)]; if (item) item[input.dataset.qField] = input.value; renderLines(); renderTotals(); }
  });
  form.addEventListener('click', event => {
    const del = event.target.closest('[data-q-delete]'); if (del) { state.items.splice(Number(del.dataset.qDelete), 1); renderLines(); renderTotals(); return; }
    if (event.target.closest('#dv-add')) { const id = document.getElementById('dv-service').value; if (id) addService(id); return; }
    if (event.target.closest('#dv-cancel')) { window.go('ld'); return; }
    if (event.target.closest('#dv-save')) save().catch(() => {});
  });
  list.addEventListener('submit', event => { if (event.target.id !== 'q-filters') return; event.preventDefault(); state.from = document.getElementById('q-from').value; state.to = document.getElementById('q-to').value; state.search = document.getElementById('q-search').value.trim(); state.selectedId = null; loadList().catch(() => {}); });
  list.addEventListener('click', event => {
    const pdfButton = event.target.closest('[data-q-pdf]'); if (pdfButton) { pdf(pdfButton.dataset.qPdf); return; }
    const detail = event.target.closest('[data-q-detail]'); if (detail) { state.selectedId = detail.dataset.qDetail; renderList(); return; }
    if (event.target.closest('[data-q-close-detail]')) { state.selectedId = null; renderList(); }
  });
  window.addEventListener('business-ready', () => { if (document.getElementById('v-dv')?.classList.contains('on')) renderForm(); });
  const previousGo = window.go;
  window.go = go = function (view) {
    const result = previousGo.apply(this, arguments);
    if (view === 'ld' || view === 'dv') { const links = document.querySelectorAll('nav a'); links.forEach((link, index) => link.classList.toggle('hl', index === 5)); links[0]?.classList.remove('on'); }
    if (view === 'ld') loadList().catch(() => {});
    if (view === 'dv') { const prepare = state.quotes.length ? Promise.resolve() : loadList().catch(() => {}); prepare.then(renderForm); }
    return result;
  };
  state.from = today(); state.to = today();
  renderList(); renderForm();
  window.RelookingQuotes = { state, loadList, renderList, renderForm, renderLines, renderTotals, totals, selectClient, addService, save, pdf, lineDiscount };
})();
