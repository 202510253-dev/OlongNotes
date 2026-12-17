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
  const TAB_NAMES = ['dashboard', 'notes', 'reports', 'users'];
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
    loaded: { dashboard: false, notes: false, reports: false, users: false },
    notes: { status: 'pending', q: '', offset: 0, items: [], total: 0, hasMore: false, counts: null, loading: false, reqId: 0 },
    reports: { status: 'pending', targetType: '', offset: 0, items: [], total: 0, hasMore: false, counts: null, loading: false, reqId: 0 },
    users: { q: '', role: '', status: '', offset: 0, items: [], total: 0, hasMore: false, counts: null, loading: false, reqId: 0 },
  };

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
  }

  // =====================================================
  // DASHBOARD
  // =====================================================
  const dashEls = {
    kpis: document.getElementById('dashboardStats'),
    attention: document.getElementById('needsAttention'),
  };

  async function loadStats() {
    if (!dashEls.kpis) return;
    if (!state.loaded.dashboard) {
      dashEls.kpis.innerHTML = '<p class="admin-empty">Loading statistics&hellip;</p>';
    }
    try {
      const s = await api.get('/admin/stats', { auth: true });
      renderStats(s);
      state.loaded.dashboard = true;
    } catch (err) {
      if (err && err.status === 403) { showGate('Admins only', 'This account does not have admin access.', false); return; }
      dashEls.kpis.innerHTML = `<p class="admin-empty">${esc(errMessage(err, 'Could not load statistics.'))}</p>`;
    }
  }

  function renderStats(s) {
    const users = s.users || {};
    const notes = s.notes || {};
    const reports = s.reports || {};

    const cards = [
      { label: 'Total users', value: users.total },
      { label: 'Contributors', value: users.contributors, hint: 'limited, verified, admin' },
      { label: 'Admins', value: users.admins },
      { label: 'Published notes', value: notes.published },
      { label: 'Pending notes', value: notes.pending, warn: (notes.pending || 0) > 0 },
      { label: 'Rejected notes', value: notes.rejected },
      { label: 'Pending reports', value: reports.pending, warn: (reports.pending || 0) > 0 },
      { label: 'Questions', value: s.questions },
      { label: 'Answers', value: s.answers },
      { label: 'Schools', value: s.schools },
      { label: 'Subjects', value: s.subjects },
    ];

    dashEls.kpis.innerHTML = cards.map((c) => `
      <div class="admin-kpi${c.warn ? ' admin-kpi--warn' : ''}">
        <span class="admin-kpi__label">${esc(c.label)}</span>
        <span class="admin-kpi__value">${esc(c.value ?? 0)}</span>
        ${c.hint ? `<span class="admin-kpi__hint">${esc(c.hint)}</span>` : ''}
      </div>`).join('');

    if (dashEls.attention) {
      const chips = [];
      if ((notes.pending || 0) > 0) {
        chips.push(`<button type="button" class="admin-chip" data-chip-tab="notes" data-chip-status="pending">${esc(notes.pending)} pending note${notes.pending === 1 ? '' : 's'} need review</button>`);
      }
      if ((reports.pending || 0) > 0) {
        chips.push(`<button type="button" class="admin-chip" data-chip-tab="reports" data-chip-status="pending">${esc(reports.pending)} pending report${reports.pending === 1 ? '' : 's'} need review</button>`);
      }
      dashEls.attention.innerHTML = chips.join('');
      dashEls.attention.hidden = chips.length === 0;
    }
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
    prev: document.getElementById('notesPrev'),
    next: document.getElementById('notesNext'),
    pageInfo: document.getElementById('notesPageInfo'),
  };

  function renderNotesTable() {
    const s = state.notes;
    if (s.loading && !s.items.length) {
      notesEls.table.innerHTML = '<p class="admin-empty">Loading notes&hellip;</p>';
      return;
    }
    if (!s.items.length) {
      notesEls.table.innerHTML = '<p class="admin-empty">No notes match this filter.</p>';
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
                actions.push(`<button type="button" class="btn btn--outline btn--sm admin-btn--danger" data-note-delete="${esc(n.id)}">Delete</button>`);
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

    if (notesEls.pager) {
      const pages = Math.max(1, Math.ceil((s.total || 0) / PAGE_LIMIT));
      const page = Math.floor(s.offset / PAGE_LIMIT) + 1;
      notesEls.pager.hidden = (s.total || 0) <= PAGE_LIMIT;
      if (notesEls.pageInfo) notesEls.pageInfo.textContent = `Page ${page} of ${pages} (${s.total} total)`;
      if (notesEls.prev) notesEls.prev.disabled = s.offset <= 0 || s.loading;
      if (notesEls.next) notesEls.next.disabled = !s.hasMore || s.loading;
    }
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
    const key = `note:${id}:${status}`;
    if (!beginBusy(key, btn)) return;
    try {
      const res = await api.patch(`/admin/notes/${encodeURIComponent(id)}/status`, { status }, { auth: true });
      flash(res.message || 'Note updated.', false);
      await reloadList(loadNotes, state.notes);
      state.loaded.dashboard = false;
    } catch (err) {
      flash(errMessage(err, 'Could not update the note.'), true);
    } finally {
      endBusy(key, btn);
    }
  }

  async function deleteNote(id, btn) {
    const key = `delete-note:${id}`;
    if (!beginBusy(key, btn)) return;
    try {
      if (!window.confirm('Delete this note and its stored file? This cannot be undone.')) return;
      const res = await api.delete(`/admin/notes/${encodeURIComponent(id)}`, { auth: true });
      flash(res.message || 'Note deleted.', Boolean(res.storage_cleanup === false));
      await reloadList(loadNotes, state.notes);
      state.loaded.dashboard = false;
    } catch (err) {
      flash(errMessage(err, 'Could not delete the note.'), true);
    } finally {
      endBusy(key, btn);
    }
  }

  // =====================================================
  // REPORTS
  // =====================================================
  const reportsEls = {
    table: document.getElementById('reportsTable'),
    filterCards: document.getElementById('reportFilterCards'),
    type: document.getElementById('reportType'),
    pager: document.getElementById('reportsPager'),
    prev: document.getElementById('reportsPrev'),
    next: document.getElementById('reportsNext'),
    pageInfo: document.getElementById('reportsPageInfo'),
  };

  function targetCell(r) {
    const t = r.target;
    if (!t) {
      return `<span class="admin-table__missing">${esc(r.target_type || 'item')} #${esc(r.target_id)} was deleted or is missing.</span>`;
    }
    if (t.type === 'note') {
      return `<a class="admin-table__link" href="document-viewer.html?id=${encodeURIComponent(t.id)}">Note #${esc(t.id)}: ${esc(t.title || 'Untitled')}</a>`;
    }
    if (t.type === 'question') {
      return `<a class="admin-table__link" href="question.html?id=${encodeURIComponent(t.question_id)}">Question #${esc(t.question_id)}: ${esc(t.title || 'Untitled')}</a>`;
    }
    const qid = t.question_id != null ? t.question_id : '';
    return `
      <a class="admin-table__link" href="question.html?id=${encodeURIComponent(qid)}">Answer #${esc(t.id)} on Question #${esc(qid)}</a>
      <span class="admin-table__sub">${esc(t.content_preview || '')}</span>`;
  }

  function renderReportsTable() {
    const s = state.reports;
    if (s.loading && !s.items.length) {
      reportsEls.table.innerHTML = '<p class="admin-empty">Loading reports&hellip;</p>';
      return;
    }
    if (!s.items.length) {
      reportsEls.table.innerHTML = '<p class="admin-empty">No reports match this filter.</p>';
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

    if (reportsEls.pager) {
      const pages = Math.max(1, Math.ceil((s.total || 0) / PAGE_LIMIT));
      const page = Math.floor(s.offset / PAGE_LIMIT) + 1;
      reportsEls.pager.hidden = (s.total || 0) <= PAGE_LIMIT;
      if (reportsEls.pageInfo) reportsEls.pageInfo.textContent = `Page ${page} of ${pages} (${s.total} total)`;
      if (reportsEls.prev) reportsEls.prev.disabled = s.offset <= 0 || s.loading;
      if (reportsEls.next) reportsEls.next.disabled = !s.hasMore || s.loading;
    }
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
    const key = `report:${id}:${status}`;
    if (!beginBusy(key, btn)) return;
    try {
      const res = await api.patch(`/admin/reports/${encodeURIComponent(id)}`, { status }, { auth: true });
      flash(res.message || 'Report updated.', false);
      await reloadList(loadReports, state.reports);
      state.loaded.dashboard = false;
    } catch (err) {
      flash(errMessage(err, 'Could not update the report.'), true);
    } finally {
      endBusy(key, btn);
    }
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
    prev: document.getElementById('usersPrev'),
    next: document.getElementById('usersNext'),
    pageInfo: document.getElementById('usersPageInfo'),
  };

  function renderUsersTable() {
    const s = state.users;
    if (s.loading && !s.items.length) {
      usersEls.table.innerHTML = '<p class="admin-empty">Loading users&hellip;</p>';
      return;
    }
    if (!s.items.length) {
      usersEls.table.innerHTML = '<p class="admin-empty">No users match this filter.</p>';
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

                let roleControl;
                if (locked) {
                  roleControl = `<span class="admin-pill admin-pill--${esc(role)}">${esc(role)}</span>`;
                } else {
                  roleControl = `
                    <div class="admin-table__actions">
                      <select class="admin-select" data-user-role-select="${esc(u.id)}" aria-label="Role for ${esc(u.user_name || u.id)}">
                        ${ASSIGNABLE_ROLES.map((r) => `<option value="${r}"${role === r ? ' selected' : ''}>${r.charAt(0).toUpperCase() + r.slice(1)}</option>`).join('')}
                      </select>
                      <button type="button" class="btn btn--outline btn--sm" data-user-role-apply="${esc(u.id)}">Apply</button>
                    </div>`;
                }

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

    if (usersEls.pager) {
      const pages = Math.max(1, Math.ceil((s.total || 0) / PAGE_LIMIT));
      const page = Math.floor(s.offset / PAGE_LIMIT) + 1;
      usersEls.pager.hidden = (s.total || 0) <= PAGE_LIMIT;
      if (usersEls.pageInfo) usersEls.pageInfo.textContent = `Page ${page} of ${pages} (${s.total} total)`;
      if (usersEls.prev) usersEls.prev.disabled = s.offset <= 0 || s.loading;
      if (usersEls.next) usersEls.next.disabled = !s.hasMore || s.loading;
    }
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
    const key = `user-status:${id}`;
    if (!beginBusy(key, btn)) return;
    try {
      if (status === 'suspended') {
        const ok = window.confirm('Suspend this account? The user will be blocked from signing in.');
        if (!ok) return;
      }
      const res = await api.patch(`/admin/users/${encodeURIComponent(id)}/status`, { status }, { auth: true });
      flash(res.message || 'Account status updated.', false);
      await reloadList(loadUsers, state.users);
      state.loaded.dashboard = false;
    } catch (err) {
      flash(errMessage(err, 'Could not update the account status.'), true);
    } finally {
      endBusy(key, btn);
    }
  }

  async function changeUserRole(id, role, btn) {
    if (!ASSIGNABLE_ROLES.includes(role)) {
      flash('Role must be viewer, limited, or verified.', true);
      return;
    }
    const key = `user-role:${id}`;
    if (!beginBusy(key, btn)) return;
    try {
      const res = await api.patch(`/admin/users/${encodeURIComponent(id)}/role`, { role }, { auth: true });
      flash(res.message || 'Role updated.', false);
      await reloadList(loadUsers, state.users);
      state.loaded.dashboard = false;
    } catch (err) {
      flash(errMessage(err, 'Could not update the role.'), true);
      await reloadList(loadUsers, state.users);
    } finally {
      endBusy(key, btn);
    }
  }

  // =====================================================
  // EVENT WIRING (only after admin check passes)
  // =====================================================
  function bindEvents() {
    // Tabs
    tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => setTab(btn.getAttribute('data-tab'), true));
    });

    // Dashboard: needs-attention chips
    dashEls.attention && dashEls.attention.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-chip-tab]');
      if (!chip) return;
      const tab = chip.getAttribute('data-chip-tab');
      const status = chip.getAttribute('data-chip-status') || 'pending';
      if (tab === 'notes') {
        state.notes.status = status;
        if (notesEls.filterCards) {
          notesEls.filterCards.querySelectorAll('[data-note-status-filter]').forEach((b) => {
            b.classList.toggle('is-active', b.getAttribute('data-note-status-filter') === status);
          });
        }
      } else if (tab === 'reports') {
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
    notesEls.prev && notesEls.prev.addEventListener('click', () => {
      state.notes.offset = Math.max(0, state.notes.offset - PAGE_LIMIT);
      loadNotes(false);
    });
    notesEls.next && notesEls.next.addEventListener('click', () => {
      if (!state.notes.hasMore) return;
      state.notes.offset += PAGE_LIMIT;
      loadNotes(false);
    });
    notesEls.table && notesEls.table.addEventListener('click', (e) => {
      const statusBtn = e.target.closest('[data-note-action]');
      if (statusBtn) {
        noteAction(statusBtn.getAttribute('data-id'), statusBtn.getAttribute('data-note-action'), statusBtn);
        return;
      }
      const delBtn = e.target.closest('[data-note-delete]');
      if (delBtn) deleteNote(delBtn.getAttribute('data-note-delete'), delBtn);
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
    reportsEls.prev && reportsEls.prev.addEventListener('click', () => {
      state.reports.offset = Math.max(0, state.reports.offset - PAGE_LIMIT);
      loadReports(false);
    });
    reportsEls.next && reportsEls.next.addEventListener('click', () => {
      if (!state.reports.hasMore) return;
      state.reports.offset += PAGE_LIMIT;
      loadReports(false);
    });
    reportsEls.table && reportsEls.table.addEventListener('click', (e) => {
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
    usersEls.prev && usersEls.prev.addEventListener('click', () => {
      state.users.offset = Math.max(0, state.users.offset - PAGE_LIMIT);
      loadUsers(false);
    });
    usersEls.next && usersEls.next.addEventListener('click', () => {
      if (!state.users.hasMore) return;
      state.users.offset += PAGE_LIMIT;
      loadUsers(false);
    });
    usersEls.table && usersEls.table.addEventListener('click', (e) => {
      const statusBtn = e.target.closest('[data-user-status-action]');
      if (statusBtn) {
        changeUserStatus(statusBtn.getAttribute('data-id'), statusBtn.getAttribute('data-user-status-action'), statusBtn);
        return;
      }
      const applyBtn = e.target.closest('[data-user-role-apply]');
      if (applyBtn) {
        const id = applyBtn.getAttribute('data-user-role-apply');
        const select = usersEls.table.querySelector(`[data-user-role-select="${CSS.escape(String(id))}"]`);
        if (select) changeUserRole(id, select.value, applyBtn);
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
