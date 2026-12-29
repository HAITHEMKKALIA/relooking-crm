/* Relooking CRM — couche métier serveur, sans doublon local de référence. */
(function () {
  'use strict';

  const META = '[CRM_META]';
  const state = { clients: [], services: [], appointments: [], appointmentRecords: [], expenses: [], followups: {} };
  const clientByName = new Map();
  const serviceByName = new Map();
  let bootPromise = null;
  let lastBoot = 0;

  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const norm = value => String(value || '').trim().toLocaleLowerCase();
  const clientName = client => `${client?.last_name || ''} ${client?.first_name || ''}`.trim();
  const jsonBody = body => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const localRead = (key, fallback) => { try { const value = JSON.parse(localStorage.getItem(key) || 'null'); return value == null ? fallback : value; } catch { return fallback; } };
  const localRemove = key => { try { localStorage.removeItem(key); } catch {} };
  const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));
  const isCancelled = status => Boolean(window.RelookingPlanningStatus?.isCancelled(status));
  const api = (url, options) => {
    if (typeof window.api !== 'function') throw new Error('Le service de session n’est pas encore disponible.');
    return window.api(url, options).catch(error => {
      const messages = {
        managed_database_required: 'aucune base de données connectée (DATABASE_URL) : rien n’est enregistré',
        authentication_required: 'session expirée, reconnectez-vous',
        permission_denied: 'droit insuffisant pour cette opération',
        invoice_number_taken: 'ce numéro de facture existe déjà sur le serveur, actualisez la page puis ressaisissez'
      };
      if (messages[error.message]) error.message = messages[error.message];
      throw error;
    });
  };

  function dateParts(value) {
    const text = String(value || '');
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
    if (match) return { date: `${match[1]}-${match[2]}-${match[3]}`, minutes: Number(match[4]) * 60 + Number(match[5]) };
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return { date: '', minutes: 0 };
    const pad = number => String(number).padStart(2, '0');
    return { date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, minutes: date.getHours() * 60 + date.getMinutes() };
  }

  function clock(minutes) {
    return `${String(Math.floor(Number(minutes || 0) / 60)).padStart(2, '0')}:${String(Number(minutes || 0) % 60).padStart(2, '0')}:00`;
  }

  function encodeNotes(rec) {
    const metadata = { client: rec.client || '', type: rec.type, pt: rec.pt || '', presta: rec.presta || '', fac: rec.fac || 'Non', facn: rec.facn || '', ent: Boolean(rec.ent), mail: rec.mail || 'Non' };
    if (rec.movedFrom) metadata.movedFrom = rec.movedFrom;
    if (rec.movedTo) metadata.movedTo = rec.movedTo;
    return `${META}${JSON.stringify(metadata)}${rec.info ? `\n${rec.info}` : ''}`;
  }

  function decodeNotes(row) {
    const notes = String(row.notes || '');
    if (!notes.startsWith(META)) return { metadata: {}, info: notes };
    const end = notes.indexOf('\n');
    try {
      const metadata = JSON.parse(notes.slice(META.length, end < 0 ? notes.length : end));
      return { metadata, info: end < 0 ? '' : notes.slice(end + 1) };
    } catch { return { metadata: {}, info: notes }; }
  }

  function mapAppointment(row) {
    const start = dateParts(row.starts_at);
    const end = dateParts(row.ends_at);
    const decoded = decodeNotes(row);
    const metadata = decoded.metadata;
    const sourceRef = String(row.source_ref || '');
    const localId = sourceRef.startsWith('LOCAL:') ? sourceRef.slice(6) : '';
    return {
      id: localId || `srv-${row.id}`,
      serverId: row.id,
      sourceRef,
      clientId: row.client_id || null,
      date: start.date,
      cab: row.room || '',
      type: metadata.type || 'Rendez-vous',
      client: clientName(row) || metadata.client || '',
      presta: row.service_name || metadata.presta || '',
      pt: metadata.pt || '',
      fac: row.invoice_id || row.invoice_number || metadata.facn || metadata.fac === 'Oui' ? 'Oui' : 'Non',
      facn: row.invoice_number || metadata.facn || '',
      emp: row.employee_name || '',
      start: start.minutes,
      dur: Math.max(1, end.minutes - start.minutes || Number(row.duration_minutes) || 60),
      ent: Boolean(metadata.ent),
      mail: metadata.mail || 'Non',
      info: decoded.info || '',
      status: row.status || 'planned',
      officialEventId: row.official_event_id || null,
      officialInvoiceUid: row.official_invoice_uid || null,
      invoiceId: row.invoice_id || null,
      invoiceNumber: row.invoice_number || metadata.facn || '',
      invoiceTotalTtc: row.invoice_total_ttc == null ? null : Number(row.invoice_total_ttc),
      invoicePaidTtc: row.invoice_paid_ttc == null ? null : Number(row.invoice_paid_ttc),
      invoiceStatus: row.invoice_status || '',
      advanceRemainingTtc: Number(row.client_advance_remaining_ttc) || 0,
      planningPaymentState: row.planning_payment_state || '',
      sessionIndex: row.session_index,
      sessionTotal: row.session_total,
      movedFrom: metadata.movedFrom || '',
      movedTo: metadata.movedTo || null
    };
  }

  // Les écrans Trésorerie et Dépenses n'emploient pas les mêmes libellés : on ramène tout au vocabulaire de l'écran Dépenses.
  const FRONT_MODES = ['Espèce', 'Chèque', 'TPE', 'Virement'];
  function frontMode(value) {
    const text = norm(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (!text) return 'Espèce';
    if (text.startsWith('esp')) return 'Espèce';
    if (text.includes('cheque')) return 'Chèque';
    if (text.includes('virement')) return 'Virement';
    if (text === 'tpe' || text.includes('carte') || text.includes('bancaire')) return 'TPE';
    return FRONT_MODES.includes(value) ? value : 'Espèce';
  }

  function mapExpense(row) {
    const sourceRef = String(row.source_ref || '');
    return {
      id: String(row.id),
      serverId: row.id,
      legacyId: sourceRef.startsWith('legacy-expense:') ? sourceRef.slice(15) : '',
      sourceRef,
      d: dateParts(`${String(row.expense_date).slice(0, 10)}T00:00`).date || String(row.expense_date).slice(0, 10),
      cat: row.category || '',
      lib: row.label || '',
      amt: Number(row.amount_ttc) || 0,
      mode: frontMode(row.payment_method),
      ben: row.beneficiary || '',
      note: row.note || '',
      ts: Date.parse(row.updated_at || row.created_at || '') || Date.now()
    };
  }

  function expenseBody(rec) {
    const sourceRef = rec.sourceRef || (rec.id && !rec.serverId ? `legacy-expense:${rec.id}` : null);
    return { sourceRef, date: rec.d, category: rec.cat, label: rec.lib, amountTtc: rec.amt, paymentMethod: rec.mode, beneficiary: rec.ben, note: rec.note };
  }

  function addClient(client) {
    if (!client) return client;
    state.clients.push(client);
    clientByName.set(norm(clientName(client)), client);
    return client;
  }

  async function loadClients() {
    const loaded = [];
    let offset = 0;
    for (let page = 0; page < 30; page += 1) {
      const data = await api(`/api/business/clients?limit=100&offset=${offset}`);
      const items = Array.isArray(data.items) ? data.items : [];
      loaded.push(...items);
      if (items.length < 100) break;
      offset += items.length;
    }
    state.clients = [];
    clientByName.clear();
    loaded.forEach(addClient);
    const names = state.clients.map(clientName).filter(Boolean).sort((a, b) => a.localeCompare(b));
    window.BUSINESS_CLIENT_NAMES = names;
    window.BUSINESS_CLIENT_BY_NAME = clientByName;
    emit('business-clients', { items: state.clients, names });
  }

  async function loadServices() {
    const data = await api('/api/business/services');
    state.services = Array.isArray(data.items) ? data.items : [];
    serviceByName.clear();
    state.services.forEach(service => serviceByName.set(norm(service.name), service));
  }

  async function loadAppointments() {
    const data = await api('/api/business/appointments');
    // Les anciens rendez-vous (RDV:n) sont déjà dessinés par la page ; une fois déplacés ou annulés, on suit le serveur.
    const legacy = row => String(row.source_ref || '').startsWith('RDV:');
    const moved = row => String(row.notes || '').startsWith(META);
    const rows = data.items || [];
    const cancelled = row => isCancelled(row.status);
    state.appointmentRecords = rows;
    window.RB_HIDDEN = new Set(rows.filter(row => legacy(row) && (moved(row) || cancelled(row))).map(row => row.source_ref));
    window.RB_STATUS = Object.fromEntries(rows.map(row => [row.source_ref, row.status]));
    state.appointments = rows
      .filter(row => (!legacy(row) || moved(row) || cancelled(row)))
      .map(mapAppointment);
    emit('business-planning', state.appointments);
  }

  async function loadExpenses() {
    const data = await api('/api/business/expenses');
    state.expenses = (data.items || []).map(mapExpense);
    emit('business-expenses', state.expenses);
  }

  async function loadFollowups() {
    const data = await api('/api/business/follow-ups');
    const followups = {};
    (data.items || []).forEach(row => { followups[row.row_key] = row.payload || {}; });
    state.followups = followups;
    emit('business-followups', followups);
  }

  async function createClient(input) {
    const body = {
      kind: 'Client', civility: input.civ, lastName: String(input.nom || '').toUpperCase(), firstName: input.prenom,
      email: input.mail, phone: input.tel, origin: input.prov, address: input.adr, postalCode: input.cp,
      city: input.ville, country: input.pays, notes: input.com, birthDate: input.ann,
      reliability: input.reliability, vaccination: input.vaccination
    };
    try {
      const client = await api('/api/business/clients', { method: 'POST', ...jsonBody(body) });
      await loadClients();
      return clientByName.get(norm(clientName(client))) || client;
    } catch (error) {
      if (error.status !== 409) throw error;
      await loadClients();
      const existing = clientByName.get(norm(`${body.lastName} ${body.firstName}`));
      if (existing) return existing;
      throw error;
    }
  }

  async function updateClient(id) {
    const current = state.clients.find(item => String(item.id) === String(id || ''));
    if (!current) { window.alert('Client introuvable. Actualisez la liste puis réessayez.'); return false; }
    const lastName = readClientField('#v-cfi [data-client-field="lastName"]').trim();
    const firstName = readClientField('#v-cfi [data-client-field="firstName"]').trim();
    if (!lastName || !firstName) { window.alert('Le nom et le prénom sont obligatoires.'); return false; }
    const body = {
      kind: current.kind, civility: current.civility, lastName, firstName,
      email: current.email, phone: current.phone, origin: current.origin,
      address: current.address, postalCode: current.postal_code, city: current.city,
      country: current.country, notes: current.notes, birthDate: current.birth_date,
      reliability: current.reliability, vaccination: current.vaccination
    };
    const button = document.querySelector('[data-client-save]');
    button?.setAttribute('aria-busy', 'true');
    try {
      const updated = await api(`/api/business/clients/${encodeURIComponent(current.id)}`, { method: 'PUT', ...jsonBody(body) });
      window.RELOOKING_CURRENT_CLIENT_ID = String(updated.id);
      await loadClients();
      const history = await api(`/api/business/clients/${encodeURIComponent(updated.id)}/history`);
      renderHistory(history);
      window.RelookingClientOfficial?.render(history);
      window.FXR?.toast('Client enregistré');
      emit('business-client-updated', { client: updated });
      return updated;
    } catch (error) {
      window.alert('Modification impossible : ' + (error.message || 'erreur serveur'));
      return false;
    } finally { button?.removeAttribute('aria-busy'); }
  }

  async function saveAppointment(rec, was) {
    const client = clientByName.get(norm(rec.client));
    if (rec.type === 'Rendez-vous' && !client) throw new Error('Client introuvable dans la base serveur. Actualisez puis réessayez.');
    const start = `${rec.date} ${clock(rec.start)}`;
    const end = `${rec.date} ${clock(Number(rec.start) + Number(rec.dur || 60))}`;
    const body = {
      sourceRef: rec.sourceRef || `LOCAL:${rec.id}`,
      clientId: client?.id || null,
      serviceId: serviceByName.get(norm(rec.presta))?.id || null,
      employeeName: rec.emp,
      startsAt: start,
      endsAt: end,
      status: rec.status || 'planned',
      room: rec.cab,
      notes: encodeNotes(rec)
    };
    const options = { method: was && rec.serverId ? 'PUT' : 'POST', ...jsonBody(body) };
    const url = was && rec.serverId ? `/api/business/appointments/${encodeURIComponent(rec.serverId)}` : '/api/business/appointments';
    const saved = await api(url, options);
    // Relecture serveur : montants, avance et état € immédiatement à jour après Oui/Non ou règlement.
    await loadAppointments();
    const refreshed = state.appointments.find(item => String(item.serverId) === String(saved.id));
    return refreshed || { ...rec, serverId: saved.id, sourceRef: saved.source_ref || body.sourceRef };
  }

  function appointmentForLegacy(sourceRef) {
    const row = state.appointmentRecords.find(item => item.source_ref === sourceRef);
    return row ? mapAppointment(row) : null;
  }

  function appointmentForCard(card) {
    const sourceRef = String(card?.dataset?.src || '');
    if (sourceRef) return appointmentForLegacy(sourceRef);
    const id = String(card?.dataset?.id || '');
    if (!id) return null;
    return state.appointments.find(item => String(item.id) === id || String(item.serverId || '') === id || item.sourceRef === id || item.sourceRef === `LOCAL:${id}`) || null;
  }

  async function linkAppointmentInvoice(rec, invoiceNumber) {
    const ref = String(invoiceNumber || '').trim();
    if (!rec || !ref) throw new Error('Rendez-vous ou numéro de facture manquant.');
    const latest = state.appointments.find(item =>
      (rec.serverId && String(item.serverId) === String(rec.serverId)) ||
      (rec.sourceRef && item.sourceRef === rec.sourceRef) || String(item.id) === String(rec.id)
    ) || rec;
    return saveAppointment({ ...latest, fac: 'Oui', facn: ref }, true);
  }

  async function deleteAppointment(rec) {
    if (!rec?.serverId) throw new Error('Ce rendez-vous n’est pas encore synchronisé avec le serveur.');
    await api(`/api/business/appointments/${encodeURIComponent(rec.serverId)}`, { method: 'DELETE' });
    await loadAppointments();
  }

  async function findLegacy(card) {
    const data = await api('/api/business/appointments');
    const row = (data.items || []).find(item => item.source_ref === card.ref);
    const expectedName = norm(card.nom);
    const nameMatches = !expectedName || [norm(row?.last_name), norm(clientName(row))].includes(expectedName);
    if (!row || dateParts(row.starts_at).date !== card.date || (row.last_name && !nameMatches)) {
      throw new Error('ce rendez-vous est introuvable sur le serveur');
    }
    return row;
  }

  async function cancelLegacy(card) {
    const row = await findLegacy(card);
    await api(`/api/business/appointments/${encodeURIComponent(row.id)}`, { method: 'DELETE' });
    await loadAppointments();
  }

  async function moveLegacy(card, to) {
    const row = await findLegacy(card);
    const original = mapAppointment(row);
    const start = dateParts(row.starts_at), end = dateParts(row.ends_at);
    const newSourceRef = `LOCAL:MOVE:${row.id}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`.slice(0, 80);
    const movedTo = { date: to.date, start: Number(to.start), dur: Number(to.dur), cab: to.cab, sourceRef: newSourceRef };
    const originalBody = {
      clientId: row.client_id, serviceId: row.service_id, employeeName: row.employee_name,
      startsAt: `${start.date} ${clock(start.minutes)}`, endsAt: `${end.date} ${clock(end.minutes)}`,
      status: 'cancelled', room: row.room,
      notes: encodeNotes({ ...original, status: 'cancelled', movedTo })
    };
    // L'original est conservé à sa date avec le statut Annulé ; le nouveau RDV reçoit une référence distincte.
    await api(`/api/business/appointments/${encodeURIComponent(row.id)}`, { method: 'PUT', ...jsonBody(originalBody) });
    let created;
    try {
      created = await api('/api/business/appointments', { method: 'POST', ...jsonBody({
        sourceRef: newSourceRef, clientId: row.client_id, serviceId: row.service_id,
        employeeName: row.employee_name, startsAt: `${to.date} ${clock(to.start)}`,
        endsAt: `${to.date} ${clock(Number(to.start) + Number(to.dur))}`, status: 'planned', room: to.cab,
        notes: encodeNotes({ ...original, status: 'planned', movedFrom: original.sourceRef, movedTo: null })
      }) });
    } catch (error) {
      // Restauration si la copie n'a pas pu être créée : aucun déplacement partiel ne doit être visible.
      try {
        await api(`/api/business/appointments/${encodeURIComponent(row.id)}`, { method: 'PUT', ...jsonBody({
          clientId: row.client_id, serviceId: row.service_id, employeeName: row.employee_name,
          startsAt: `${start.date} ${clock(start.minutes)}`, endsAt: `${end.date} ${clock(end.minutes)}`,
          status: row.status, room: row.room, notes: row.notes
        }) });
      } catch {}
      throw error;
    }
    await loadAppointments();
    return state.appointments.find(item => String(item.serverId) === String(created.id)) || mapAppointment(created);
  }

  async function statusLegacy(card, status) {
    const row = await findLegacy(card);
    const start = dateParts(row.starts_at), end = dateParts(row.ends_at);
    const body = {
      clientId: row.client_id, serviceId: row.service_id, employeeName: row.employee_name, status,
      startsAt: `${start.date} ${clock(start.minutes)}`, endsAt: `${end.date} ${clock(end.minutes)}`, room: row.room, notes: row.notes
    };
    await api(`/api/business/appointments/${encodeURIComponent(row.id)}`, { method: 'PUT', ...jsonBody(body) });
    await loadAppointments();
  }

  async function saveExpense(rec) {
    const editing = Boolean(rec.serverId);
    const url = editing ? `/api/business/expenses/${encodeURIComponent(rec.serverId)}` : '/api/business/expenses';
    const saved = await api(url, { method: editing ? 'PUT' : 'POST', ...jsonBody(expenseBody(rec)) });
    return mapExpense(saved);
  }

  async function deleteExpense(rec) {
    if (!rec?.serverId) throw new Error('Cette dépense n’est pas synchronisée avec le serveur.');
    await api(`/api/business/expenses/${encodeURIComponent(rec.serverId)}`, { method: 'DELETE' });
  }

  function notifyClientDelete(message, isError) {
    if (window.FXR?.toast) window.FXR.toast(message, isError ? 1 : 0);
    else if (isError) window.alert(message);
  }

  async function deleteClient(clientOrId, options = {}) {
    const id = typeof clientOrId === 'object' ? clientOrId?.id : clientOrId;
    const client = state.clients.find(item => String(item.id) === String(id || '')) || (typeof clientOrId === 'object' ? clientOrId : null);
    if (!client?.id) {
      notifyClientDelete('Ce client n’est pas synchronisé avec le serveur. Actualisez la liste puis réessayez.', true);
      return false;
    }
    const name = clientName(client) || 'ce client';
    if (!window.confirm(`Supprimer la fiche de ${name} ?\n\nLa fiche ne sera plus visible. Son historique métier est conservé.`)) return false;
    const button = document.querySelector('[data-client-delete]');
    button?.setAttribute('aria-busy', 'true');
    try {
      await api(`/api/business/clients/${encodeURIComponent(client.id)}`, { method: 'DELETE' });
      window.RELOOKING_CURRENT_CLIENT_ID = '';
      window.RELOOKING_CURRENT_CLIENT_UID = '';
      document.getElementById('hsolde')?.remove();
      await loadClients();
      emit('business-client-deleted', { client, legacyIndex: options.legacyIndex ?? '' });
      if (typeof window.go === 'function') window.go('cli');
      notifyClientDelete(`La fiche de ${name} a été supprimée.`, false);
      return true;
    } catch (error) {
      const messages = {
        client_not_found: 'Cette fiche a déjà été supprimée ou est introuvable.',
        client_delete_failed: 'Le serveur n’a pas pu supprimer cette fiche. Réessayez.'
      };
      notifyClientDelete(messages[error.message] || `Suppression impossible : ${error.message || 'erreur serveur'}`, true);
      return false;
    } finally {
      button?.removeAttribute('aria-busy');
    }
  }

  async function saveFollowup(rowKey, payload, clientId) {
    await api(`/api/business/follow-ups/${encodeURIComponent(rowKey)}`, { method: 'PUT', ...jsonBody({ payload, clientId: clientId || null }) });
    state.followups[rowKey] = payload;
    emit('business-followups', state.followups);
    return payload;
  }

  // Écran Factures -> serveur : crée/met à jour la facture et enregistre les encaissements nouveaux dans le journal de trésorerie.
  const toNumber = value => Number(String(value == null ? '' : value).replace(/\s/g, '').replace(',', '.')) || 0;
  async function syncInvoice(invoice, totals) {
    const items = (invoice.items || []).map(item => {
      const quantity = toNumber(item.qte) || 1, unit = toNumber(item.ttc), discountPct = toNumber(item.rem);
      const unchanged = item.officialTotalTtc != null && Math.abs(unit - toNumber(item.officialGrossUnitTtc)) < 0.000001 && Math.abs(discountPct - toNumber(item.officialDiscountPercent)) < 0.000001;
      const discountTtc = unchanged ? toNumber(item.officialDiscountTtc) : Math.round(unit * quantity * discountPct) / 100;
      const taxRate = item.officialTaxRate == null ? 19 : toNumber(item.officialTaxRate);
      return {
        label: item.lib, quantity, unitPriceTtc: unit, discountTtc, taxRate,
        sessions: Math.max(0, toNumber(item.sea) || 1),
        discountText: unchanged ? item.officialDiscountText : (discountPct ? String(discountPct).replace('.', ',') + '%' : '-'),
        unitPriceHt: unchanged ? toNumber(item.officialUnitHt) : Math.round((unit / (1 + taxRate / 100)) * 1000) / 1000,
        lineTotalTtc: unchanged ? toNumber(item.officialTotalTtc) : Math.max(0, Math.round((unit * quantity - discountTtc) * 1000) / 1000)
      };
    });
    const stamp = Math.max(0, toNumber(invoice.stamp));
    if (stamp) items.push({ label: 'Droit de timbre', quantity: 1, unitPriceTtc: stamp, discountTtc: 0, taxRate: 0 });
    const body = {
      isNew: Boolean(invoice.isNew),
      issuedAt: invoice.create, employeeName: invoice.emp,
      clientId: invoice.clientId || null,
      client: { lastName: invoice.nom, firstName: invoice.prenom, phone: invoice.tel },
      items, stampTtc: stamp, subtotalHt: totals.ht, taxAmount: totals.tva,
      totalTtc: totals.net, paidTtc: toNumber(invoice.paid), method: invoice.pay, note: invoice.comment || '',
      pdfComment: invoice.commentPdf || '', justification: invoice.justification || ''
    };
    const result = await api(`/api/business/invoices/by-number/${encodeURIComponent(invoice.ref)}`, { method: 'PUT', ...jsonBody(body) });
    const user = window.RELOOKING_USER || {};
    if (user.role === 'admin' || user.permissions?.planning) {
      try { await loadAppointments(); }
      catch (error) { console.warn('Actualisation du planning après règlement impossible', error); }
    }
    return result;
  }

  async function createCredit(invoiceId, payload) {
    return api(`/api/business/invoices/${encodeURIComponent(invoiceId)}/credits`, { method: 'POST', ...jsonBody(payload) });
  }

  async function loadResult(from, to) {
    return api(`/api/business/stats/result?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  }

  async function migrateNewClients() {
    const items = localRead('relooking_newclients_v1', []);
    if (!Array.isArray(items) || !items.length) { localRemove('relooking_newclients_v1'); return; }
    for (const item of items) {
      const fullName = `${String(item.nom || '').toUpperCase()} ${item.prenom || ''}`.trim();
      if (!clientByName.has(norm(fullName))) await createClient(item);
    }
    localRemove('relooking_newclients_v1');
  }

  async function migratePlanning() {
    const items = localRead('relooking_rdv_v1', []);
    if (!Array.isArray(items) || !items.length) { localRemove('relooking_rdv_v1'); return; }
    const known = new Set(state.appointments.map(item => item.sourceRef));
    for (const item of items) {
      if (!item?.id || known.has(`LOCAL:${item.id}`)) continue;
      await saveAppointment(item, false);
      known.add(`LOCAL:${item.id}`);
    }
    localRemove('relooking_rdv_v1');
    localRemove('relooking_business_links_v1');
  }

  async function migrateExpenses() {
    const items = localRead('relooking_depenses_v1', []);
    if (!Array.isArray(items) || !items.length) { localRemove('relooking_depenses_v1'); return; }
    const legacyIds = new Set(state.expenses.map(item => item.legacyId));
    for (const item of items) {
      if (legacyIds.has(String(item.id))) continue;
      await saveExpense(item);
      legacyIds.add(String(item.id));
    }
    localRemove('relooking_depenses_v1');
  }

  async function migrateFollowups() {
    const items = localRead('relooking_pm_v1', {});
    if (!items || typeof items !== 'object' || Array.isArray(items) || !Object.keys(items).length) { localRemove('relooking_pm_v1'); return; }
    for (const [rowKey, payload] of Object.entries(items)) {
      if (!state.followups[rowKey]) await saveFollowup(rowKey, payload);
    }
    localRemove('relooking_pm_v1');
  }

  async function migrateStep(name, migrate, reload) {
    try { await migrate(); await reload(); }
    catch (error) {
      console.warn(`Migration locale interrompue: ${name}`, error);
      emit('business-warning', `Certaines données locales « ${name} » n’ont pas été migrées. Elles sont conservées pour une nouvelle tentative.`);
      try { await reload(); } catch {}
    }
  }

  async function boot(force) {
    if (!window.RELOOKING_USER) return;
    if (bootPromise) return bootPromise;
    if (!force && Date.now() - lastBoot < 15000) return;
    bootPromise = (async () => {
      const user = window.RELOOKING_USER || {};
      const can = permission => user.role === 'admin' || Boolean(user.permissions?.[permission]);
      await loadClients();
      await loadServices();
      const loading = [];
      if (can('planning')) loading.push(loadAppointments()); else emit('business-planning', []);
      if (can('billing')) loading.push(loadExpenses()); else emit('business-expenses', []);
      if (can('charts')) loading.push(loadFollowups()); else emit('business-followups', {});
      await Promise.all(loading);
      if (can('planning')) {
        await migrateStep('nouveaux clients', migrateNewClients, loadClients);
        await migrateStep('planning', migratePlanning, loadAppointments);
      }
      if (can('billing')) await migrateStep('dépenses', migrateExpenses, loadExpenses);
      if (can('charts')) await migrateStep('fiches de suivi', migrateFollowups, loadFollowups);
      lastBoot = Date.now();
      emit('business-ready', { at: lastBoot });
    })().catch(error => {
      console.error('Chargement métier impossible', error);
      emit('business-error', error.message || 'API métier indisponible');
      throw error;
    }).finally(() => { bootPromise = null; });
    return bootPromise;
  }

  function money(value) {
    return `${(Number(value) || 0).toFixed(2).replace('.', ',')} DT`;
  }

  function moneyExact(value) {
    return `${(Number(value) || 0).toLocaleString('fr-FR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} DT`;
  }

  function renderHistory(history) {
    // La nouvelle fiche garde ses tableaux ; solde, suggestions et saisies serveur s'affichent dans un bloc à part.
    const fiche = window.RelookingFiche?.fiche();
    const invoiceHost = fiche ? serverBox() : document.getElementById('hfac');
    const appointmentHost = fiche ? null : document.getElementById('hrdv');
    if (invoiceHost) {
      const b = history.balance || { receipts: 0, invoiced: 0, balance: 0, unvaluedSessions: 0 };
      const balanceLabel = b.balance > 0.0005 ? 'Reste à imputer' : (b.balance < -0.0005 ? 'Reste à payer' : 'Solde équilibré');
      const statusColor = b.balance > 0.0005 ? '#7fd36a' : (b.balance < -0.0005 ? '#e88a8a' : '#ddd');
      const suggestions = history.matchSuggestions || [];
      const clientSuggestions = history.clientSuggestions || [];
      const clientSuggestionHtml = clientSuggestions.length ? `<div class="al-note" style="height:auto;display:block;padding:10px 12px;margin-top:10px;line-height:20px">Fiches clientes pouvant se ressembler — à vérifier avant toute consolidation (aucune fusion automatique) :<br>${clientSuggestions.map(x => `${esc(x.name)}${x.phone ? ` · ${esc(x.phone)}` : ''} (${x.score} % de ressemblance)`).join('<br>')}</div>` : '';
      const suggestionHtml = suggestions.length ? `<div class="al-note" style="height:auto;display:block;padding:10px 12px;margin-top:10px;line-height:20px">Encaissements sans fiche liée — rapprochements possibles à vérifier (aucune attribution automatique) :<br>${suggestions.slice(0, 8).map(x => `« ${esc(x.label)} » · ${moneyExact(x.amount)} · candidate ${esc(x.candidate.name)} (${x.candidate.score} %)`).join('<br>')}</div>` : '';
      invoiceHost.innerHTML = `<section class="p" style="margin:22px 0 0"><div class="ph">Situation financière — calculée depuis la trésorerie et les factures serveur</div><div class="sr"><span>Encaissements réels (règlements + avances)</span><b>${moneyExact(b.receipts)}</b></div><div class="sr b"><span>Factures émises / validées</span><b>${moneyExact(b.invoiced)}</b></div><div class="sr"><span style="color:${statusColor}">${balanceLabel}</span><b style="color:${statusColor}">${moneyExact(Math.abs(Number(b.balance)||0))}</b></div><div class="al-note" style="height:auto;display:block;padding:10px 12px;line-height:20px">Les séances marquées « Présent » ne sont pas soustraites : leur tarif historique manque et leur rattachement aux factures n’est pas fiable. ${Number(b.unvaluedSessions)||0} séance(s) restent à valoriser ou rapprocher. Les factures brouillon/annulées et les encaissements annulés sont exclus. Une avance appliquée à une facture n’est pas un nouvel encaissement.</div>${clientSuggestionHtml}${suggestionHtml}</section>`;
      const rows = history.invoices.map(invoice => {
        const articles = invoice.items.map(item => `${esc(item.label)} (x${esc(item.quantity)})`).join('<br>') || '—';
        const payments = invoice.payments.map(payment => `${esc(dateParts(payment.paid_at).date)} · ${esc(payment.method)} · ${money(payment.amount_ttc)} · ${esc(payment.created_by || '')}`).join('<br>') || 'Aucun paiement';
        return `<tr><td>${esc(String(invoice.issued_at).slice(0, 10))}</td><td>${esc(invoice.employee_name || invoice.created_by || '')}</td><td>${esc(invoice.invoice_number)}</td><td>${articles}</td><td>${money(invoice.total_ttc)}</td><td>${payments}</td></tr>`;
      }).join('');
      invoiceHost.innerHTML += `<section class="p" style="margin:12px 0 0"><div class="ph">Historique des factures et paiements — source serveur</div><div style="overflow:auto"><table class="dpt" style="width:100%;margin:0"><thead><tr><th>Date</th><th>Employé</th><th>Facture</th><th>Prestations</th><th>Total</th><th>Paiements</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="e">Aucune facture pour ce client</td></tr>'}</tbody></table></div></section>`;
    }
    if (appointmentHost) {
      const rows = history.appointments.map(item => {
        const start = dateParts(item.starts_at);
        return `<tr><td>${esc(start.date)}</td><td>${esc(clock(start.minutes).slice(0, 5))}</td><td>${esc(item.employee_name || item.created_by || '')}</td><td>${esc(item.service_name || '—')}</td><td>${esc(item.sessions || '—')}</td><td>${esc(item.room || '—')}</td><td>${esc(item.status)}</td></tr>`;
      }).join('');
      appointmentHost.innerHTML = `<section class="p" style="margin:22px 0 0"><div class="ph">Historique des rendez-vous réalisés et planifiés — source serveur</div><div style="overflow:auto"><table class="dpt" style="width:100%;margin:0"><thead><tr><th>Date</th><th>Heure</th><th>Employé</th><th>Prestation</th><th>Séances</th><th>Cabine</th><th>Statut</th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="e">Aucun rendez-vous pour ce client</td></tr>'}</tbody></table></div></section>`;
    }
  }

  function readClientField(selector) {
    const node = document.querySelector(selector);
    return node ? String(node.matches('input,textarea') ? node.value : node.textContent) || '' : '';
  }

  function currentName() {
    return norm(`${readClientField('#v-cfi .cn')} ${readClientField('#v-cfi .cp')}`);
  }

  function serverBox() {
    let box = document.getElementById('hsolde');
    const view = document.getElementById('v-cfi');
    if (!box && view) {
      box = document.createElement('div');
      box.id = 'hsolde';
      const last = view.lastElementChild;
      view.insertBefore(box, /supprimer/i.test(last?.textContent || '') ? last : null);
    }
    if (box) box.dataset.client = currentName();
    return box;
  }

  async function showCurrentClientHistory() {
    document.getElementById('hsolde')?.remove();
    const last = readClientField('#v-cfi .cn');
    const first = readClientField('#v-cfi .cp');
    const selectedId = window.RELOOKING_CURRENT_CLIENT_ID;
    const client = state.clients.find(item => String(item.id) === String(selectedId || '')) || clientByName.get(norm(`${last} ${first}`));
    if (!client) return;
    const asked = norm(`${last} ${first}`);
    const askedId = String(client.id);
    window.RELOOKING_CURRENT_CLIENT_ID = askedId;
    try {
      const history = await api(`/api/business/clients/${encodeURIComponent(client.id)}/history`);
      if (currentName() === asked && String(window.RELOOKING_CURRENT_CLIENT_ID || '') === askedId) {
        renderHistory(history); // réponse tardive d'une autre fiche : ignorée
        window.RelookingClientOfficial?.render(history);
      }
    } catch (error) {
      if (currentName() !== asked || String(window.RELOOKING_CURRENT_CLIENT_ID || '') !== askedId) return;
      const message = `<div class="al" style="height:auto;padding:12px">Historique serveur indisponible : ${esc(error.message)}</div>`;
      if (window.RelookingFiche?.fiche()) { const box = serverBox(); if (box) box.innerHTML = message; return; }
      const invoiceHost = document.getElementById('hfac'); if (invoiceHost) invoiceHost.innerHTML = message;
      const appointmentHost = document.getElementById('hrdv'); if (appointmentHost) appointmentHost.innerHTML = message;
    }
  }

  document.addEventListener('click', event => {
    const save = event.target.closest('[data-client-save]');
    if (save) {
      event.preventDefault();
      event.stopImmediatePropagation();
      updateClient(window.RELOOKING_CURRENT_CLIENT_ID);
      return;
    }
    const button = event.target.closest('[data-client-delete]');
    if (button) {
      event.preventDefault();
      event.stopImmediatePropagation();
      deleteClient(window.RELOOKING_CURRENT_CLIENT_ID);
      return;
    }
    if (event.target.closest('#v-cli [data-a="fi"]')) setTimeout(showCurrentClientHistory, 80);
  }, true);
  document.addEventListener('keydown', event => {
    const button = event.target.closest('[data-client-delete],[data-client-save]');
    if (!button || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    button.click();
  }, true);

  // Onglets sans écran : un message clair remplace le retour silencieux au tableau de bord ou l'absence de réaction.
  let soonTimer = null;
  function showSoon(label) {
    let box = document.getElementById('business-soon');
    if (!box) {
      box = document.createElement('div');
      box.id = 'business-soon';
      box.setAttribute('role', 'status');
      box.style.cssText = 'position:fixed;left:50%;bottom:90px;transform:translateX(-50%);background:#1c4a5c;color:#fff;font:700 14px Roboto,Arial,sans-serif;padding:12px 18px;border-radius:6px;z-index:99999;max-width:90vw;text-align:center;display:none';
      document.body.appendChild(box);
    }
    box.textContent = `« ${label} » n’est pas encore disponible.`;
    box.style.display = 'block';
    clearTimeout(soonTimer);
    soonTimer = setTimeout(() => { box.style.display = 'none'; }, 3000);
  }
  const NOT_AVAILABLE = /^mode d.emploi$/i;
  document.addEventListener('click', event => {
    const tab = event.target.closest('nav a, #tb2 a, #tb3 a');
    if (!tab) return;
    const label = (tab.textContent || '').replace(/^[^\p{L}]+/u, '').trim();
    if (!NOT_AVAILABLE.test(label)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    showSoon(label);
  }, true);

  window.RelookingBusiness = {
    state, clientByName, serviceByName, boot, loadClients, loadAppointments, loadExpenses, loadFollowups,
    createClient, updateClient, deleteClient, saveAppointment, appointmentForLegacy, appointmentForCard, linkAppointmentInvoice, deleteAppointment, cancelLegacy, moveLegacy, statusLegacy, saveExpense, deleteExpense, saveFollowup, syncInvoice,
    loadResult, createCredit, showCurrentClientHistory, mapExpense
  };
  window.businessCreateClient = createClient;
  window.businessSyncAppointment = saveAppointment;
  window.businessDeleteAppointment = deleteAppointment;

  window.addEventListener('auth-ready', () => { boot(true).catch(() => {}); });
  window.addEventListener('focus', () => { boot(true).catch(() => {}); });
  setTimeout(() => { boot(true).catch(() => {}); }, 0);
})();
