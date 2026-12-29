/* Application de la règle « partout » : planning (semaine / journée / employé / liste),
   suivi de client, fiche client, factures, caisse. Idempotent, aucune écriture serveur.
   Chargé après planning-payment.js. */
(function (root) {
  'use strict';
  if (!root || !root.document || root.__relookingEstimationInstalled) return;
  const P = root.RelookingPlanningPayment;
  if (!P) return;

  const SCOPES = '#v-ps,#v-pj,#v-pe,#v-pl,#v-csu,#v-cfi,#v-fac,#v-fxv,#v-lf,#v-cli,#v-dash,.v.on';
  const MONEY = /-?\d[\d\s\u00a0\u202f]*(?:[.,]\d+)?\s*DT/i;
  const TRAIL = /r[èe]glement|paiement|pay[ée]e?|avance|acompte|tranche|encaiss/i;
  const settings = { enabled: true, fallback: true };
  let applying = false, timer = null;

  function inputOf(el) {
    const d = el.dataset || {};
    return {
      hasInvoice: d.invoice ? d.invoice !== '0' : undefined,
      invoiceNumber: d.invoice || '',
      invoiceStatus: d.status || '',
      invoiceTotalTtc: d.total, invoicePaidTtc: d.paid,
      creditTotalTtc: d.credit, advanceRemainingTtc: d.advance,
      comment: d.comment || '', paymentMode: d.mode || ''
    };
  }

  function paintBadge(el, r) {
    el.dataset.state = r.state;
    el.style.color = r.tone;
    el.style.textShadow = '0 0 10px ' + r.tone + '55';
    el.title = r.label + ' — ' + r.why;
  }

  function explicit(scope) {
    scope.querySelectorAll('[data-estimation]').forEach(el => {
      const r = P.resolve(inputOf(el.closest('[data-estimation-row]') || el));
      el.textContent = P.format(r.estimation);
      el.dataset.state = r.state;
      el.dataset.gift = r.gift ? '1' : '0';
      el.title = r.label + ' — ' + r.why;
    });
    scope.querySelectorAll('[data-euro]').forEach(el => {
      paintBadge(el, P.resolve(inputOf(el.closest('[data-estimation-row]') || el)));
    });
  }

  function leaves(row) {
    return [].filter.call(row.querySelectorAll('td,span,b,div,em,strong'), el => !el.children.length);
  }

  function fallback(scope) {
    if (!settings.fallback) return;
    scope.querySelectorAll('tr,[data-rdv],.pl-row,.rdv-card,.cv-row').forEach(row => {
      if (row.querySelector('tr,[data-rdv]')) return;
      const text = (row.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || !P.matchesComment(text) || TRAIL.test(text)) return;
      if (!/€/.test(text) && !MONEY.test(text)) return;
      const cells = leaves(row);
      let touched = false;
      cells.forEach(cell => {
        const value = (cell.textContent || '').trim();
        if (MONEY.test(value) && !/^0[.,]0+\s*DT$/i.test(value)) {
          if (cell.dataset.estOriginal == null) cell.dataset.estOriginal = value;
          cell.textContent = P.format(0);
          cell.style.color = P.TONES.orange;
          cell.title = 'Offerte — estimation 0 DT';
          touched = true;
        } else if (value === '€') {
          cell.style.color = P.TONES.orange;
          cell.title = 'Offerte — rien à encaisser';
          touched = true;
        }
      });
      if (touched) row.dataset.estGift = '1';
    });
  }

  function restore() {
    document.querySelectorAll('[data-est-original]').forEach(el => {
      el.textContent = el.dataset.estOriginal;
      delete el.dataset.estOriginal;
      el.style.color = '';
      el.title = '';
    });
    document.querySelectorAll('[data-est-gift]').forEach(el => { delete el.dataset.estGift; });
  }

  function apply(scope) {
    if (!settings.enabled) return;
    applying = true;
    try {
      const target = scope || document.querySelector(SCOPES) || document.body;
      explicit(target);
      fallback(target);
      if (target !== document.body) { explicit(document.body); }
    } catch (e) { console.warn('planning-estimation', e); }
    finally { applying = false; }
  }

  function schedule() {
    if (applying) return;
    clearTimeout(timer);
    timer = setTimeout(function () { apply(); }, 70);
  }

  function install() {
    apply();
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    const go = root.go;
    if (typeof go === 'function' && !go.__estimation) {
      const wrapped = function () { const r = go.apply(this, arguments); schedule(); return r; };
      wrapped.__estimation = true;
      root.go = go = wrapped;
    }
    ['business-planning', 'business-ready', 'business-client-updated', 'auth-ready'].forEach(name =>
      root.addEventListener(name, schedule));
    root.__relookingEstimationInstalled = true;
  }

  root.RelookingEstimation = {
    settings, apply, refresh: schedule, restore,
    resolve: P.resolve, format: P.format,
    disable() { settings.enabled = false; restore(); },
    enable() { settings.enabled = true; apply(); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
})(typeof window !== 'undefined' ? window : null);
