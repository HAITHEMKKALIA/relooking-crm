/* Fiches clients officielles : champs, historiques et liens stables, sans refonte visuelle. */
(() => {
  'use strict';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const norm = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const num = value => Number(String(value ?? 0).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.')) || 0;
  const money = value => num(value).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' DT';
  const label = value => value && typeof value === 'object' ? String(value.label ?? value.name ?? value.value ?? '') : String(value ?? '');
  const frDate = value => {
    const text = String(value ?? '');
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return match ? `${match[3]}/${match[2]}/${match[1]}` : text.slice(0, 10);
  };
  const time = value => String(value ?? '').match(/[T ](\d{2}):(\d{2})/)?.slice(1).join(':') || '';
  const parse = value => {
    let result = value;
    for (let index = 0; index < 2 && typeof result === 'string'; index += 1) {
      try { result = JSON.parse(result); } catch { return {}; }
    }
    return result && typeof result === 'object' && !Array.isArray(result) ? result : {};
  };
  const table = (headers, rows, widths) => `<div style="overflow:auto"><table class="dpt" style="width:100%;margin:0;table-layout:${widths ? 'fixed' : 'auto'}"><thead><tr>${headers.map(header => `<th>${esc(header)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${headers.length}" class="e">Aucune donnée</td></tr>`}</tbody></table></div>`;
  let currentHistory = null;
  let currentCureModel = null;
  let historySyncSequence = 0;
  let currentClientId = '';
  let appointmentPage = 0;
  let modal = null;

  function payload(client) {
    return parse(client?.official_payload ?? client?.official_payload_json ?? client?.officialPayload ?? {});
  }

  function section(title) {
    return [...document.querySelectorAll('#v-cfi > section.p')].find(item => norm(item.querySelector(':scope > .ph')?.textContent).startsWith(norm(title)));
  }

  function field(root, name) {
    return [...root.querySelectorAll(':scope > .fr')].find(item => norm(item.querySelector(':scope > .lb')?.textContent).startsWith(norm(name)))?.querySelector(':scope > .fd');
  }

  function setText(root, name, value, index = 0) {
    const host = field(root, name);
    const inputs = host?.querySelectorAll('.in');
    if (inputs?.[index]) inputs[index].textContent = String(value ?? '');
  }

  function setSelect(root, name, value) {
    const host = field(root, name);
    const select = host?.querySelector('select');
    const text = label(value);
    if (!select) { setText(root, name, text); return; }
    let option = [...select.options].find(item => norm(item.textContent) === norm(text));
    if (!option) {
      option = document.createElement('option');
      option.textContent = text;
      select.appendChild(option);
    }
    select.value = option.value;
  }

  function setRadio(root, name, value) {
    const host = field(root, name);
    if (!host) return;
    const text = label(value);
    let input = [...host.querySelectorAll('input[type="radio"]')].find(item => norm(item.value) === norm(text) || norm(item.parentElement?.textContent) === norm(text));
    if (!input && text) {
      const item = document.createElement('label');
      item.style.cssText = 'display:inline-flex;align-items:center;gap:3px;white-space:nowrap';
      item.innerHTML = `<input type="radio" checked>${esc(text)}`;
      host.querySelector('div')?.appendChild(item);
      input = item.querySelector('input');
    }
    host.querySelectorAll('input[type="radio"]').forEach(item => { item.checked = item === input; });
  }

  function setCheck(root, name, checked, text) {
    const host = field(root, name);
    if (host) host.innerHTML = `<span class="in" style="display:inline-flex;width:20px;height:20px;padding:0;vertical-align:middle;margin-right:8px;color:${checked ? '#7fa4d8' : '#777'};justify-content:center;font-style:normal">${checked ? '✔' : '—'}</span><span style="color:#ddd">${esc(text)}</span>`;
  }

  function renderClient(history) {
    const client = history.client || {};
    const official = payload(client);
    const root = section('Modifier le client');
    if (!root) return;
    document.querySelector('#v-cfi .cn')?.replaceChildren(document.createTextNode(client.last_name || ''));
    document.querySelector('#v-cfi .cp')?.replaceChildren(document.createTextNode(client.first_name || ''));
    document.querySelector('#v-cfi .cm')?.replaceChildren(document.createTextNode(client.mobile || ''));
    setRadio(root, 'Civilité', client.civility || '');
    setSelect(root, 'Statut', client.kind || 'Client');
    setText(root, 'Adresse', client.address || '');
    setText(root, 'Code postal et ville', client.postal_code || '', 0);
    setText(root, 'Code postal et ville', client.city || '', 1);
    setText(root, 'Pays', client.country || '');
    setText(root, 'E-mail', client.email || '');
    setText(root, 'Téléphone', client.phone || '');
    const mobileHost = field(root, 'Mobile');
    const mobileInputs = mobileHost?.querySelectorAll('.in');
    if (mobileInputs?.[0]) mobileInputs[0].textContent = client.mobile_country_code ? '+' + String(client.mobile_country_code).replace(/^\+/, '') : '';
    if (mobileInputs?.[1]) mobileInputs[1].textContent = client.mobile || '';
    setSelect(root, 'Mobile', client.mobile_territory || official.mobileTerritory || '');
    setText(root, 'Autre téléphone', client.other_phone || '');
    setSelect(root, 'Provenance', client.origin || official.origin || '');
    setSelect(root, "Tranche d'âge", client.age_range || official.ageRange || '');
    setText(root, "Date d'anniversaire", frDate(client.birth_date || official.birthday || ''));
    setRadio(root, 'Fiabilité du client', official.reliability || client.reliability || '');
    setRadio(root, 'Vaccination du client', official.vaccination || client.vaccination || '');
    setText(root, 'Satisfaction du client', client.satisfaction ?? 0);
    setText(root, 'Code comptabilité', client.accounting_code || '');
    setText(root, 'Contre-indication', client.constraint_text || '');
    setText(root, 'Points de fidélité', client.loyalty_points ?? 0);
    setSelect(root, 'Employé', client.employee_name || official.employee || '');
    setText(root, 'Commentaires', client.notes || client.comments || '');
    setCheck(root, 'Sms', client.sms_accepted === true || client.sms_accepted === 1 || client.sms_accepted === '1', 'Accepter les sms');
    setCheck(root, 'Newsletters', client.newsletter_accepted === true || client.newsletter_accepted === 1 || client.newsletter_accepted === '1', 'Accepter les newsletters');
    const revenue = history.officialRevenueCollected ?? client.total_revenue_collected;
    const revenueBadge = root.querySelector('.ph .bd');
    if (revenueBadge) revenueBadge.innerHTML = `CA TOTAL ENCAISSÉ : <span class="ct">${esc(num(revenue).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}</span> DT`;
  }

  function renderExchanges(official) {
    const root = section('Echanges');
    if (!root) return;
    root.querySelector('[data-official-exchanges]')?.remove();
    const exchanges = Array.isArray(official.exchanges) ? official.exchanges : [];
    const alert = root.querySelector(':scope > .al');
    if (alert) alert.style.display = exchanges.length ? 'none' : '';
    if (!exchanges.length) return;
    const host = document.createElement('div');
    host.dataset.officialExchanges = '1';
    host.innerHTML = table(['Date', 'Commentaire', 'Action'], exchanges.map(item => [esc(item.date || ''), esc(item.comment || ''), esc(item.action || '')]));
    alert ? alert.before(host) : root.appendChild(host);
  }

  function renderFollowupAndStats(official) {
    const followup = official.followup || {};
    const root = section('Fiche suivi pour');
    if (root) {
      [['Age', followup.age], ['Taille', followup.height], ['Activité', followup.activity], ['Envie de mincir', followup.wish], ['Objectif taille', followup.size], ['Objectif poids', followup.weight], ['Objectif silhouette', followup.shape], ['Objectif peau', followup.skin]].forEach(([name, value]) => setSelect(root, name, value || ''));
    }
    const stats = official.statistics || {};
    const statsRoot = section('Statistiques');
    if (statsRoot) {
      const heading = statsRoot.querySelector(':scope > .ph');
      if (heading && stats.title) heading.textContent = stats.title;
      const rows = statsRoot.querySelectorAll('.sr');
      (stats.items || []).slice(0, rows.length).forEach((item, index) => {
        const name = rows[index].querySelector('span:first-child');
        const value = rows[index].querySelector('.bd');
        if (name && item.label) name.textContent = item.label;
        if (value) value.textContent = item.value ?? '';
      });
    }
  }

  function renderInvoices(history) {
    const host = document.getElementById('hfac');
    if (!host) return;
    const invoices = [...(history.invoices || [])].sort((a, b) => String(b.issued_at || '').localeCompare(String(a.issued_at || '')));
    const rows = invoices.map(invoice => {
      const articles = (invoice.items || []).map(item => `• ${esc(item.label || '')} (x${esc(item.quantity ?? 1)})`).join('<br>');
      const paid = (invoice.payments || []).reduce((sum, payment) => sum + num(payment.amount_ttc), 0);
      const remaining = invoice.remaining_ttc ?? Math.max(0, num(invoice.total_ttc) - paid - num(invoice.credit_total));
      return [esc(frDate(invoice.issued_at)), esc(invoice.employee_name || invoice.created_by || ''), esc(invoice.invoice_number || ''), articles, esc(money(invoice.total_ttc)), esc(money(remaining)), esc(invoice.internal_comment || ''), `<button type="button" data-official-invoice="${esc(invoice.invoice_number || '')}" title="Voir la facture">⌕</button>`];
    });
    host.innerHTML = `<section class="p" style="margin:22px 0 0"><div class="ph">Historique des factures</div>${table(['Date', 'Employé', 'Réf N°', 'Articles', 'Total', 'Reste à payer', 'Commentaire', 'Action'], rows)}</section>`;
  }

  function sessionLabel(row) {
    const keys = [row.serverId, row.id, row.official_event_id, row.sourceRef, row.source_ref].filter(value => value != null && value !== '').map(String);
    const cure = keys.map(key => currentCureModel?.byAppointment.get(key)).find(Boolean);
    if (cure) return cure.sequence == null ? '—' : `${cure.sequence} / ${cure.total}`;
    const total = row.session_total;
    if (total != null && total !== '') return `${row.session_index == null ? 'nc' : row.session_index} / ${total}`;
    return parse(row.official_payload ?? row.official_payload_json).sessionsLabel || row.sessions || '—';
  }

  function appointmentComment(row) {
    const notes = String(row.notes || '');
    let current = notes;
    if (notes.startsWith('[CRM_META]')) {
      const lines = notes.split('\n').slice(1);
      if (/^Séance (?:nc|\d+)\s*\/\s*\d*$/i.test(lines.at(-1) || '')) lines.pop();
      current = lines.join('\n');
    }
    if (current !== '') return current;
    const official = parse(row.official_payload ?? row.official_payload_json);
    if (row.comment != null && row.comment !== '') return String(row.comment);
    if (official.comment != null && official.comment !== '') return String(official.comment);
    return '';
  }

  function renderAppointments() {
    const host = document.getElementById('hrdv');
    if (!host || !currentHistory) return;
    const appointments = [...(currentHistory.appointments || [])].sort((a, b) => String(b.starts_at || '').localeCompare(String(a.starts_at || '')));
    const perPage = 4;
    const pages = Math.max(1, Math.ceil(appointments.length / perPage));
    appointmentPage = Math.max(0, Math.min(appointmentPage, pages - 1));
    const rows = appointments.slice(appointmentPage * perPage, appointmentPage * perPage + perPage).map(row => {
      const eventId = row.official_event_id || row.id;
      const invoice = row.invoice_number || '';
      const actions = `<div style="display:flex;gap:6px;justify-content:center"><button type="button" data-official-rdv="${esc(eventId)}" title="Voir le détail du rendez-vous">⌕</button>${invoice ? `<button type="button" data-official-invoice="${esc(invoice)}" title="Ouvrir la facture ${esc(invoice)}">€</button>` : ''}</div>`;
      return [esc(frDate(row.starts_at)), esc(time(row.starts_at)), esc(row.employee_name || row.created_by || ''), esc(row.service_name || '—'), esc(sessionLabel(row)), esc(row.room || '—'), actions];
    });
    const commentRows = appointments.filter(row => appointmentComment(row).trim() !== '').map(row => [esc(frDate(row.starts_at)), esc(row.employee_name || row.created_by || ''), esc(sessionLabel(row)), esc(appointmentComment(row))]);
    host.innerHTML = `<section class="p" style="margin:22px 0 0"><div class="ph">Historique des RDV</div>${table(['Date', 'Heure', 'Employé', 'Prestation', 'Séances', 'Cabine', 'Action'], rows)}<div style="text-align:right;margin-top:6px"><button type="button" data-official-rdv-page="-1">‹</button> ${appointmentPage + 1} / ${pages} <button type="button" data-official-rdv-page="1">›</button></div></section><section class="p" style="margin:22px 0 0" data-official-comments><div class="ph">Commentaires des séances</div>${table(['Date', 'Employé', 'Séance', 'Commentaire'], commentRows)}</section>`;
  }

  function closeModal() { modal?.remove(); modal = null; }

  function openAppointment(row) {
    if (!row) return;
    closeModal();
    const currentClient = currentHistory?.client || {};
    const sameClient = currentClient.id && (!row.client_id || String(row.client_id) === String(currentClient.id));
    const client = sameClient ? currentClient : { id: row.client_id || '', last_name: row.last_name || '', first_name: row.first_name || '' };
    const invoice = row.invoice_number || '';
    const detailRows = [
      ['Client', `${client.last_name || row.last_name || ''} ${client.first_name || row.first_name || ''}`.trim()],
      ['Date', frDate(row.starts_at)], ['Horaire', `${time(row.starts_at)}${row.ends_at ? ' - ' + time(row.ends_at) : ''}`],
      ['Prestation', row.service_name || ''], ['Employé', row.employee_name || row.created_by || ''],
      ['Cabine', row.room || ''], ['Séances', sessionLabel(row)], ['Statut', row.status || ''],
      ['Facture', invoice || 'Non'], ['Commentaire', appointmentComment(row)],
      ['UID rendez-vous', row.official_event_id || row.id || '']
    ];
    modal = document.createElement('div');
    modal.id = 'official-rdv-modal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.72);display:flex;align-items:flex-start;justify-content:center;padding:50px 14px;overflow:auto';
    modal.innerHTML = `<section class="p" style="width:min(680px,100%);margin:0;background:var(--bg,#1b1d1a);color:var(--txt,#ddd)"><div class="ph" style="display:flex;justify-content:space-between">Détail du rendez-vous<button type="button" data-official-close style="background:none;border:0;color:inherit;font-size:20px;cursor:pointer">×</button></div><div style="padding:12px">${table(['Champ', 'Valeur'], detailRows.map(([name, value]) => [esc(name), esc(value || '—')]))}<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px">${client.id ? `<button type="button" data-official-modal-client="${esc(client.id)}">Voir la fiche client</button>` : ''}${invoice ? `<button type="button" data-official-modal-invoice="${esc(invoice)}">Ouvrir la facture</button>` : ''}<button type="button" data-official-close>Fermer</button></div></div></section>`;
    document.body.appendChild(modal);
  }

  function findAppointment(id) {
    const historyMatch = (currentHistory?.appointments || []).find(row => String(row.official_event_id || row.id) === String(id));
    if (historyMatch) return historyMatch;
    return (window.RelookingBusiness?.state?.appointmentRecords || []).find(row => String(row.official_event_id || row.id) === String(id));
  }

  function findAppointmentForSession(invoice, session) {
    const rows = [...(currentHistory?.appointments || []), ...(window.RelookingBusiness?.state?.appointmentRecords || [])];
    const uniqueRows = [...new Map(rows.map(row => [String(row.official_event_id || row.id), row])).values()];
    const candidates = uniqueRows.filter(row => (invoice.id && String(row.invoice_id || '') === String(invoice.id)) || (invoice.officialUid && String(row.official_invoice_uid || '') === String(invoice.officialUid)));
    const exact = candidates.filter(row => String(row.starts_at || '').slice(0, 16) === String(session.startsAt || '').slice(0, 16));
    const service = norm(session.label).replace(/^[^-]+-\s*/, '');
    return exact.find(row => norm(row.service_name).includes(service) || service.includes(norm(row.service_name))) || exact[0] || candidates.find(row => norm(row.service_name).includes(service)) || null;
  }

  async function openInvoice(ref) {
    if (!ref || !window.FXR) return;
    if (window.FXR.load) await window.FXR.load();
    closeModal();
    if (!window.FXR.inv(ref)) {
      window.FXR.toast('Facture introuvable', 1);
      return;
    }
    window.FXR.view(ref);
  }

  function openCurrentClient(id) {
    id = id || currentHistory?.client?.id || window.RELOOKING_CURRENT_CLIENT_ID;
    const trigger = [...document.querySelectorAll('#v-cli [data-a="fi"]')].find(item => String(item.dataset.clientId) === String(id));
    closeModal();
    if (trigger) trigger.click(); else window.go?.('cli');
  }

  function render(history) {
    if (!history?.client) return;
    const official = payload(history.client);
    if (history.client.official_uid == null && !Object.keys(official).length) {
      currentHistory = null;
      currentClientId = '';
      return;
    }
    const id = String(history.client.id || '');
    if (id !== currentClientId) { currentClientId = id; appointmentPage = 0; }
    currentHistory = history;
    currentCureModel = window.RelookingCures?.analyze(history) || null;
    renderClient(history);
    renderExchanges(official);
    renderFollowupAndStats(official);
    renderInvoices(history);
    renderAppointments();
  }

  document.addEventListener('click', event => {
    const invoice = event.target.closest('[data-official-invoice], [data-official-modal-invoice]');
    if (invoice) {
      event.preventDefault(); event.stopImmediatePropagation();
      openInvoice(invoice.dataset.officialInvoice || invoice.dataset.officialModalInvoice);
      return;
    }
    const appointment = event.target.closest('[data-official-rdv]');
    if (appointment) {
      event.preventDefault(); event.stopImmediatePropagation();
      openAppointment(findAppointment(appointment.dataset.officialRdv));
      return;
    }
    const page = event.target.closest('[data-official-rdv-page]');
    if (page) {
      event.preventDefault(); event.stopImmediatePropagation();
      appointmentPage += Number(page.dataset.officialRdvPage) || 0;
      renderAppointments();
      return;
    }
    const clientButton = event.target.closest('[data-official-modal-client]');
    if (clientButton) { event.preventDefault(); openCurrentClient(clientButton.dataset.officialModalClient); return; }
    if (event.target.closest('[data-official-close]') || event.target === modal) { event.preventDefault(); closeModal(); }
  }, true);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeModal(); });
  window.addEventListener('business-planning', () => {
    if (!currentHistory || !document.querySelector('#v-cfi.on')) return;
    const id = currentHistory.client?.id;
    if (!id) return;
    const sequence = ++historySyncSequence;
    window.api(`/api/business/clients/${encodeURIComponent(id)}/history`).then(history => {
      if (sequence === historySyncSequence && String(currentHistory?.client?.id) === String(id)) render(history);
    }).catch(error => console.warn('Actualisation de la carte client impossible', error));
  });

  window.RelookingClientOfficial = { render, findAppointmentForSession, openAppointment, sessionLabel };
})();
