/* Planning : rattachement aux cures, numérotation chronologique et fiche synchronisée. */
(() => {
  'use strict';
  const cache = new Map();
  const pending = new Map();
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const canon = value => norm(value).replace(/^.*? - /, '').replace(/( - \[archive\])+/g, '').replace(/cure minceur \d+ tailles? /, 'cure minceur ').replace(/\b0+(?=\d)/g, '').replace(/ - \(\d\d:\d\d:\d\d\)$/, '');
  const cancelled = value => Boolean(window.RelookingPlanningStatus?.isCancelled(value)) || /annul|cancel/i.test(String(value || ''));
  const number = value => Number(value) || 0;
  const appointmentDate = row => String(row.starts_at || row.startsAt || `${row.date || ''} `).slice(0, 19).replace('T', ' ');
  const appointmentRef = row => String(row.source_ref || row.sourceRef || '');
  const metadata = row => {
    const match = String(row.notes || '').match(/^\[CRM_META\]\s*(\{.*\})/);
    if (!match) return {};
    try { return JSON.parse(match[1]); } catch { return {}; }
  };
  const invoiceRef = (row, meta) => String(row.invoice_number || row.facn || meta.facn || '').trim();
  const invoiceId = row => row.invoice_id || row.invoiceId || null;
  const itemMatches = (item, row, meta) => {
    if (meta.cureItemId) return String(meta.cureItemId) === String(item.id);
    const wanted = canon(meta.presta || row.service_name || row.presta || '');
    const bought = canon(item.label || '');
    return Boolean(wanted && bought && (bought.endsWith(wanted) || wanted.endsWith(bought)));
  };
  const isDone = row => {
    const status = norm(row.status);
    if (/pas venu|absent|no show/.test(status)) return false;
    if (/present|offert/.test(status)) return true;
    const when = new Date(appointmentDate(row).replace(' ', 'T'));
    return !Number.isNaN(when.getTime()) && when < new Date();
  };

  function analyze(history) {
    const appointments = Array.isArray(history?.appointments) ? history.appointments : [];
    const cures = [];
    const byAppointment = new Map();
    (history?.invoices || []).forEach(invoice => {
      if (['draft', 'cancelled'].includes(norm(invoice.status))) return;
      const items = (invoice.items || []).filter(item => number(item.sessions_count ?? item.sessions) * Math.max(1, number(item.quantity)) > 1);
      items.forEach(item => {
        const total = Math.round(number(item.sessions_count ?? item.sessions) * Math.max(1, number(item.quantity)));
        const linked = appointments.filter(row => {
          if (cancelled(row.status)) return false;
          const meta = metadata(row);
          const sameInvoice = (invoiceId(row) && String(invoiceId(row)) === String(invoice.id)) || (invoiceRef(row, meta) && invoiceRef(row, meta) === String(invoice.invoice_number));
          if (!sameInvoice) return false;
          return itemMatches(item, row, meta) || items.length === 1;
        }).sort((a, b) => appointmentDate(a).localeCompare(appointmentDate(b)) || Number(a.id) - Number(b.id));
        const done = linked.filter(isDone).length;
        const planned = linked.length - done;
        const cure = {
          invoiceId: invoice.id, invoiceNumber: String(invoice.invoice_number), itemId: item.id,
          label: item.label, total, done, planned, remaining: Math.max(0, total - done - planned),
          completed: done >= total, appointmentIds: linked.map(row => row.id)
        };
        linked.forEach((row, index) => {
          const sequence = index + 1;
          const value = { cure, sequence: sequence <= total ? sequence : null, total, completed: done >= total, overflow: sequence > total };
          byAppointment.set(String(row.id), value);
          const ref = appointmentRef(row); if (ref) byAppointment.set(ref, value);
        });
        cures.push(cure);
      });
    });
    return { history, cures, active: cures.filter(cure => !cure.completed), byAppointment, generatedAt: Date.now() };
  }

  async function load(clientId, force = false) {
    if (!clientId) return analyze({});
    const key = String(clientId);
    if (!force && cache.has(key)) return cache.get(key);
    if (!force && pending.has(key)) return pending.get(key);
    const request = window.api(`/api/business/clients/${encodeURIComponent(clientId)}/history`).then(history => {
      const model = analyze(history);
      cache.set(key, model);
      pending.delete(key);
      return model;
    }).catch(error => { pending.delete(key); throw error; });
    pending.set(key, request);
    return request;
  }

  function apply(model, notify = true) {
    const business = window.RelookingBusiness;
    if (!business || !model) return;
    const clientId = model.history?.client?.id;
    business.state.appointments.forEach(row => {
      if (clientId && String(row.clientId) !== String(clientId)) return;
      const value = model.byAppointment.get(String(row.serverId)) || model.byAppointment.get(String(row.sourceRef));
      row.cureItemId = value?.cure.itemId || null;
      row.sessionIndex = value?.sequence ?? null;
      row.sessionTotal = value?.total ?? null;
      row.cureCompleted = value?.completed || false;
      row.cureOverflow = value?.overflow || false;
    });
    if (notify) window.dispatchEvent(new CustomEvent('business-planning', { detail: business.state.appointments }));
  }

  async function warm(rows) {
    const ids = [...new Set((rows || []).map(row => row.clientId).filter(id => id && !cache.has(String(id))))];
    if (!ids.length || !window.RelookingBusiness) return;
    try {
      const models = await Promise.all(ids.map(id => load(id)));
      models.forEach(model => apply(model, false));
      window.dispatchEvent(new CustomEvent('business-planning', { detail: window.RelookingBusiness.state.appointments }));
    } catch (error) { console.warn('Chargement des cures du planning incomplet', error); }
  }

  async function refreshClient(clientId) {
    if (!clientId) return null;
    const model = await load(clientId, true);
    apply(model);
    return model;
  }

  function picker(model) {
    const active = model?.active || [];
    const suggestions = model?.history?.clientSuggestions || [];
    const duplicates = suggestions.length ? `<div class="al-note" style="padding:9px;margin-top:8px">Doublons possibles — aucune fusion automatique :<br>${suggestions.map(x => `${esc(x.name)}${x.phone ? ` · ${esc(x.phone)}` : ''} (${esc(x.score)} %)`).join('<br>')}</div>` : '';
    const title = active.length > 1 ? '<div class="al-note" style="padding:9px;margin-bottom:8px"><b>Plusieurs cures sont en cours : choisissez celle à utiliser.</b></div>' : '';
    const rows = active.map(cure => `<div class="rpi"><b>${esc(cure.label)}</b><br>${cure.done} faite(s) · ${cure.planned} prévue(s) · ${cure.remaining} restante(s) · ${cure.done}/${cure.total}<br>Facture n° ${esc(cure.invoiceNumber)}<br><span class="rmb o" data-rm="usepk" data-ref="${esc(cure.invoiceNumber)}" data-lab="${esc(cure.label)}" data-cure-item="${esc(cure.itemId)}">Utiliser une séance de cette cure</span></div>`).join('');
    const finished = (model?.cures || []).filter(cure => cure.completed).map(cure => `<div class="rpi"><b>${esc(cure.label)}</b> — ${cure.total}/${cure.total} : <b>Cure terminée</b></div>`).join('');
    return `${title}${rows || '<div class="rpn">Pas de cure en cours pour ce client.</div>'}${finished}${duplicates}`;
  }

  function fiche(history) {
    const model = analyze(history);
    if (!model.cures.length) return '';
    const rows = model.cures.map(cure => `<tr><td>${esc(cure.invoiceNumber)}</td><td>${esc(cure.label)}</td><td>${cure.total}</td><td>${cure.done}</td><td>${cure.planned}</td><td>${cure.remaining}</td><td>${cure.completed ? '<b>Cure terminée</b>' : 'En cours'}</td></tr>`).join('');
    return `<section class="p" style="margin:12px 0 0"><div class="ph">Cures et séances — données synchronisées</div><div style="overflow:auto"><table class="dpt" style="width:100%;margin:0"><thead><tr><th>Facture</th><th>Cure</th><th>Total</th><th>Faites</th><th>Prévues</th><th>Restantes</th><th>Statut</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }

  function forAppointment(row) {
    if (!row || cancelled(row.status)) return null;
    for (const model of cache.values()) {
      const value = model.byAppointment.get(String(row.serverId || row.id)) || model.byAppointment.get(String(row.sourceRef));
      if (value) return value;
    }
    return null;
  }

  window.RelookingCures = {
    load, analyze, refreshClient, picker, fiche, forAppointment, warm,
    invalidate(clientId) { if (clientId) { cache.delete(String(clientId)); pending.delete(String(clientId)); } else { cache.clear(); pending.clear(); } },
    matchingActive(model, presta) {
      return (model?.active || []).filter(cure => {
        const wanted = canon(presta), bought = canon(cure.label);
        return wanted && bought && (bought.endsWith(wanted) || wanted.endsWith(bought));
      });
    }
  };
  window.addEventListener('business-sync-refresh', event => {
    if (event.detail?.resources?.some(key => ['clients', 'appointments', 'invoices'].includes(key))) cache.clear();
  });
})();
