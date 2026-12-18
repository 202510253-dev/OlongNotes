// ===================== ADMIN DASHBOARD =====================
// Phase 5 — wired against /api/admin/* (routes/admin.js).
//
// Flow:
//   1. GET /auth/me → confirm signed in AND role === 'admin'.
//      Any failure (or non-admin) renders the "Admins only" notice and
//      stops. No admin endpoint is called. The server is the real gate.
//   2. Tabs: Dashboard / Notes / Reports / Users. The active tab lives
//      in location.hash (#dashboard, #notes, #reports, #users).
//   3. Each tab loads lazily and re-loads after actions.
//
// All dynamic text is escaped with escapeHtml from api.js before it
// reaches innerHTML. No inline event handlers — event delegation only.

(function () {
  'use strict';

  const ON = window.OlongNotes || {};
  const api = ON.api || null;
  const esc = ON.escapeHtml || ((s) => String(s ?? ''));

  const PAGE_LIMIT = 20;
  const TAB_NAMES = ['dashboard', 'notes', 'reports', 'users', 'qanda', 'archive'];
  const ASSIGNABLE_ROLES = ['viewer', 'limited', 'verified'];

  // ---------- DOM refs ----------
  const gate = document.getElementById('adminGate');
  const gateTitle = document.getElementById('adminGateTitle');
  const gateText = document.getElementById('adminGateText');
  const gateActions = document.getElementById('adminGateActions');
  const app = document.getElementById('adminApp');
  const flashEl = document.getElementById('adminFlash');

  if (!gate || !app) return;

  // ---------- Helpers ----------
  let flashTimer = null;
  function flash(message, isError) {
    if (!flashEl) return;
    flashEl.textContent = message;
    flashEl.classList.toggle('admin-flash--error', Boolean(isError));
    flashEl.hidden = false;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { flashEl.hidden = true; }, 4500);
  }

  function errMessage(err, fallback) {
    if (err && err.message) return err.message;
    return fallback || 'Something went wrong. Please try again.';
  }

  // Prevents duplicate requests from a fast double click on an action.
  function beginBusy(key, btn) {
    if (state.busy.has(key)) return false;
    state.busy.add(key);
    if (btn) btn.disabled = true;
    return true;
  }
  function endBusy(key, btn) {
    state.busy.delete(key);
    if (btn && btn.isConnected) btn.disabled = false;
  }

  // Reloads the current page after an action and falls back one page
  // when the current page became empty (for example after deleting the
  // last row on page 2).
  async function reloadList(loader, s) {
    await loader(false);
    if (!s.items.length && s.offset > 0) {
      s.offset = Math.max(0, s.offset - PAGE_LIMIT);
      await loader(false);
    }
  }

  function renderNumberedPager(container, s) {
    if (!container) return;
    const total = s.total || 0;
    const pages = Math.max(1, Math.ceil(total / PAGE_LIMIT));
    const page = Math.floor((s.offset || 0) / PAGE_LIMIT) + 1;
    container.hidden = total <= PAGE_LIMIT;
    if (container.hidden) { container.innerHTML = ''; return; }
    let start = Math.min(Math.max(1, page - 1), Math.max(1, pages - 3));
    let end = Math.min(pages, start + 3);
    if (end - start < 3) start = Math.max(1, end - 3);
    let html = '<nav class="admin-pager__controls" aria-label="Pagination">';
    html += `<button type="button" class="admin-pager__btn" data-page="first" ${page <= 1 ? 'disabled' : ''} aria-label="First page">«</button>`;
    html += `<button type="button" class="admin-pager__btn" data-page="prev" ${page <= 1 ? 'disabled' : ''} aria-label="Previous page">‹</button>`;
    for (let p = start; p <= end; p++) {
      html += `<button type="button" class="admin-pager__btn${p === page ? ' is-current' : ''}" data-page="${p}" ${p === page ? 'aria-current="page"' : ''} aria-label="Go to page ${p}">${p}</button>`;
    }
    html += `<button type="button" class="admin-pager__btn" data-page="next" ${page >= pages ? 'disabled' : ''} aria-label="Next page">›</button>`;
    html += `<button type="button" class="admin-pager__btn" data-page="last" ${page >= pages ? 'disabled' : ''} aria-label="Last page">»</button>`;
    html += '</nav>';
    html += `<span class="admin-pager__info">Page ${page} of ${pages} (${total} total)</span>`;
    container.innerHTML = html;
  }

  function bindNumberedPager(container, s, loader) {
    if (!container) return;
    container.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-page]');
      if (!btn || btn.disabled || s.loading) return;
      const val = btn.getAttribute('data-page');
      const total = s.total || 0;
      const pages = Math.max(1, Math.ceil(total / PAGE_LIMIT));
      const cur = Math.floor((s.offset || 0) / PAGE_LIMIT) + 1;
      let next = cur;
      if (val === 'first') next = 1;
      else if (val === 'prev') next = Math.max(1, cur - 1);
      else if (val === 'next') next = Math.min(pages, cur + 1);
      else if (val === 'last') next = pages;
      else { const n = parseInt(val, 10); if (Number.isFinite(n)) next = n; }
      if (next === cur) return;
      s.offset = (next - 1) * PAGE_LIMIT;
      loader(false);
    });
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function showGate(title, text, showLogin) {
    gate.hidden = false;
    app.hidden = true;
    if (gateTitle) gateTitle.textContent = title;
    if (gateText) gateText.textContent = text || '';
    if (gateActions) {
      gateActions.innerHTML = showLogin
        ? '<a class="btn btn--primary btn--sm" href="index.html?auth=signin">Log In</a>'
        : '<a class="btn btn--outline btn--sm" href="index.html">Back to Home</a>';
      gateActions.hidden = false;
    }
  }

  // ---------- State ----------
  const state = {
    tab: 'dashboard',
    adminId: null,
    busy: new Set(),
    loaded: { dashboard: false, notes: false, reports: false, users: false, qandaQuestions: false, qandaAnswers: false, archive: false },
    dashboardRange: 30,
    dashboardReqId: 0,
    notes: { status: 'pending', q: '', offset: 0, items: [], total: 0, hasMore: false, counts: null, loading: false, reqId: 0 },
    reports: { status: 'pending', targetType: '', offset: 0, items: [], total: 0, hasMore: false, counts: null, loading: false, reqId: 0 },
    users: { q: '', role: '', status: '', offset: 0, items: [], total: 0, hasMore: false, counts: null, loading: false, reqId: 0 },
    qanda: { subtab: 'questions', status: 'all', q: '', offset: 0, items: [], total: 0, hasMore: false, counts: null, loading: false, reqId: 0 },
    archive: { type: 'all', q: '', offset: 0, items: [], total: 0, hasMore: false, counts: null, loading: false, reqId: 0 },
  };

  // ---------- Admin confirmation modal ----------
  const modalState = {
    open: false,
    resolve: null,
    trigger: null,
    pending: false,
    confirmLabel: 'Confirm',
    onConfirm: null,
    _trapKey: null,
    _backdrop: null,
    _cancel: null,
    _focusin: null,
    _confirm: null,
    _close: null,
  };

  function modalToneClass(tone) {
    if (tone === 'danger') return 'btn btn--sm admin-modal__confirm--danger';
    if (tone === 'warning') return 'btn btn--sm admin-modal__confirm--warning';
    if (tone === 'neutral') return 'btn btn--sm admin-modal__confirm--neutral';
    return 'btn btn--primary btn--sm';
  }

  function initAdminCustomSelects() {
    const selects = [document.getElementById('reportType'), document.getElementById('userRole'), document.getElementById('userStatus'), document.getElementById('qaSubtab'), document.getElementById('qaStatus'), document.getElementById('archiveType')];
    selects.forEach((select) => {
      if (!select) return;
      if (ON.shared && typeof ON.shared.initCustomSelect === 'function') {
        ON.shared.initCustomSelect(select);
        if (select.dataset.cselectAdminPatched) return;
        select.dataset.cselectAdminPatched = '1';
        const wrapper = select.parentElement;
        if (wrapper && wrapper.cselectTrigger) {
          const trigger = wrapper.cselectTrigger;
          const panel = wrapper.cselectPanel;
          const close = wrapper.cselectClose;
          panel.id = 'cselect-panel-' + select.id;
          trigger.setAttribute('aria-controls', panel.id);
          const labelledBy = select.getAttribute('aria-labelledby');
          if (labelledBy) {
            trigger.setAttribute('aria-labelledby', labelledBy);
            panel.setAttribute('aria-labelledby', labelledBy);
          }
          select.tabIndex = -1;
          select.setAttribute('aria-hidden', 'true');
          panel.addEventListener('keydown', (e) => {
            if (e.key === 'Tab') {
              e.preventDefault();
              if (typeof close === 'function') close();
              trigger.focus();
            }
          });
        }
      }
    });
  }

  function openAdminModal(opts) {
    opts = opts || {};
    if (modalState.open) return Promise.resolve(false);
    const modal = document.getElementById('adminModal');
    if (!modal) return Promise.resolve(false);
    const backdrop = document.getElementById('adminModalBackdrop');
    const titleEl = document.getElementById('adminModalTitle');
    const descEl = document.getElementById('adminModalDescription');
    const contentEl = document.getElementById('adminModalContent');
    const errorEl = document.getElementById('adminModalError');
    const cancelBtn = document.getElementById('adminModalCancel');
    const confirmBtn = document.getElementById('adminModalConfirm');
    const panel = modal.querySelector('.admin-modal__panel');

    modalState.open = true;
    modalState.pending = false;
    modalState.trigger = document.activeElement;
    modalState.confirmLabel = opts.confirmLabel || 'Confirm';
    modalState.onConfirm = typeof opts.onConfirm === 'function' ? opts.onConfirm : null;

    if (titleEl) titleEl.textContent = opts.title || '';
    if (descEl) descEl.textContent = opts.message || '';
    if (contentEl) {
      contentEl.innerHTML = '';
      if (opts.content) {
        contentEl.hidden = false;
        contentEl.appendChild(opts.content);
      } else {
        contentEl.hidden = true;
      }
    }
    if (errorEl) { errorEl.hidden = true; errorEl.textContent = ''; }
    if (confirmBtn) {
      confirmBtn.textContent = modalState.confirmLabel;
      confirmBtn.className = modalToneClass(opts.tone);
      confirmBtn.disabled = false;
    }
    if (cancelBtn) {
      cancelBtn.textContent = opts.cancelLabel || 'Cancel';
      cancelBtn.disabled = false;
    }

    modal.hidden = false;
    document.body.classList.add('admin-modal-open');
    if (panel) panel.setAttribute('aria-busy', 'false');

    let initialFocusEl = null;
    if (opts.initialFocus) {
      if (typeof opts.initialFocus === 'string') initialFocusEl = modal.querySelector(opts.initialFocus);
      else initialFocusEl = opts.initialFocus;
    }
    if (!initialFocusEl) {
      if (opts.tone === 'danger' || opts.tone === 'warning') initialFocusEl = cancelBtn;
      else initialFocusEl = confirmBtn;
    }
    setTimeout(() => {
      if (!modalState.open) return;
      try { if (initialFocusEl && initialFocusEl.isConnected) initialFocusEl.focus(); } catch (_) {}
    }, 0);

    return new Promise((resolve) => {
      modalState.resolve = resolve;

      const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      function getFocusables() {
        if (!panel) return [];
        const els = Array.from(panel.querySelectorAll(focusableSelector)).filter((el) => {
          return el.offsetParent !== null || el === document.activeElement;
        });
        // Only the checked radio (or the first radio when none is checked) is
        // a real Tab stop in a native radio group.
        const radioGroups = new Map();
        els.forEach((el) => {
          if (el.matches('input[type="radio"][name]')) {
            const list = radioGroups.get(el.name) || [];
            list.push(el);
            radioGroups.set(el.name, list);
          }
        });
        const radioTabStop = new Map();
        radioGroups.forEach((list, name) => {
          radioTabStop.set(name, list.find((r) => r.checked) || list[0]);
        });
        return els.filter((el) => {
          if (el.matches('input[type="radio"][name]')) return radioTabStop.get(el.name) === el;
          return true;
        });
      }

      function trapKey(e) {
        if (!modalState.open) return;
        if (e.key === 'Tab') {
          const focusables = getFocusables();
          if (!focusables.length) {
            e.preventDefault();
            try { if (panel) panel.focus(); } catch (_) {}
            return;
          }
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement;
          const outside = !panel || !panel.contains(active) || active === panel;
          if (outside) {
            e.preventDefault();
            (e.shiftKey ? last : first).focus();
            return;
          }
          if (e.shiftKey) {
            if (active === first) { e.preventDefault(); last.focus(); }
          } else {
            if (active === last) { e.preventDefault(); first.focus(); }
          }
        } else if (e.key === 'Escape') {
          if (modalState.pending) return;
          if (modalState._close) modalState._close(false);
        }
      }

      function onBackdropClick(e) {
        if (modalState.pending) return;
        if (e.target === backdrop) {
          if (modalState._close) modalState._close(false);
        }
      }

      function onCancelClick() {
        if (modalState.pending) return;
        if (modalState._close) modalState._close(false);
      }

      function focusinGuard(e) {
        if (!modalState.open) return;
        if (panel && !panel.contains(e.target)) {
          const focusables = getFocusables();
          if (focusables.length) { try { focusables[0].focus(); } catch (_) {} }
        }
      }

      async function onConfirmClick() {
        if (modalState.pending) return;
        modalState.pending = true;
        if (panel) panel.setAttribute('aria-busy', 'true');
        if (cancelBtn) cancelBtn.disabled = true;
        if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = opts.busyLabel || 'Working…'; }
        if (errorEl) { errorEl.hidden = true; errorEl.textContent = ''; }
        try { if (panel) panel.focus({ preventScroll: true }); } catch (_) {}
        try {
          if (modalState.onConfirm) await modalState.onConfirm();
          if (modalState._close) modalState._close(true);
        } catch (err) {
          modalState.pending = false;
          if (panel) panel.setAttribute('aria-busy', 'false');
          if (cancelBtn) cancelBtn.disabled = false;
          if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = modalState.confirmLabel; }
          const msg = errMessage(err, opts.errorFallback);
          if (errorEl) { errorEl.textContent = msg; errorEl.hidden = false; }
          try { if (confirmBtn) confirmBtn.focus(); } catch (_) {}
        }
      }

      function closeModal(success) {
        if (!modalState.open) return;
        document.removeEventListener('keydown', modalState._trapKey);
        if (backdrop) backdrop.removeEventListener('click', modalState._backdrop);
        if (cancelBtn) cancelBtn.removeEventListener('click', modalState._cancel);
        document.removeEventListener('focusin', modalState._focusin);
        if (confirmBtn) confirmBtn.removeEventListener('click', modalState._confirm);
        modal.hidden = true;
        document.body.classList.remove('admin-modal-open');
        if (panel) panel.setAttribute('aria-busy', 'false');
        const trigger = modalState.trigger;
        let focused = false;
        if (trigger && trigger.isConnected && !trigger.disabled) {
          try { trigger.focus(); focused = true; } catch (_) {}
        }
        if (!focused) {
          const activeTab = document.querySelector('.admin-tab.is-active');
          if (activeTab) { try { activeTab.focus(); focused = true; } catch (_) {} }
          else {
            const panelEl = document.querySelector('.admin-panel:not([hidden])');
            if (panelEl) { panelEl.setAttribute('tabindex', '-1'); try { panelEl.focus(); } catch (_) {} }
          }
        }
        const res = modalState.resolve;
        modalState.open = false;
        modalState.resolve = null;
        modalState.trigger = null;
        modalState.pending = false;
        modalState.onConfirm = null;
        modalState._trapKey = null;
        modalState._backdrop = null;
        modalState._cancel = null;
        modalState._focusin = null;
        modalState._confirm = null;
        modalState._close = null;
        if (res) res(success);
      }

      modalState._trapKey = trapKey;
      modalState._backdrop = onBackdropClick;
      modalState._cancel = onCancelClick;
      modalState._focusin = focusinGuard;
      modalState._confirm = onConfirmClick;
      modalState._close = closeModal;

      document.addEventListener('keydown', trapKey);
      if (backdrop) backdrop.addEventListener('click', onBackdropClick);
      if (cancelBtn) cancelBtn.addEventListener('click', onCancelClick);
      document.addEventListener('focusin', focusinGuard);
      if (confirmBtn) confirmBtn.addEventListener('click', onConfirmClick);
    });
  }

  // =====================================================
  // GATE
  // =====================================================
  async function checkAccess() {
    if (!api) {
      showGate('Admins only', 'The page scripts did not load. Reload the page.', false);
      return;
    }
    let me;
    try {
      me = await api.get('/auth/me', { auth: true });
    } catch (err) {
      const notSignedIn = err && err.status === 401;
      showGate(
        'Admins only',
        notSignedIn
          ? 'Log in with an admin account to open this page.'
          : errMessage(err, 'Could not check your access.'),
        notSignedIn
      );
      return;
    }
    const user = me && me.user;
    if (!user || user.role !== 'admin') {
      showGate('Admins only', 'This account does not have admin access.', false);
      return;
    }
    state.adminId = user.id;
    gate.hidden = true;
    app.hidden = false;

    initAdminCustomSelects();
    bindEvents();
    applyHashTab(true);
    window.addEventListener('hashchange', () => applyHashTab(false));
  }

  // =====================================================
  // TABS + HASH
  // =====================================================
  const tabButtons = document.querySelectorAll('.admin-tab');
  const panels = {
    dashboard: document.getElementById('panel-dashboard'),
    notes: document.getElementById('panel-notes'),
    reports: document.getElementById('panel-reports'),
    users: document.getElementById('panel-users'),
    qanda: document.getElementById('panel-qanda'),
    archive: document.getElementById('panel-archive'),
  };

  function tabFromHash() {
    const raw = String(window.location.hash || '').replace(/^#/, '').toLowerCase();
    return TAB_NAMES.includes(raw) ? raw : 'dashboard';
  }

  function applyHashTab(firstRun) {
    const name = tabFromHash();
    if (!firstRun && name === state.tab) return;
    setTab(name, false);
  }

  function setTab(name, updateHash) {
    if (!TAB_NAMES.includes(name)) name = 'dashboard';
    state.tab = name;
    tabButtons.forEach((btn) => {
      const active = btn.getAttribute('data-tab') === name;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    Object.keys(panels).forEach((key) => {
      if (panels[key]) panels[key].hidden = key !== name;
    });
    if (updateHash && window.location.hash !== `#${name}`) {
      try { history.replaceState(null, '', `#${name}`); }
      catch (_) { window.location.hash = name; }
    }
    loadTab(name);
  }

  function loadTab(name) {
    if (name === 'dashboard') loadStats();
    if (name === 'notes') { if (!state.loaded.notes) loadNotes(true); }
    if (name === 'reports') { if (!state.loaded.reports) loadReports(true); }
    if (name === 'users') { if (!state.loaded.users) loadUsers(true); }
    if (name === 'qanda') { if (!state.loaded.qandaQuestions && !state.loaded.qandaAnswers) loadQanda(true); }
    if (name === 'archive') { if (!state.loaded.archive) loadArchive(true); }
  }

  // =====================================================
  // DASHBOARD
  // =====================================================
  const dashEls = {
    wrapper: document.getElementById('dashboardStats'),
  };

  const DASHBOARD_RANGES = [7, 30, 90];
  const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Static inline SVG icons for the primary KPI cards (aria-hidden in markup).
  const KPI_ICONS = {
    users: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M3 19c.9-3 3.3-4.6 6-4.6s5.1 1.6 6 4.6"/><circle cx="17" cy="9" r="2.4"/><path d="M15.4 14.6c2 .3 3.5 1.6 4.6 3.7"/></svg>',
    notes: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 12h7M9 16h5"/></svg>',
    qa: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H9l-5 4z"/><path d="M8.5 9.5h7M8.5 12.5h4"/></svg>',
    views: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>',
  };

  function toCount(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  function fmtInt(v) { return toCount(v).toLocaleString(); }
  function fmtPct(part, total) {
    if (!total) return '0%';
    return `${Math.round((toCount(part) / total) * 100)}%`;
  }
  function parseUtcDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const d = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  function fmtDayLabel(value) {
    const d = parseUtcDate(value);
    if (!d) return String(value ?? '');
    return `${MONTHS_SHORT[d.getUTCMonth()]} ${d.getUTCDate()}`;
  }
  function formatAge(iso) {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return '';
    const hours = Math.floor(Math.max(0, Date.now() - t) / 3600000);
    if (hours < 1) return 'Oldest waiting less than 1 hour';
    if (hours < 24) return `Oldest waiting ${hours} hour${hours === 1 ? '' : 's'}`;
    const days = Math.floor(hours / 24);
    return `Oldest waiting ${days} day${days === 1 ? '' : 's'}`;
  }
  function normalizeSeries(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p) => p && parseUtcDate(p.date))
      .map((p) => ({
        date: p.date,
        users: toCount(p.users),
        notes: toCount(p.notes),
        questions: toCount(p.questions),
        answers: toCount(p.answers),
        reports: toCount(p.reports),
      }));
  }

  async function loadStats() {
    if (!dashEls.wrapper) return;
    const reqId = ++state.dashboardReqId;
    const range = state.dashboardRange;
    if (!state.loaded.dashboard) {
      dashEls.wrapper.innerHTML = '<p class="admin-empty">Loading statistics&hellip;</p>';
    }
    dashEls.wrapper.setAttribute('aria-busy', 'true');
    try {
      const s = await api.get(`/admin/stats?range=${encodeURIComponent(range)}`, { auth: true });
      if (reqId !== state.dashboardReqId) return;
      if (s && DASHBOARD_RANGES.includes(Number(s.range))) state.dashboardRange = Number(s.range);
      renderStats(s || {});
      state.loaded.dashboard = true;
    } catch (err) {
      if (reqId !== state.dashboardReqId) return;
      state.loaded.dashboard = false;
      if (err && err.status === 403) { showGate('Admins only', 'This account does not have admin access.', false); return; }
      dashEls.wrapper.innerHTML = `<p class="admin-empty">${esc(errMessage(err, 'Could not load statistics.'))}</p>`;
    } finally {
      if (reqId === state.dashboardReqId) dashEls.wrapper.setAttribute('aria-busy', 'false');
    }
  }

  // ---- Pure SVG chart builders (no libraries, no inline styles) ----
  const SERIES_META = [
    { key: 'users', label: 'Users', value: (p) => p.users },
    { key: 'notes', label: 'Notes', value: (p) => p.notes },
    { key: 'qa', label: 'Q&A', value: (p) => p.questions + p.answers },
    { key: 'reports', label: 'Reports', value: (p) => p.reports },
  ];

  function renderActivityChart(series, range) {
    const totals = {};
    SERIES_META.forEach((m) => { totals[m.key] = 0; });
    series.forEach((p) => SERIES_META.forEach((m) => { totals[m.key] += m.value(p); }));

    const legend = `<ul class="admin-legend">${SERIES_META.map((m) => `
      <li class="admin-legend__item">
        <span class="admin-legend__swatch admin-legend__swatch--${m.key}" aria-hidden="true"></span>
        ${esc(m.label)} <strong>${esc(fmtInt(totals[m.key]))}</strong>
      </li>`).join('')}</ul>`;

    const n = series.length;
    const max = Math.max(0, ...SERIES_META.flatMap((m) => series.map((p) => m.value(p))));
    if (!n || max === 0) {
      return `<p class="admin-chart-empty">No activity in this range.</p>${legend}`;
    }

    const W = 680, H = 260, left = 46, right = 18, top = 16, bottom = 34;
    const plotW = W - left - right;
    const plotH = H - top - bottom;
    const step = Math.max(1, Math.ceil(max / 4));
    const yMax = step * 4;
    const xAt = (i) => (n === 1 ? left + plotW / 2 : left + (i / (n - 1)) * plotW);
    const yAt = (v) => top + plotH - (v / yMax) * plotH;
    const r2 = (num) => Math.round(num * 100) / 100;

    let grid = '';
    for (let t = 0; t <= 4; t++) {
      const val = t * step;
      const y = r2(yAt(val));
      grid += `<line class="admin-chart__grid" x1="${left}" y1="${y}" x2="${W - right}" y2="${y}" />`;
      grid += `<text class="admin-chart__tick" x="${left - 8}" y="${r2(y + 4)}" text-anchor="end">${esc(fmtInt(val))}</text>`;
    }

    // At most ~6 date labels, always including the last day.
    const tickIdx = [];
    if (n <= 6) {
      for (let i = 0; i < n; i++) tickIdx.push(i);
    } else {
      const stride = Math.ceil((n - 1) / 5);
      for (let i = 0; i < n; i += stride) tickIdx.push(i);
      if (tickIdx[tickIdx.length - 1] !== n - 1) tickIdx.push(n - 1);
    }
    const xTicks = tickIdx.map((i) => {
      const x = r2(xAt(i));
      return `<text class="admin-chart__tick" x="${x}" y="${H - 10}" text-anchor="middle">${esc(fmtDayLabel(series[i].date))}</text>`;
    }).join('');

    const lines = SERIES_META.map((m) => {
      const pts = series.map((p, i) => `${r2(xAt(i))},${r2(yAt(m.value(p)))}`).join(' ');
      return `<polyline class="admin-chart__line admin-chart__line--${m.key}" points="${pts}" />`;
    }).join('');

    const dots = SERIES_META.map((m) => series.map((p, i) => {
      const title = `${series[i].date} — Users: ${p.users}, Notes: ${p.notes}, Questions: ${p.questions}, Answers: ${p.answers}, Reports: ${p.reports}`;
      return `<circle class="admin-chart__dot admin-chart__dot--${m.key}" cx="${r2(xAt(i))}" cy="${r2(yAt(m.value(p)))}" r="2.5"><title>${esc(title)}</title></circle>`;
    }).join('')).join('');

    const aria = `Daily activity over the last ${range} days (UTC). New users: ${totals.users}. New notes: ${totals.notes}. Q&A posts: ${totals.qa}. Reports: ${totals.reports}.`;

    return `
      <div class="admin-chart-scroll">
        <svg class="admin-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">
          ${grid}
          <line class="admin-chart__axis" x1="${left}" y1="${top + plotH}" x2="${W - right}" y2="${top + plotH}" />
          ${lines}
          ${dots}
          ${xTicks}
        </svg>
      </div>${legend}`;
  }

  function renderStatusDonut(notes) {
    const slices = [
      { key: 'published', label: 'Published', count: toCount(notes.published) },
      { key: 'pending', label: 'Pending', count: toCount(notes.pending) },
      { key: 'rejected', label: 'Rejected', count: toCount(notes.rejected) },
    ];
    const total = slices.reduce((sum, sl) => sum + sl.count, 0);
    const R = 42;
    const C = 2 * Math.PI * R;
    let acc = 0;
    const segs = slices.map((sl) => {
      if (!total || !sl.count) return '';
      const len = (sl.count / total) * C;
      const seg = `<circle class="admin-donut__seg admin-donut__seg--${sl.key}" cx="60" cy="60" r="${R}" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-acc).toFixed(2)}" />`;
      acc += len;
      return seg;
    }).join('');
    const aria = total
      ? `Notes by status: ${slices[0].count} published, ${slices[1].count} pending, ${slices[2].count} rejected.`
      : 'Notes by status: no notes yet.';
    const legend = slices.map((sl) => `
      <li class="admin-donut-legend__item">
        <span class="admin-donut-legend__name"><span class="admin-legend__swatch admin-legend__swatch--${sl.key}" aria-hidden="true"></span>${esc(sl.label)}</span>
        <span class="admin-donut-legend__value">${esc(fmtInt(sl.count))} · ${esc(fmtPct(sl.count, total))}</span>
      </li>`).join('');
    return `
      <div class="admin-donut-wrap">
        <svg class="admin-donut" viewBox="0 0 120 120" role="img" aria-label="${esc(aria)}">
          <circle class="admin-donut__track" cx="60" cy="60" r="${R}" />
          <g transform="rotate(-90 60 60)">${segs}</g>
          <text class="admin-donut__total" x="60" y="58" text-anchor="middle">${esc(fmtInt(total))}</text>
          <text class="admin-donut__caption" x="60" y="74" text-anchor="middle">notes</text>
        </svg>
        <ul class="admin-donut-legend">${legend}</ul>
      </div>`;
  }

  function truncateLabel(value, maxChars) {
    const s = String(value);
    return s.length > maxChars ? `${s.slice(0, maxChars - 1)}…` : s;
  }

  function renderBarChart(rows, ariaLabel) {
    const max = Math.max(0, ...rows.map((r) => r.count));
    const W = 360, rowH = 34, labelW = 128, valueW = 46;
    const barX = labelW + 4;
    const barW = W - barX - valueW - 6;
    const H = rows.length * rowH + 4;
    const body = rows.map((r, i) => {
      const y = i * rowH + 20;
      const barTop = i * rowH + 9;
      let w = 0;
      if (max > 0 && r.count > 0) w = Math.max(3, (r.count / max) * barW);
      w = Math.max(0, Math.min(barW, Math.round(w * 100) / 100));
      const title = `${r.label}: ${fmtInt(r.count)}`;
      const label = truncateLabel(r.label, 17);
      return `
        <g>
          <title>${esc(title)}</title>
          <text class="admin-bar__label" x="0" y="${y}">${esc(label)}</text>
          <rect class="admin-bar__track" x="${barX}" y="${barTop}" width="${barW}" height="10" rx="5" />
          <rect class="admin-bar__fill admin-bar__fill--${r.cls}" x="${barX}" y="${barTop}" width="${w}" height="10" rx="5" />
          <text class="admin-bar__value" x="${W}" y="${y}" text-anchor="end">${esc(fmtInt(r.count))}</text>
        </g>`;
    }).join('');
    return `<svg class="admin-bars" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(ariaLabel)}">${body}</svg>`;
  }

  function renderStats(s) {
    const el = dashEls.wrapper;
    if (!el) return;
    const users = s.users || {};
    const byRole = users.by_role || {};
    const notes = s.notes || {};
    const engagement = notes.engagement || {};
    const reports = s.reports || {};
    const byTarget = reports.by_target || {};
    const range = DASHBOARD_RANGES.includes(Number(s.range)) ? Number(s.range) : state.dashboardRange;
    const series = normalizeSeries(s.series);
    const newUsers = series.reduce((sum, p) => sum + p.users, 0);

    const notePending = toCount(notes.pending);
    const reportPending = toCount(reports.pending);

    // ---- Needs attention (always shown) ----
    let attentionBody;
    if (notePending === 0 && reportPending === 0) {
      attentionBody = '<p class="admin-attention__clear">All caught up — no pending notes or reports.</p>';
    } else {
      const noteAge = formatAge(notes.oldest_pending_at);
      const reportAge = formatAge(reports.oldest_pending_at);
      attentionBody = `
        <div class="admin-attention__cards">
          <button type="button" class="admin-attention-card" data-chip-tab="notes" data-chip-status="pending">
            <span class="admin-attention-card__label">Pending notes</span>
            <span class="admin-attention-card__count">${esc(fmtInt(notePending))}</span>
            ${noteAge ? `<span class="admin-attention-card__meta">${esc(noteAge)}</span>` : ''}
            <span class="admin-attention-card__cta">Review notes</span>
          </button>
          <button type="button" class="admin-attention-card" data-chip-tab="reports" data-chip-status="pending">
            <span class="admin-attention-card__label">Pending reports</span>
            <span class="admin-attention-card__count">${esc(fmtInt(reportPending))}</span>
            ${reportAge ? `<span class="admin-attention-card__meta">${esc(reportAge)}</span>` : ''}
            <span class="admin-attention-card__cta">Review reports</span>
          </button>
        </div>`;
    }

    // ---- Primary KPI strip ----
    const qaTotal = toCount(s.questions) + toCount(s.answers);
    const kpis = [
      { icon: 'users', label: 'Total users', value: users.total, hint: `${fmtInt(newUsers)} new in ${range}d · ${fmtInt(users.contributors)} contributors` },
      { icon: 'notes', label: 'Published notes', value: notes.published, hint: `${fmtInt(notes.pending)} pending · ${fmtInt(notes.rejected)} rejected` },
      { icon: 'qa', label: 'Q&A posts', value: qaTotal, hint: `${fmtInt(s.questions)} questions · ${fmtInt(s.answers)} answers` },
      { icon: 'views', label: 'Note views', value: engagement.views, hint: `${fmtInt(engagement.downloads)} downloads · ${fmtInt(engagement.likes)} likes · ${fmtInt(engagement.bookmarks)} bookmarks` },
    ];
    const kpiHtml = kpis.map((k) => `
      <div class="admin-kpi">
        <span class="admin-kpi__icon" aria-hidden="true">${KPI_ICONS[k.icon]}</span>
        <div class="admin-kpi__body">
          <span class="admin-kpi__label">${esc(k.label)}</span>
          <span class="admin-kpi__value">${esc(fmtInt(k.value))}</span>
          <span class="admin-kpi__hint">${esc(k.hint)}</span>
        </div>
      </div>`).join('');

    const rangeButtons = DASHBOARD_RANGES.map((r) => `
      <button type="button" class="admin-range__btn" data-dashboard-range="${r}" aria-pressed="${r === range ? 'true' : 'false'}">${r}d</button>`).join('');

    const activityCard = `
      <article class="admin-card admin-card--span8">
        <div class="admin-card__head">
          <div>
            <h3 class="admin-card__title">Activity trend</h3>
            <p class="admin-card__sub">New items per day (UTC) · last ${esc(String(range))} days</p>
          </div>
          <div class="admin-range" role="group" aria-label="Activity range">${rangeButtons}</div>
        </div>
        <div class="admin-card__body">${renderActivityChart(series, range)}</div>
      </article>`;

    const statusCard = `
      <article class="admin-card admin-card--span4">
        <div class="admin-card__head">
          <div>
            <h3 class="admin-card__title">Notes by status</h3>
            <p class="admin-card__sub">Published, pending and rejected notes</p>
          </div>
        </div>
        <div class="admin-card__body">${renderStatusDonut(notes)}</div>
      </article>`;

    const roleRows = [
      { label: 'Viewer', count: toCount(byRole.viewer), cls: 'viewer' },
      { label: 'Limited', count: toCount(byRole.limited), cls: 'limited' },
      { label: 'Verified', count: toCount(byRole.verified), cls: 'verified' },
      { label: 'Admin', count: toCount(byRole.admin), cls: 'admin' },
    ];
    const roleSum = roleRows.reduce((sum, r) => sum + r.count, 0);
    const roleBody = roleSum > 0
      ? renderBarChart(roleRows, `Users by role: ${roleRows.map((r) => `${r.label}: ${r.count}`).join(', ')}.`)
      : '<p class="admin-chart-empty">No users yet.</p>';
    const roleCard = `
      <article class="admin-card admin-card--span4">
        <div class="admin-card__head">
          <div>
            <h3 class="admin-card__title">Users by role</h3>
            <p class="admin-card__sub">${esc(fmtInt(users.active))} active · ${esc(fmtInt(users.suspended))} suspended</p>
          </div>
        </div>
        <div class="admin-card__body">${roleBody}</div>
      </article>`;

    const topSubjects = Array.isArray(s.top_subjects) ? s.top_subjects : [];
    const subjectRows = topSubjects.slice(0, 5).map((row) => ({
      label: row && typeof row.subject_name === 'string' && row.subject_name ? row.subject_name : 'Unknown subject',
      count: toCount(row && row.count),
      cls: 'subject',
    }));
    const subjectBody = subjectRows.length
      ? renderBarChart(subjectRows, `Top subjects by published notes: ${subjectRows.map((r) => `${r.label}: ${r.count}`).join(', ')}.`)
      : '<p class="admin-chart-empty">No published notes with a subject yet.</p>';
    const subjectCard = `
      <article class="admin-card admin-card--span4">
        <div class="admin-card__head">
          <div>
            <h3 class="admin-card__title">Top subjects</h3>
            <p class="admin-card__sub">${esc(fmtInt(s.subjects))} subjects · ${esc(fmtInt(s.schools))} schools</p>
          </div>
        </div>
        <div class="admin-card__body">${subjectBody}</div>
      </article>`;

    const reportRows = [
      { label: 'Note', count: toCount(byTarget.note), cls: 'note' },
      { label: 'Question', count: toCount(byTarget.question), cls: 'question' },
      { label: 'Answer', count: toCount(byTarget.answer), cls: 'answer' },
    ];
    const reportBody = toCount(reports.all) > 0
      ? renderBarChart(reportRows, `Reports by target: ${reportRows.map((r) => `${r.label}: ${r.count}`).join(', ')}.`)
      : '<p class="admin-chart-empty">No reports yet.</p>';
    const reportCard = `
      <article class="admin-card admin-card--span4">
        <div class="admin-card__head">
          <div>
            <h3 class="admin-card__title">Reports by target</h3>
            <p class="admin-card__sub">${esc(fmtInt(reports.pending))} pending · ${esc(fmtInt(reports.resolved))} resolved · ${esc(fmtInt(reports.dismissed))} dismissed</p>
          </div>
        </div>
        <div class="admin-card__body">${reportBody}</div>
      </article>`;

    const topNotes = Array.isArray(s.top_notes) ? s.top_notes : [];
    let topNotesBody;
    if (!topNotes.length) {
      topNotesBody = '<p class="admin-empty">No published notes yet.</p>';
    } else {
      topNotesBody = `
        <div class="admin-table-wrap">
          <table class="admin-table admin-table--compact">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Title</th>
                <th scope="col">Uploader</th>
                <th scope="col" class="admin-table__num">Views</th>
                <th scope="col" class="admin-table__num">Downloads</th>
                <th scope="col" class="admin-table__num">Likes</th>
                <th scope="col" class="admin-table__num">Bookmarks</th>
              </tr>
            </thead>
            <tbody>
              ${topNotes.map((n, i) => {
                const id = n && n.id != null ? String(n.id) : '';
                const title = n && typeof n.title === 'string' && n.title ? n.title : 'Untitled note';
                const uploader = n && typeof n.user_name === 'string' && n.user_name ? n.user_name : 'Unknown';
                const titleHtml = id
                  ? `<a class="admin-table__link" href="document-viewer.html?id=${encodeURIComponent(id)}">${esc(title)}</a>`
                  : `<span class="admin-table__title">${esc(title)}</span>`;
                return `
                  <tr>
                    <td>${i + 1}</td>
                    <td>${titleHtml}</td>
                    <td>${esc(uploader)}</td>
                    <td class="admin-table__num">${esc(fmtInt(n && n.views))}</td>
                    <td class="admin-table__num">${esc(fmtInt(n && n.downloads))}</td>
                    <td class="admin-table__num">${esc(fmtInt(n && n.likes))}</td>
                    <td class="admin-table__num">${esc(fmtInt(n && n.bookmarks))}</td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`;
    }

    el.innerHTML = `
      <section class="admin-attention" aria-label="Needs attention">
        <h2 class="admin-section-title">Needs attention</h2>
        ${attentionBody}
      </section>
      <section class="admin-kpis" aria-label="Key metrics">${kpiHtml}</section>
      <section class="admin-dash-grid" aria-label="Dashboard analytics">
        ${activityCard}
        ${statusCard}
        ${roleCard}
        ${subjectCard}
        ${reportCard}
        <article class="admin-card admin-card--span12">
          <div class="admin-card__head">
            <div>
              <h3 class="admin-card__title">Top notes</h3>
              <p class="admin-card__sub">Most viewed published notes</p>
            </div>
          </div>
          <div class="admin-card__body">${topNotesBody}</div>
        </article>
      </section>`;
  }

  // =====================================================
  // NOTES
  // =====================================================
  const notesEls = {
    table: document.getElementById('notesTable'),
    filterCards: document.getElementById('noteFilterCards'),
    search: document.getElementById('noteSearch'),
    searchBtn: document.getElementById('noteSearchBtn'),
    pager: document.getElementById('notesPager'),
  };

  function notesEmptyHtml() {
    const s = state.notes;
    if (s.q) {
      return `<div class="admin-empty"><p>No notes match "${esc(s.q)}".</p><div class="admin-empty__actions"><button type="button" class="btn btn--outline btn--sm" data-empty-note-clear>Clear search</button></div></div>`;
    }
    if (s.status === 'pending') {
      return '<div class="admin-empty"><p>No pending notes. Everything has been reviewed.</p><div class="admin-empty__actions"><button type="button" class="btn btn--outline btn--sm" data-empty-note-filter="published">View published notes</button></div></div>';
    }
    if (s.status === 'published') return '<p class="admin-empty">No published notes yet.</p>';
    if (s.status === 'rejected') return '<p class="admin-empty">No rejected notes.</p>';
    return '<p class="admin-empty">No notes yet.</p>';
  }

  function renderNotesTable() {
    const s = state.notes;
    if (s.loading && !s.items.length) {
      notesEls.table.innerHTML = '<p class="admin-empty">Loading notes&hellip;</p>';
      return;
    }
    if (!s.items.length) {
      notesEls.table.innerHTML = notesEmptyHtml();
    } else {
      notesEls.table.innerHTML = `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Uploader</th>
                <th scope="col">Subject / School / Grade</th>
                <th scope="col">Date</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${s.items.map((n) => {
                const author = (n.users && n.users.user_name) || 'Unknown';
                const school = (n.schools && n.schools.school_name) || 'No school';
                const subject = (n.subjects && n.subjects.subject_name) || 'No subject';
                const status = n.status || 'pending';
                const titleText = esc(n.title || 'Untitled note');
                const titleHtml = status === 'published'
                  ? `<a class="admin-table__link" href="document-viewer.html?id=${encodeURIComponent(n.id)}">${titleText}</a>`
                  : `<span class="admin-table__title">${titleText}</span>`;
                const actions = [];
                if (status !== 'published') {
                  actions.push(`<button type="button" class="btn btn--primary btn--sm" data-note-action="published" data-id="${esc(n.id)}">Approve</button>`);
                }
                if (status !== 'rejected') {
                  actions.push(`<button type="button" class="btn btn--outline btn--sm" data-note-action="rejected" data-id="${esc(n.id)}">Reject</button>`);
                }
                actions.push(`<button type="button" class="btn btn--outline btn--sm admin-btn--warning" data-note-archive="${esc(n.id)}">Archive</button>`);
                return `
                  <tr>
                    <td>
                      ${titleHtml}
                      <span class="admin-table__sub">#${esc(n.id)}</span>
                    </td>
                    <td>${esc(author)}</td>
                    <td>
                      ${esc(subject)}
                      <span class="admin-table__sub">${esc(school)} · ${esc(n.grade_level || '—')}</span>
                    </td>
                    <td>${esc(formatDate(n.created_at))}</td>
                    <td><span class="admin-pill admin-pill--${esc(status)}">${esc(status)}</span></td>
                    <td><div class="admin-table__actions">${actions.join('')}</div></td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`;
    }

    if (notesEls.pager) renderNumberedPager(notesEls.pager, s);
  }

  function renderNoteCounts(counts) {
    if (!counts) return;
    notesEls.filterCards && notesEls.filterCards.querySelectorAll('[data-note-count]').forEach((el) => {
      const key = el.getAttribute('data-note-count');
      el.textContent = String(counts[key] ?? 0);
    });
  }

  async function loadNotes(reset) {
    const s = state.notes;
    const reqId = ++s.reqId;
    s.loading = true;
    if (reset) s.offset = 0;
    if (reset) renderNotesTable();
    try {
      const params = new URLSearchParams({ status: s.status, limit: PAGE_LIMIT, offset: s.offset });
      if (s.q) params.set('q', s.q);
      const data = await api.get(`/admin/notes?${params.toString()}`, { auth: true });
      if (reqId !== s.reqId) return;
      s.items = Array.isArray(data.notes) ? data.notes : [];
      s.total = (data.pagination && data.pagination.total) || 0;
      s.hasMore = Boolean(data.pagination && data.pagination.has_more);
      s.counts = data.counts || null;
      state.loaded.notes = true;
      renderNoteCounts(s.counts);
    } catch (err) {
      if (err && err.status === 403) { showGate('Admins only', 'This account does not have admin access.', false); return; }
      if (reqId !== s.reqId) return;
      s.items = [];
      notesEls.table.innerHTML = `<p class="admin-empty">${esc(errMessage(err, 'Could not load notes.'))}</p>`;
    } finally {
      if (reqId === s.reqId) {
        s.loading = false;
        renderNotesTable();
      }
    }
  }

  function setNoteFilter(status) {
    if (!['pending', 'published', 'rejected', 'all'].includes(status)) return;
    state.notes.status = status;
    if (notesEls.filterCards) {
      notesEls.filterCards.querySelectorAll('[data-note-status-filter]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.getAttribute('data-note-status-filter') === status);
      });
    }
    loadNotes(true);
  }

  async function noteAction(id, status, btn) {
    const note = state.notes.items.find((n) => String(n.id) === String(id));
    const title = (note && note.title) || 'Untitled note';
    const opts = status === 'published'
      ? {
          title: 'Approve this note?',
          message: `"${title}" will be published to the public feed. You can reject it later if needed.`,
          confirmLabel: 'Approve & publish',
          busyLabel: 'Publishing…',
          tone: 'primary',
          errorFallback: 'Could not publish the note.',
        }
      : {
          title: 'Reject this note?',
          message: `"${title}" will be hidden from the public feed. You can approve it later.`,
          confirmLabel: 'Reject note',
          busyLabel: 'Rejecting…',
          tone: 'warning',
          errorFallback: 'Could not reject the note.',
        };
    await openAdminModal({
      ...opts,
      onConfirm: async () => {
        const key = `note:${id}:${status}`;
        if (!beginBusy(key, btn)) throw new Error('This action is already in progress.');
        try {
          const res = await api.patch(`/admin/notes/${encodeURIComponent(id)}/status`, { status }, { auth: true });
          flash(res.message || 'Note updated.', false);
          await reloadList(loadNotes, state.notes);
          state.loaded.dashboard = false;
        } finally {
          endBusy(key, btn);
        }
      },
    });
  }

  async function archiveNote(id, btn) {
    const note = state.notes.items.find((n) => String(n.id) === String(id));
    const title = (note && note.title) || 'Untitled note';
    await openAdminModal({
      title: 'Archive this note?',
      message: `"${title}" will be removed from public view and can be restored from the Archive tab.`,
      confirmLabel: 'Archive note',
      busyLabel: 'Archiving…',
      tone: 'warning',
      errorFallback: 'Could not archive the note.',
      onConfirm: async () => {
        const key = `archive-note:${id}`;
        if (!beginBusy(key, btn)) throw new Error('This action is already in progress.');
        try {
          await api.patch(`/admin/notes/${encodeURIComponent(id)}/archive`, {}, { auth: true });
          flash('Note archived.', false);
          await reloadList(loadNotes, state.notes);
          state.loaded.archive = false;
          state.loaded.dashboard = false;
        } finally {
          endBusy(key, btn);
        }
      },
    });
  }

  // =====================================================
  // REPORTS
  // =====================================================
  const reportsEls = {
    table: document.getElementById('reportsTable'),
    filterCards: document.getElementById('reportFilterCards'),
    type: document.getElementById('reportType'),
    pager: document.getElementById('reportsPager'),
  };

  function targetCell(r) {
    const t = r.target;
    if (!t) {
      return `<span class="admin-table__missing">${esc(r.target_type || 'item')} #${esc(r.target_id)} was deleted or is missing.</span>`;
    }
    const archivedLabel = t.archived ? ' <span class="admin-pill admin-pill--rejected">archived</span>' : '';
    if (t.type === 'note') {
      return `<a class="admin-table__link" href="document-viewer.html?id=${encodeURIComponent(t.id)}">Note #${esc(t.id)}: ${esc(t.title || 'Untitled')}</a>${archivedLabel}`;
    }
    if (t.type === 'question') {
      return `<a class="admin-table__link" href="question.html?id=${encodeURIComponent(t.question_id)}">Question #${esc(t.question_id)}: ${esc(t.title || 'Untitled')}</a>${archivedLabel}`;
    }
    const qid = t.question_id != null ? t.question_id : '';
    const archivedLabel2 = t.archived ? ' <span class="admin-pill admin-pill--rejected">archived</span>' : '';
    return `
      <a class="admin-table__link" href="question.html?id=${encodeURIComponent(qid)}">Answer #${esc(t.id)} on Question #${esc(qid)}</a>${archivedLabel2}
      <span class="admin-table__sub">${esc(t.content_preview || '')}</span>`;
  }

  function reportsEmptyHtml() {
    const s = state.reports;
    if (s.targetType) {
      return `<div class="admin-empty"><p>No ${esc(s.status === 'all' ? '' : s.status + ' ')}reports for this target type.</p><div class="admin-empty__actions"><button type="button" class="btn btn--outline btn--sm" data-empty-report-clear-type>Show all types</button></div></div>`;
    }
    if (s.status === 'pending') {
      return '<div class="admin-empty"><p>No pending reports. Nothing is waiting for review.</p><div class="admin-empty__actions"><button type="button" class="btn btn--outline btn--sm" data-empty-report-filter="resolved">View resolved reports</button></div></div>';
    }
    if (s.status === 'resolved') return '<p class="admin-empty">No resolved reports yet.</p>';
    if (s.status === 'dismissed') return '<p class="admin-empty">No dismissed reports.</p>';
    return '<p class="admin-empty">No reports yet.</p>';
  }

  function renderReportsTable() {
    const s = state.reports;
    if (s.loading && !s.items.length) {
      reportsEls.table.innerHTML = '<p class="admin-empty">Loading reports&hellip;</p>';
      return;
    }
    if (!s.items.length) {
      reportsEls.table.innerHTML = reportsEmptyHtml();
    } else {
      reportsEls.table.innerHTML = `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th scope="col">Reporter</th>
                <th scope="col">Reason</th>
                <th scope="col">Target</th>
                <th scope="col">Date</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${s.items.map((r) => {
                const status = r.status || 'pending';
                const reporter = (r.reporter && r.reporter.user_name) || `User #${r.reporter_id ?? '?'}`;
                const actions = status === 'pending'
                  ? `<button type="button" class="btn btn--primary btn--sm" data-report-action="resolved" data-id="${esc(r.id)}">Resolve</button>
                     <button type="button" class="btn btn--outline btn--sm" data-report-action="dismissed" data-id="${esc(r.id)}">Dismiss</button>`
                  : '<span class="admin-table__muted">No actions</span>';
                return `
                  <tr>
                    <td>${esc(reporter)}<span class="admin-table__sub">Report #${esc(r.id)}</span></td>
                    <td>${esc(r.reason || 'No reason given')}</td>
                    <td>${targetCell(r)}</td>
                    <td>${esc(formatDate(r.created_at))}${r.resolved_at ? `<span class="admin-table__sub">${esc(status)} ${esc(formatDate(r.resolved_at))}</span>` : ''}</td>
                    <td><span class="admin-pill admin-pill--${esc(status)}">${esc(status)}</span></td>
                    <td><div class="admin-table__actions">${actions}</div></td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`;
    }

    if (reportsEls.pager) renderNumberedPager(reportsEls.pager, s);
  }

  function renderReportCounts(counts) {
    if (!counts) return;
    reportsEls.filterCards && reportsEls.filterCards.querySelectorAll('[data-report-count]').forEach((el) => {
      const key = el.getAttribute('data-report-count');
      el.textContent = String(counts[key] ?? 0);
    });
  }

  async function loadReports(reset) {
    const s = state.reports;
    const reqId = ++s.reqId;
    s.loading = true;
    if (reset) s.offset = 0;
    if (reset) renderReportsTable();
    try {
      const params = new URLSearchParams({ status: s.status, limit: PAGE_LIMIT, offset: s.offset });
      if (s.targetType) params.set('target_type', s.targetType);
      const data = await api.get(`/admin/reports?${params.toString()}`, { auth: true });
      if (reqId !== s.reqId) return;
      s.items = Array.isArray(data.reports) ? data.reports : [];
      s.total = (data.pagination && data.pagination.total) || 0;
      s.hasMore = Boolean(data.pagination && data.pagination.has_more);
      s.counts = data.counts || null;
      state.loaded.reports = true;
      renderReportCounts(s.counts);
    } catch (err) {
      if (err && err.status === 403) { showGate('Admins only', 'This account does not have admin access.', false); return; }
      if (reqId !== s.reqId) return;
      s.items = [];
      reportsEls.table.innerHTML = `<p class="admin-empty">${esc(errMessage(err, 'Could not load reports.'))}</p>`;
    } finally {
      if (reqId === s.reqId) {
        s.loading = false;
        renderReportsTable();
      }
    }
  }

  function setReportFilter(status) {
    if (!['pending', 'resolved', 'dismissed', 'all'].includes(status)) return;
    state.reports.status = status;
    if (reportsEls.filterCards) {
      reportsEls.filterCards.querySelectorAll('[data-report-status-filter]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.getAttribute('data-report-status-filter') === status);
      });
    }
    loadReports(true);
  }

  async function reportAction(id, status, btn) {
    const reportLabel = `Report #${id}`;
    const opts = status === 'resolved'
      ? {
          title: 'Resolve this report?',
          message: `${reportLabel} will be marked as resolved. The reported content will not be changed.`,
          confirmLabel: 'Resolve report',
          busyLabel: 'Resolving…',
          tone: 'primary',
          errorFallback: 'Could not update the report.',
        }
      : {
          title: 'Dismiss this report?',
          message: `${reportLabel} will be marked as dismissed. No action will be taken on the reported content.`,
          confirmLabel: 'Dismiss report',
          busyLabel: 'Dismissing…',
          tone: 'neutral',
          errorFallback: 'Could not update the report.',
        };
    await openAdminModal({
      ...opts,
      onConfirm: async () => {
        const key = `report:${id}:${status}`;
        if (!beginBusy(key, btn)) throw new Error('This action is already in progress.');
        try {
          const res = await api.patch(`/admin/reports/${encodeURIComponent(id)}`, { status }, { auth: true });
          flash(res.message || 'Report updated.', false);
          await reloadList(loadReports, state.reports);
          state.loaded.dashboard = false;
        } finally {
          endBusy(key, btn);
        }
      },
    });
  }

  // =====================================================
  // USERS
  // =====================================================
  const usersEls = {
    table: document.getElementById('usersTable'),
    countCards: document.getElementById('userCountCards'),
    search: document.getElementById('userSearch'),
    role: document.getElementById('userRole'),
    status: document.getElementById('userStatus'),
    searchBtn: document.getElementById('userSearchBtn'),
    pager: document.getElementById('usersPager'),
  };
  const qandaEls = {
    table: document.getElementById('qandaTable'),
    search: document.getElementById('qaSearch'),
    searchBtn: document.getElementById('qaSearchBtn'),
    subtab: document.getElementById('qaSubtab'),
    status: document.getElementById('qaStatus'),
    statusField: document.getElementById('qaStatusField'),
    pager: document.getElementById('qandaPager'),
  };
  const archiveEls = {
    table: document.getElementById('archiveTable'),
    search: document.getElementById('archiveSearch'),
    searchBtn: document.getElementById('archiveSearchBtn'),
    type: document.getElementById('archiveType'),
    pager: document.getElementById('archivePager'),
  };

  function usersEmptyHtml() {
    const s = state.users;
    if (s.q || s.role || s.status) {
      return '<div class="admin-empty"><p>No users match these filters.</p><div class="admin-empty__actions"><button type="button" class="btn btn--outline btn--sm" data-empty-user-clear>Clear filters</button></div></div>';
    }
    return '<p class="admin-empty">No users yet.</p>';
  }

  function renderUsersTable() {
    const s = state.users;
    if (s.loading && !s.items.length) {
      usersEls.table.innerHTML = '<p class="admin-empty">Loading users&hellip;</p>';
      return;
    }
    if (!s.items.length) {
      usersEls.table.innerHTML = usersEmptyHtml();
    } else {
      usersEls.table.innerHTML = `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead>
              <tr>
                <th scope="col">Username</th>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
                <th scope="col">Joined</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${s.items.map((u) => {
                const role = u.role || 'viewer';
                const status = u.account_status || 'active';
                const isAdminTarget = role === 'admin';
                const isSelf = state.adminId != null && u.id === state.adminId;
                const locked = isAdminTarget || isSelf;

                const roleControl = locked
                  ? `<span class="admin-pill admin-pill--${esc(role)}">${esc(role)}</span>`
                  : `<div class="admin-table__actions">
                       <span class="admin-pill admin-pill--${esc(role)}">${esc(role)}</span>
                       <button type="button" class="btn btn--outline btn--sm" data-user-role-edit="${esc(u.id)}">Change role</button>
                     </div>`;

                let statusControl;
                if (locked) {
                  statusControl = '<span class="admin-table__muted">Protected</span>';
                } else if (status === 'suspended') {
                  statusControl = `<button type="button" class="btn btn--primary btn--sm" data-user-status-action="active" data-id="${esc(u.id)}">Activate</button>`;
                } else {
                  statusControl = `<button type="button" class="btn btn--outline btn--sm admin-btn--danger" data-user-status-action="suspended" data-id="${esc(u.id)}">Suspend</button>`;
                }

                return `
                  <tr>
                    <td>
                      <span class="admin-table__title">${esc(u.user_name || `User #${u.id}`)}</span>
                      ${isSelf ? '<span class="admin-table__you"> (you)</span>' : ''}
                      <span class="admin-table__sub">#${esc(u.id)}</span>
                    </td>
                    <td>${esc(u.email || 'No email')}</td>
                    <td>${roleControl}</td>
                    <td><span class="admin-pill admin-pill--${esc(status)}">${esc(status)}</span></td>
                    <td>${esc(formatDate(u.created_at))}</td>
                    <td><div class="admin-table__actions">${statusControl}</div></td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`;
    }

    if (usersEls.pager) renderNumberedPager(usersEls.pager, s);
  }

  function renderUserCounts(counts) {
    if (!counts) return;
    const roles = counts.roles || {};
    const statuses = counts.statuses || {};
    usersEls.countCards && usersEls.countCards.querySelectorAll('[data-user-role-count]').forEach((el) => {
      el.textContent = String(roles[el.getAttribute('data-user-role-count')] ?? 0);
    });
    usersEls.countCards && usersEls.countCards.querySelectorAll('[data-user-status-count]').forEach((el) => {
      el.textContent = String(statuses[el.getAttribute('data-user-status-count')] ?? 0);
    });
  }

  async function loadUsers(reset) {
    const s = state.users;
    const reqId = ++s.reqId;
    s.loading = true;
    if (reset) s.offset = 0;
    if (reset) renderUsersTable();
    try {
      const params = new URLSearchParams({ limit: PAGE_LIMIT, offset: s.offset });
      if (s.q) params.set('q', s.q);
      if (s.role) params.set('role', s.role);
      if (s.status) params.set('status', s.status);
      const data = await api.get(`/admin/users?${params.toString()}`, { auth: true });
      if (reqId !== s.reqId) return;
      s.items = Array.isArray(data.users) ? data.users : [];
      s.total = (data.pagination && data.pagination.total) || 0;
      s.hasMore = Boolean(data.pagination && data.pagination.has_more);
      s.counts = data.counts || null;
      state.loaded.users = true;
      renderUserCounts(s.counts);
    } catch (err) {
      if (err && err.status === 403) { showGate('Admins only', 'This account does not have admin access.', false); return; }
      if (reqId !== s.reqId) return;
      s.items = [];
      usersEls.table.innerHTML = `<p class="admin-empty">${esc(errMessage(err, 'Could not load users.'))}</p>`;
    } finally {
      if (reqId === s.reqId) {
        s.loading = false;
        renderUsersTable();
      }
    }
  }

  async function changeUserStatus(id, status, btn) {
    const user = state.users.items.find((u) => String(u.id) === String(id));
    const username = (user && user.user_name) || 'this account';
    const opts = status === 'active'
      ? {
          title: 'Reactivate this account?',
          message: `${username} will be able to sign in and use the app again.`,
          confirmLabel: 'Reactivate',
          busyLabel: 'Reactivating…',
          tone: 'primary',
          errorFallback: 'Could not update the account status.',
        }
      : {
          title: 'Suspend this account?',
          message: `${username} will immediately lose access and be blocked from signing in.`,
          confirmLabel: 'Suspend account',
          busyLabel: 'Suspending…',
          tone: 'danger',
          errorFallback: 'Could not update the account status.',
        };
    await openAdminModal({
      ...opts,
      onConfirm: async () => {
        const key = `user-status:${id}`;
        if (!beginBusy(key, btn)) throw new Error('This action is already in progress.');
        try {
          const res = await api.patch(`/admin/users/${encodeURIComponent(id)}/status`, { status }, { auth: true });
          flash(res.message || 'Account status updated.', false);
          await reloadList(loadUsers, state.users);
          state.loaded.dashboard = false;
        } finally {
          endBusy(key, btn);
        }
      },
    });
  }

  function openUserRoleModal(id, btn) {
    const user = state.users.items.find((u) => String(u.id) === String(id));
    const username = (user && user.user_name) || 'this account';
    const currentRole = (user && user.role) || 'viewer';
    const content = document.createElement('div');
    const tmpl = document.getElementById('adminRoleTemplate');
    if (tmpl) content.appendChild(tmpl.content.cloneNode(true));
    const radios = content.querySelectorAll('input[name="adminRole"]');
    let checked = false;
    radios.forEach((r) => {
      if (r.value === currentRole) { r.checked = true; checked = true; }
    });
    if (!checked && radios.length) radios[0].checked = true;
    const focusTarget = content.querySelector('input[name="adminRole"]:checked') || content.querySelector('input[name="adminRole"]');
    return openAdminModal({
      title: `Change role for ${username}`,
      message: `Current role: ${currentRole}. Choose a new role below.`,
      content: content,
      confirmLabel: 'Change role',
      busyLabel: 'Changing…',
      tone: 'warning',
      errorFallback: 'Could not update the role.',
      initialFocus: focusTarget,
      onConfirm: async () => {
        const selected = content.querySelector('input[name="adminRole"]:checked');
        const role = selected ? selected.value : currentRole;
        await applyUserRole(id, role, btn);
      },
    });
  }

  async function applyUserRole(id, role, btn) {
    if (!ASSIGNABLE_ROLES.includes(role)) {
      throw new Error('Role must be viewer, limited, or verified.');
    }
    const key = `user-role:${id}`;
    if (!beginBusy(key, btn)) throw new Error('This action is already in progress.');
    try {
      const res = await api.patch(`/admin/users/${encodeURIComponent(id)}/role`, { role }, { auth: true });
      flash(res.message || 'Role updated.', false);
      await reloadList(loadUsers, state.users);
      state.loaded.dashboard = false;
    } catch (err) {
      await reloadList(loadUsers, state.users);
      throw err;
    } finally {
      endBusy(key, btn);
    }
  }

  // =====================================================
  // Q&A DASHBOARD
  // =====================================================
  function renderQandaTable() {
    const s = state.qanda;
    if (s.loading && !s.items.length) {
      qandaEls.table.innerHTML = '<p class="admin-empty">Loading&hellip;</p>';
      return;
    }
    if (!s.items.length) {
      qandaEls.table.innerHTML = '<p class="admin-empty">No items found.</p>';
    } else if (s.subtab === 'questions') {
      qandaEls.table.innerHTML = `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead><tr><th>Title</th><th>Author</th><th>Status</th><th>Answers</th><th>Likes</th><th>Date</th><th>Actions</th></tr></thead>
            <tbody>
              ${s.items.map((q) => `
                <tr>
                  <td><a class="admin-table__link" href="question.html?id=${encodeURIComponent(q.id)}">${esc(q.title || 'Untitled')}</a></td>
                  <td>${esc(q.author || 'Unknown')}</td>
                  <td><span class="admin-pill admin-pill--${esc(q.status || 'unanswered')}">${esc(q.status || 'unanswered')}</span></td>
                  <td>${esc(q.answers_count || 0)}</td>
                  <td>${esc(q.likes_count || 0)}</td>
                  <td>${esc(formatDate(q.created_at))}</td>
                  <td><div class="admin-table__actions"><button type="button" class="btn btn--outline btn--sm admin-btn--warning" data-qa-archive-question="${esc(q.id)}">Archive</button></div></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    } else {
      qandaEls.table.innerHTML = `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead><tr><th>Snippet</th><th>Author</th><th>Parent question</th><th>Accepted</th><th>Likes</th><th>Date</th><th>Actions</th></tr></thead>
            <tbody>
              ${s.items.map((a) => `
                <tr>
                  <td>${esc(a.content_preview || '')}</td>
                  <td>${esc(a.author || 'Unknown')}</td>
                  <td><a class="admin-table__link" href="question.html?id=${encodeURIComponent(a.question_id)}">${esc(a.question_title || 'Question')}</a></td>
                  <td>${a.is_accepted ? 'Yes' : '—'}</td>
                  <td>${esc(a.likes_count || 0)}</td>
                  <td>${esc(formatDate(a.created_at))}</td>
                  <td><div class="admin-table__actions"><button type="button" class="btn btn--outline btn--sm admin-btn--warning" data-qa-archive-answer="${esc(a.id)}">Archive</button></div></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    }
    if (qandaEls.pager) renderNumberedPager(qandaEls.pager, s);
  }

  function renderQandaCounts(counts) {
    if (!counts) return;
    document.querySelectorAll('[data-qa-count]').forEach((el) => {
      const key = el.getAttribute('data-qa-count');
      const map = { questions: counts.total, unanswered: counts.unanswered, answered: counts.answered, answers: counts.answers };
      el.textContent = String(map[key] ?? 0);
    });
  }

  async function loadQanda(reset) {
    const s = state.qanda;
    const reqId = ++s.reqId;
    s.loading = true;
    if (reset) s.offset = 0;
    if (reset) renderQandaTable();
    try {
      if (s.subtab === 'questions') {
        const params = new URLSearchParams({ status: s.status || 'all', limit: PAGE_LIMIT, offset: s.offset });
        if (s.q) params.set('q', s.q);
        const data = await api.get(`/admin/questions?${params.toString()}`, { auth: true });
        if (reqId !== s.reqId) return;
        s.items = Array.isArray(data.questions) ? data.questions : [];
        s.total = (data.pagination && data.pagination.total) || s.items.length;
        s.hasMore = Boolean(data.pagination && data.pagination.has_more);
        s.counts = data.counts || s.counts;
        state.loaded.qandaQuestions = true;
      } else {
        const params = new URLSearchParams({ limit: PAGE_LIMIT, offset: s.offset });
        if (s.q) params.set('q', s.q);
        const data = await api.get(`/admin/answers?${params.toString()}`, { auth: true });
        if (reqId !== s.reqId) return;
        s.items = Array.isArray(data.answers) ? data.answers : [];
        s.total = (data.pagination && data.pagination.total) || s.items.length;
        s.hasMore = Boolean(data.pagination && data.pagination.has_more);
        state.loaded.qandaAnswers = true;
      }
      // Always refresh count cards from the questions endpoint.
      try {
        const cdata = await api.get(`/admin/questions?status=all&limit=1&offset=0`, { auth: true });
        if (reqId !== s.reqId) return;
        s.counts = cdata.counts || s.counts;
      } catch (e) { /* ignore */ }
      if (reqId !== s.reqId) return;
      renderQandaCounts(s.counts);
    } catch (err) {
      if (err && err.status === 403) { showGate('Admins only', 'This account does not have admin access.', false); return; }
      if (reqId !== s.reqId) return;
      s.items = [];
      qandaEls.table.innerHTML = `<p class="admin-empty">${esc(errMessage(err, 'Could not load Q&A.'))}</p>`;
    } finally {
      if (reqId === s.reqId) {
        s.loading = false;
        renderQandaTable();
      }
    }
  }

  // =====================================================
  // ARCHIVE
  // =====================================================
  function archiveDetails(it) {
    const c = it.context || {};
    if (it.type === 'note') {
      return `Status: ${c.status || 'unknown'}; ${c.has_file ? 'has file' : 'no file'}`;
    }
    if (it.type === 'question') {
      return `Status: ${c.status || 'unknown'}`;
    }
    const parent = c.question_title || `Question #${c.question_id || ''}`;
    const parentState = c.question_archived ? ' (parent archived)' : '';
    const accepted = c.is_accepted ? 'accepted' : 'not accepted';
    return `Parent: ${parent}${parentState}; ${accepted}; ${c.likes_count || 0} likes`;
  }

  function renderArchiveTable() {
    const s = state.archive;
    if (s.loading && !s.items.length) {
      archiveEls.table.innerHTML = '<p class="admin-empty">Loading&hellip;</p>';
      return;
    }
    if (!s.items.length) {
      archiveEls.table.innerHTML = '<p class="admin-empty">No archived items.</p>';
    } else {
      archiveEls.table.innerHTML = `
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead><tr><th>Type</th><th>Item</th><th>Author</th><th>Archived date</th><th>Archived by</th><th>Details</th><th>Actions</th></tr></thead>
            <tbody>
              ${s.items.map((it) => `
                <tr>
                  <td><span class="admin-pill admin-pill--${esc(it.type)}">${esc(it.type)}</span></td>
                  <td>${esc(it.title || '')}</td>
                  <td>${esc(it.author || 'Unknown')}</td>
                  <td>${esc(formatDate(it.archived_at))}</td>
                  <td>${esc((it.archived_by && it.archived_by.user_name) || 'Unknown')}</td>
                  <td>${esc(archiveDetails(it))}</td>
                  <td><div class="admin-table__actions">
                    <button type="button" class="btn btn--outline btn--sm" data-archive-restore="${esc(it.type)}:${esc(it.id)}" ${it.type === 'answer' && it.context && it.context.question_archived ? 'disabled title="Restore the parent question first."' : ''}>Restore</button>
                    <button type="button" class="btn btn--outline btn--sm admin-btn--danger" data-archive-purge="${esc(it.type)}:${esc(it.id)}">Delete permanently</button>
                  </div></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>`;
    }
    if (archiveEls.pager) renderNumberedPager(archiveEls.pager, s);
  }

  async function loadArchive(reset) {
    const s = state.archive;
    const reqId = ++s.reqId;
    s.loading = true;
    if (reset) s.offset = 0;
    if (reset) renderArchiveTable();
    try {
      const params = new URLSearchParams({ type: s.type, limit: PAGE_LIMIT, offset: s.offset });
      if (s.q) params.set('q', s.q);
      const data = await api.get(`/admin/archive?${params.toString()}`, { auth: true });
      s.items = Array.isArray(data.items) ? data.items : [];
      s.total = (data.pagination && data.pagination.total) || 0;
      s.hasMore = Boolean(data.pagination && data.pagination.has_more);
      s.counts = data.counts || null;
      if (s.counts && archiveEls.type) {
        Array.from(archiveEls.type.options).forEach((opt) => {
          const base = opt.value === 'all' ? 'All' : opt.value.charAt(0).toUpperCase() + opt.value.slice(1) + 's';
          const count = s.counts[opt.value];
          opt.textContent = typeof count === 'number' ? `${base} (${count})` : base;
        });
        archiveEls.type.refreshCselect?.();
      }
      state.loaded.archive = true;
    } catch (err) {
      if (err && err.status === 403) { showGate('Admins only', 'This account does not have admin access.', false); return; }
      if (reqId !== s.reqId) return;
      s.items = [];
      archiveEls.table.innerHTML = `<p class="admin-empty">${esc(errMessage(err, 'Could not load archive.'))}</p>`;
    } finally {
      if (reqId === s.reqId) {
        s.loading = false;
        renderArchiveTable();
      }
    }
  }

  async function archiveAction(type, id, btn, mode) {
    const key = `${mode}-${type}-${id}`;
    if (mode === 'restore') {
      await openAdminModal({
        title: 'Restore this item?',
        message: 'It will return to public view.',
        confirmLabel: 'Restore',
        busyLabel: 'Restoring…',
        tone: 'warning',
        errorFallback: 'Could not restore item.',
        onConfirm: async () => {
          if (!beginBusy(key, btn)) throw new Error('This action is already in progress.');
          try {
            await api.post(`/admin/archive/${encodeURIComponent(type)}/${encodeURIComponent(id)}/restore`, {}, { auth: true });
            flash('Item restored.', false);
            await reloadList(loadArchive, state.archive);
            state.loaded.dashboard = false;
            state.loaded.notes = false;
            state.loaded.qandaQuestions = false;
            state.loaded.qandaAnswers = false;
          } finally {
            endBusy(key, btn);
          }
        },
      });
      return;
    }

    await openAdminModal({
      title: 'Delete permanently?',
      message: 'This cannot be undone. Notes also delete the uploaded file.',
      confirmLabel: 'Delete permanently',
      busyLabel: 'Deleting…',
      tone: 'danger',
      errorFallback: 'Could not delete item.',
      onConfirm: async () => {
        if (!beginBusy(key, btn)) throw new Error('This action is already in progress.');
        try {
          const data = await api.delete(`/admin/archive/${encodeURIComponent(type)}/${encodeURIComponent(id)}`, { auth: true });
          if (data && data.storage_cleanup === false) {
            flash((data.message || 'Item permanently deleted.') + ' File cleanup failed.', true);
          } else {
            flash((data && data.message) || 'Item permanently deleted.', false);
          }
          await reloadList(loadArchive, state.archive);
          state.loaded.dashboard = false;
          state.loaded.notes = false;
          state.loaded.qandaQuestions = false;
          state.loaded.qandaAnswers = false;
        } finally {
          endBusy(key, btn);
        }
      },
    });
  }

  async function archiveQandaQuestion(id, btn) {
    const q = state.qanda.items.find((x) => String(x.id) === String(id));
    const title = (q && q.title) || 'Question';
    await openAdminModal({
      title: 'Archive this question?',
      message: `"${title}" will move to Archive and can be restored there. Its answers leave public view but are not archived.`,
      confirmLabel: 'Archive question',
      busyLabel: 'Archiving…',
      tone: 'warning',
      errorFallback: 'Could not archive the question.',
      onConfirm: async () => {
        const key = `archive-q:${id}`;
        if (!beginBusy(key, btn)) throw new Error('This action is already in progress.');
        try {
          await api.patch(`/admin/questions/${encodeURIComponent(id)}/archive`, {}, { auth: true });
          flash('Question archived.', false);
          await reloadList(loadQanda, state.qanda);
          state.loaded.archive = false;
          state.loaded.dashboard = false;
        } finally {
          endBusy(key, btn);
        }
      },
    });
  }

  async function archiveQandaAnswer(id, btn) {
    const a = state.qanda.items.find((x) => String(x.id) === String(id));
    await openAdminModal({
      title: 'Archive this answer?',
      message: 'This answer will leave public view and move to Archive where it can be restored.',
      confirmLabel: 'Archive answer',
      busyLabel: 'Archiving…',
      tone: 'warning',
      errorFallback: 'Could not archive the answer.',
      onConfirm: async () => {
        const key = `archive-a:${id}`;
        if (!beginBusy(key, btn)) throw new Error('This action is already in progress.');
        try {
          await api.patch(`/admin/answers/${encodeURIComponent(id)}/archive`, {}, { auth: true });
          flash('Answer archived.', false);
          await reloadList(loadQanda, state.qanda);
          state.loaded.archive = false;
          state.loaded.dashboard = false;
        } finally {
          endBusy(key, btn);
        }
      },
    });
  }

  // =====================================================
  // EVENT WIRING (only after admin check passes)
  // =====================================================
  function bindEvents() {
    // Tabs
    tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => setTab(btn.getAttribute('data-tab'), true));
    });

    // Dashboard: range switch + needs-attention cards. Delegated once on the
    // persistent wrapper (its inner HTML is replaced on every stats render).
    dashEls.wrapper && dashEls.wrapper.addEventListener('click', (e) => {
      const rangeBtn = e.target.closest('[data-dashboard-range]');
      if (rangeBtn) {
        const next = Number(rangeBtn.getAttribute('data-dashboard-range'));
        if (!DASHBOARD_RANGES.includes(next) || next === state.dashboardRange) return;
        state.dashboardRange = next;
        dashEls.wrapper.querySelectorAll('[data-dashboard-range]').forEach((b) => {
          b.setAttribute('aria-pressed', b === rangeBtn ? 'true' : 'false');
        });
        loadStats();
        return;
      }
      const chip = e.target.closest('[data-chip-tab]');
      if (!chip) return;
      const tab = chip.getAttribute('data-chip-tab');
      const status = chip.getAttribute('data-chip-status') || 'pending';
      if (tab === 'notes') {
        state.notes.q = '';
        if (notesEls.search) notesEls.search.value = '';
        state.notes.status = status;
        if (notesEls.filterCards) {
          notesEls.filterCards.querySelectorAll('[data-note-status-filter]').forEach((b) => {
            b.classList.toggle('is-active', b.getAttribute('data-note-status-filter') === status);
          });
        }
      } else if (tab === 'reports') {
        state.reports.targetType = '';
        if (reportsEls.type) { reportsEls.type.value = ''; reportsEls.type.refreshCselect?.(); }
        state.reports.status = status;
        if (reportsEls.filterCards) {
          reportsEls.filterCards.querySelectorAll('[data-report-status-filter]').forEach((b) => {
            b.classList.toggle('is-active', b.getAttribute('data-report-status-filter') === status);
          });
        }
      }
      setTab(tab, true);
      if (tab === 'notes') loadNotes(true);
      if (tab === 'reports') loadReports(true);
    });

    // Notes
    notesEls.filterCards && notesEls.filterCards.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-note-status-filter]');
      if (btn) setNoteFilter(btn.getAttribute('data-note-status-filter'));
    });
    const noteSearch = () => {
      state.notes.q = (notesEls.search && notesEls.search.value || '').trim().slice(0, 50);
      loadNotes(true);
    };
    notesEls.searchBtn && notesEls.searchBtn.addEventListener('click', noteSearch);
    notesEls.search && notesEls.search.addEventListener('keydown', (e) => { if (e.key === 'Enter') noteSearch(); });
    notesEls.table && notesEls.table.addEventListener('click', (e) => {
      const emptyFilter = e.target.closest('[data-empty-note-filter]');
      if (emptyFilter) {
        state.notes.q = '';
        if (notesEls.search) notesEls.search.value = '';
        setNoteFilter(emptyFilter.getAttribute('data-empty-note-filter'));
        return;
      }
      if (e.target.closest('[data-empty-note-clear]')) {
        state.notes.q = '';
        if (notesEls.search) notesEls.search.value = '';
        loadNotes(true);
        return;
      }
      const statusBtn = e.target.closest('[data-note-action]');
      if (statusBtn) {
        noteAction(statusBtn.getAttribute('data-id'), statusBtn.getAttribute('data-note-action'), statusBtn);
        return;
      }
      const archBtn = e.target.closest('[data-note-archive]');
      if (archBtn) archiveNote(archBtn.getAttribute('data-note-archive'), archBtn).catch((err) => flash(errMessage(err, 'Could not archive note.'), true));
    });

    // Reports
    reportsEls.filterCards && reportsEls.filterCards.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-report-status-filter]');
      if (btn) setReportFilter(btn.getAttribute('data-report-status-filter'));
    });
    reportsEls.type && reportsEls.type.addEventListener('change', () => {
      state.reports.targetType = reportsEls.type.value || '';
      loadReports(true);
    });
    reportsEls.table && reportsEls.table.addEventListener('click', (e) => {
      const emptyFilter = e.target.closest('[data-empty-report-filter]');
      if (emptyFilter) {
        setReportFilter(emptyFilter.getAttribute('data-empty-report-filter'));
        return;
      }
      if (e.target.closest('[data-empty-report-clear-type]')) {
        state.reports.targetType = '';
        if (reportsEls.type) { reportsEls.type.value = ''; reportsEls.type.refreshCselect?.(); }
        loadReports(true);
        return;
      }
      const btn = e.target.closest('[data-report-action]');
      if (btn) reportAction(btn.getAttribute('data-id'), btn.getAttribute('data-report-action'), btn);
    });

    // Users
    const userSearch = () => {
      state.users.q = (usersEls.search && usersEls.search.value || '').trim().slice(0, 50);
      loadUsers(true);
    };
    usersEls.searchBtn && usersEls.searchBtn.addEventListener('click', userSearch);
    usersEls.search && usersEls.search.addEventListener('keydown', (e) => { if (e.key === 'Enter') userSearch(); });
    usersEls.role && usersEls.role.addEventListener('change', () => {
      state.users.role = usersEls.role.value || '';
      loadUsers(true);
    });
    usersEls.status && usersEls.status.addEventListener('change', () => {
      state.users.status = usersEls.status.value || '';
      loadUsers(true);
    });
    usersEls.table && usersEls.table.addEventListener('click', (e) => {
      if (e.target.closest('[data-empty-user-clear]')) {
        state.users.q = '';
        state.users.role = '';
        state.users.status = '';
        if (usersEls.search) usersEls.search.value = '';
        if (usersEls.role) { usersEls.role.value = ''; usersEls.role.refreshCselect?.(); }
        if (usersEls.status) { usersEls.status.value = ''; usersEls.status.refreshCselect?.(); }
        loadUsers(true);
        return;
      }
      const statusBtn = e.target.closest('[data-user-status-action]');
      if (statusBtn) {
        changeUserStatus(statusBtn.getAttribute('data-id'), statusBtn.getAttribute('data-user-status-action'), statusBtn);
        return;
      }
      const roleBtn = e.target.closest('[data-user-role-edit]');
      if (roleBtn) {
        openUserRoleModal(roleBtn.getAttribute('data-user-role-edit'), roleBtn);
        return;
      }
    });

    bindNumberedPager(notesEls.pager, state.notes, (r) => loadNotes(false));
    bindNumberedPager(reportsEls.pager, state.reports, (r) => loadReports(false));
    bindNumberedPager(usersEls.pager, state.users, (r) => loadUsers(false));

    // Q&A
    function syncQaStatusField() {
      const show = (state.qanda.subtab || 'questions') === 'questions';
      if (qandaEls.statusField) qandaEls.statusField.style.display = show ? '' : 'none';
    }
    if (qandaEls.subtab) {
      qandaEls.subtab.addEventListener('change', () => {
        state.qanda.subtab = qandaEls.subtab.value || 'questions';
        state.qanda.offset = 0;
        syncQaStatusField();
        loadQanda(true);
      });
    }
    syncQaStatusField();
    if (qandaEls.status) {
      qandaEls.status.addEventListener('change', () => {
        state.qanda.status = qandaEls.status.value || 'all';
        state.qanda.offset = 0;
        loadQanda(true);
      });
    }
    const qaSearch = () => {
      state.qanda.q = (qandaEls.search && qandaEls.search.value || '').trim().slice(0, 50);
      loadQanda(true);
    };
    qandaEls.searchBtn && qandaEls.searchBtn.addEventListener('click', qaSearch);
    qandaEls.search && qandaEls.search.addEventListener('keydown', (e) => { if (e.key === 'Enter') qaSearch(); });
    bindNumberedPager(qandaEls.pager, state.qanda, (r) => loadQanda(false));
    qandaEls.table && qandaEls.table.addEventListener('click', (e) => {
      const aq = e.target.closest('[data-qa-archive-question]');
      if (aq) { archiveQandaQuestion(aq.getAttribute('data-qa-archive-question'), aq).catch((err) => flash(errMessage(err, 'Could not archive question.'), true)); return; }
      const aa = e.target.closest('[data-qa-archive-answer]');
      if (aa) { archiveQandaAnswer(aa.getAttribute('data-qa-archive-answer'), aa).catch((err) => flash(errMessage(err, 'Could not archive answer.'), true)); return; }
    });

    // Archive
    if (archiveEls.type) {
      archiveEls.type.addEventListener('change', () => {
        state.archive.type = archiveEls.type.value || 'all';
        loadArchive(true);
      });
    }
    const archSearch = () => {
      state.archive.q = (archiveEls.search && archiveEls.search.value || '').trim().slice(0, 50);
      loadArchive(true);
    };
    archiveEls.searchBtn && archiveEls.searchBtn.addEventListener('click', archSearch);
    archiveEls.search && archiveEls.search.addEventListener('keydown', (e) => { if (e.key === 'Enter') archSearch(); });
    bindNumberedPager(archiveEls.pager, state.archive, (r) => loadArchive(false));
    archiveEls.table && archiveEls.table.addEventListener('click', (e) => {
      const restore = e.target.closest('[data-archive-restore]');
      if (restore) {
        const val = restore.getAttribute('data-archive-restore');
        const [type, id] = val.split(':');
        archiveAction(type, id, restore, 'restore').catch((err) => flash(errMessage(err, 'Could not restore item.'), true));
        return;
      }
      const purge = e.target.closest('[data-archive-purge]');
      if (purge) {
        const val = purge.getAttribute('data-archive-purge');
        const [type, id] = val.split(':');
        archiveAction(type, id, purge, 'purge').catch((err) => flash(errMessage(err, 'Could not delete item.'), true));
        return;
      }
    });
  }

  // ---------- Bootstrap ----------
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', checkAccess);
  } else {
    checkAccess();
  }
})();
