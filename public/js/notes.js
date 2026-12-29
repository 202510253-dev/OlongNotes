// ===================== ALL NOTES (notes.html) =====================
// "View All" destination from the homepage Featured Notes teaser.
//
// What this page shows:
//   Every published note, 8 per page, with a Category filter
//   (All / Highschool / SHS / College) and a Sort filter (All / Most
//   viewed / Most likes / Most downloads). "All" keeps the default
//   newest-first order; the other sorts run SERVER-SIDE across the
//   whole result set, so pages stay correct.
//
// Backend: GET /api/notes?limit=8&offset=N&sort=<sort>[&category=<cat>]
//   returns { notes: [...], pagination: { total, limit, offset, has_more } }
// — we trust total + offset to compute page count and render
// first / prev / numbered buttons with ellipsis / next / last.
//
// URL state: ?sort=<sort>[&category=<cat>][&page=N] is read on init and
// kept in sync with history.replaceState, so reload and share restore
// the same view and filters persist while paging.
//
// Click-to-open: same routing as the rest of the site →
// document-viewer.html?id=<note_id>.
// =====================================================================

(function () {
  'use strict';

  const esc = (window.OlongNotes && window.OlongNotes.escapeHtml)
    || ((s) => String(s));
  const api = (window.OlongNotes && window.OlongNotes.api) || null;
  // Per-file-type icon — shared module drives bg + inner glyph by MIME.
  // Kept inline as a fallback for the (rare) case file-type-icons.js
  // fails to load; the notes page is the visual anchor so it always
  // gets a sensible badge.
  const sharedFileIcon = (window.OlongNotes && window.OlongNotes.fileIconMarkup);
  const sharedFileBadge = (window.OlongNotes && window.OlongNotes.fileTypeBadge);

  // ---------- DOM refs ----------
  const docGrid = document.getElementById('docGrid');
  const docEmpty = document.getElementById('docEmpty');
  const notesPagination = document.getElementById('notesPagination');
  const notesCount = document.getElementById('notesCount');
  const notesToolbar = document.getElementById('notesToolbar');

  // ---------- Constants ----------
  const PAGE_SIZE = 8;
  const SORT_VALUES = ['all', 'most-viewed', 'most-likes', 'most-downloads'];
  const CATEGORY_VALUES = ['highschool', 'shs', 'college'];
  const DEFAULT_SORT = 'all';

  // ---------- State ----------
  // Single-page model: each fetch REPLACES state.notes (no append).
  // The pagination nav rebuilds from total + totalPages; the count
  // line reads "Showing X-Y of Z notes" off the slice.
  const state = {
    notes: [],
    page: 1,
    total: 0,
    totalPages: 0,
    loading: false,
    sort: DEFAULT_SORT,
    category: 'all',
    requestId: 0,
  };

  // ---------- Helpers (lifted from subject-notes.js, kept compatible) ----------
  function initials(name) {
    return name.split(' ').filter(Boolean).slice(0, 2)
      .map((w) => w[0]).join('').toUpperCase();
  }

  function initialsTintsFromName(name) {
    const palette = ['#e7833b', '#3d6bf0', '#2e9e5b', '#e0b23c', '#8b5cf6', '#e0556f'];
    let sum = 0;
    for (let i = 0; i < name.length; i++) sum += name.charCodeAt(i);
    return palette[sum % palette.length];
  }

  function fileTypeBadge(fileType) {
    if (sharedFileBadge) return sharedFileBadge(fileType);
    if (!fileType) return 'FILE';
    if (fileType === 'application/pdf') return 'PDF';
    if (fileType.includes('word')) return 'DOCX';
    if (fileType.includes('sheet')) return 'XLSX';
    if (fileType.includes('powerpoint') || fileType.includes('presentation')) return 'PPTX';
    if (fileType.includes('image/')) return 'IMG';
    return 'FILE';
  }

  // Heart + download + eye SVG icons — kept in sync with the homepage
  // teaser renderer (js/script.js) so both pages display the same visual.
  const heartIconMarkup = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M12 21s-7-4.5-9.5-9.2C.6 7.8 2.7 4 6.3 4c2 0 3.5 1 4.7 2.6C12.2 5 13.7 4 15.7 4c3.6 0 5.7 3.8 3.8 7.8C19 16.5 12 21 12 21z"/></svg>';
  const downloadIconMarkup = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 19h16"/></svg>';
  const eyeIconMarkup = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
  // Per-file-type icon — shared with the rest of the site. Falls back to
  // a generic document badge if file-type-icons.js didn't load.
  const fileIconMarkup = (sharedFileIcon)
    || ((ft) => '<span class="doc-card__file-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg></span>');

  function adaptNoteFromApi(row) {
    return {
      id: row.id,
      title: row.title || 'Untitled',
      caption: row.annotation || '',
      author: (row.users && row.users.user_name) || 'Anonymous',
      views: typeof row.view_count === 'number' ? row.view_count : 0,
      likes: typeof row.likes_count === 'number' ? row.likes_count : 0,
      downloads: typeof row.download_count === 'number' ? row.download_count : 0,
      gradeLevel: row.grade_level || '',
      fileType: row.file_type || '',
      school: (row.schools && row.schools.school_name) || 'Unknown school',
      tint: initialsTintsFromName((row.users && row.users.user_name) || 'anon'),
    };
  }

  function setLoadingUi(isLoading) {
    state.loading = isLoading;
    if (notesPagination) {
      if (isLoading) notesPagination.setAttribute('aria-busy', 'true');
      else notesPagination.removeAttribute('aria-busy');
    }
    if (docGrid) {
      if (isLoading) docGrid.setAttribute('aria-busy', 'true');
      else docGrid.removeAttribute('aria-busy');
    }
  }

  // ---------- Notes loader ----------
  // Loads one page (1-indexed) in the current sort and category order.
  // On success, REPLACES state.notes (single-page model — no append).
  // On failure, surfaces an empty state but never throws — the page
  // should always render. A later call bumps state.requestId, so a
  // slower older response is ignored and the latest action wins.
  async function loadPage(pageNumber) {
    if (!api) {
      docEmpty.hidden = false;
      return;
    }
    const requestId = ++state.requestId;
    setLoadingUi(true);

    try {
      const targetPage = Math.max(1, parseInt(pageNumber, 10) || 1);
      const offset = (targetPage - 1) * PAGE_SIZE;
      const query = new URLSearchParams();
      query.set('limit', String(PAGE_SIZE));
      query.set('offset', String(offset));
      if (state.sort !== 'all') query.set('sort', state.sort);
      if (state.category !== 'all') query.set('category', state.category);

      const data = await api.get(`/notes?${query.toString()}`);
      if (requestId !== state.requestId) return;

      const payload = (data && typeof data === 'object') ? data : { notes: [] };
      const rows = Array.isArray(payload.notes) ? payload.notes : [];
      const pagination = payload.pagination || {};

      const total = pagination.total || rows.length;
      const totalPages = total > 0
        ? Math.max(1, Math.ceil(total / PAGE_SIZE))
        : 0;

      // Clamp out-of-range pages from the URL back to the last page.
      if (total > 0 && targetPage > totalPages) {
        state.total = total;
        state.totalPages = totalPages;
        return loadPage(totalPages);
      }

      state.notes = rows.map(adaptNoteFromApi);
      state.page = targetPage;
      state.total = total;
      state.totalPages = totalPages;
    } catch (e) {
      if (requestId !== state.requestId) return;
      console.warn('[notes] Could not load page.', e);
      state.notes = [];
      state.total = 0;
      state.totalPages = 0;
    } finally {
      if (requestId === state.requestId) setLoadingUi(false);
    }
  }

  // ---------- Pagination builder ----------
  // Builds the innerHTML for the numbered pagination nav: first, prev,
  // numbered pages (windowed around current, with ellipsis for gaps),
  // next, last. Arrows are inline SVGs; first/prev are disabled on the
  // first page and next/last on the last page.
  function buildPaginationHtml(current, totalPages) {
    if (totalPages <= 1) return '';

    const svgAttrs = 'width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
    const firstIcon = `<svg ${svgAttrs}><path d="m11 17-5-5 5-5"/><path d="m18 17-5-5 5-5"/></svg>`;
    const prevIcon = `<svg ${svgAttrs}><path d="m15 18-6-6 6-6"/></svg>`;
    const nextIcon = `<svg ${svgAttrs}><path d="m9 18 6-6-6-6"/></svg>`;
    const lastIcon = `<svg ${svgAttrs}><path d="m13 17 5-5-5-5"/><path d="m6 17 5-5-5-5"/></svg>`;

    const pageWindow = new Set([1, totalPages, current, current - 1, current + 1, current - 2, current + 2]);
    const sortedPages = [...pageWindow]
      .filter((p) => p >= 1 && p <= totalPages)
      .sort((a, b) => a - b);

    const atStart = current <= 1;
    const atEnd = current >= totalPages;

    function navButton(kind, label, icon, disabled) {
      return `<button type="button" class="notes-pagination__btn notes-pagination__nav${disabled ? ' is-disabled' : ''}" data-page="${kind}" aria-label="${label}"${disabled ? ' disabled' : ''}>${icon}</button>`;
    }

    const parts = [];
    parts.push(navButton('first', 'First page', firstIcon, atStart));
    parts.push(navButton('prev', 'Previous page', prevIcon, atStart));

    let prev = 0;
    for (const p of sortedPages) {
      if (prev && p - prev > 1) {
        parts.push('<span class="notes-pagination__ellipsis" aria-hidden="true">…</span>');
      }
      const isCurrent = p === current;
      parts.push(
        `<button type="button" class="notes-pagination__btn${isCurrent ? ' is-current' : ''}" data-page="${p}" aria-label="Page ${p}"${isCurrent ? ' aria-current="page"' : ''}>${p}</button>`
      );
      prev = p;
    }

    parts.push(navButton('next', 'Next page', nextIcon, atEnd));
    parts.push(navButton('last', 'Last page', lastIcon, atEnd));

    return parts.join('');
  }

  // ---------- Render ----------
  function render() {
    docEmpty.hidden = state.notes.length > 0;
    docEmpty.textContent = state.category !== 'all'
      ? 'No notes found for this category yet.'
      : 'No notes yet.';

    // Notes are already in the server-side sort order — render as-is.
    docGrid.innerHTML = '';
    state.notes.forEach((doc) => {
      const card = document.createElement('div');
      card.className = 'doc-card';
      card.innerHTML = `
        <div class="doc-card__top">
          ${fileIconMarkup(doc.fileType)}
          <span class="doc-badge">${esc(fileTypeBadge(doc.fileType))}</span>
        </div>
        <p class="doc-card__title">${esc(doc.title)}</p>
        <p class="doc-card__caption">${esc(doc.caption || `Notes on ${doc.title}.`)}</p>
        <div class="doc-card__tags">
          <span class="doc-card__tag">${esc(doc.school)}</span>
          <span class="doc-card__tag">${esc(doc.gradeLevel || '—')}</span>
        </div>
        <div class="doc-card__author">
          <span class="doc-card__avatar" style="--avatar-tint:${esc(doc.tint)}">${esc(initials(doc.author))}</span>
          <span><strong>Author:</strong> ${esc(doc.author)}</span>
        </div>
        <div class="doc-card__stats">
          <span class="doc-card__stat doc-card__stat--views">${eyeIconMarkup} ${esc(String(doc.views))}</span>
          <span class="doc-card__stat doc-card__stat--likes">${heartIconMarkup} ${esc(String(doc.likes))}</span>
          <span class="doc-card__stat doc-card__stat--downloads">${downloadIconMarkup} ${esc(String(doc.downloads))} downloads</span>
        </div>
        <button class="btn btn--outline btn--sm doc-card__open" type="button">Open File</button>
      `;

      card.querySelector('.doc-card__open').addEventListener('click', () => {
        window.location.href = `document-viewer.html?id=${encodeURIComponent(doc.id)}`;
      });

      docGrid.appendChild(card);
    });

    // ---------- Pagination nav ----------
    // Hide the nav when there's ≤ 1 page total; otherwise rebuild the
    // innerHTML from the page window and unhide.
    if (notesPagination) {
      if (state.totalPages <= 1) {
        notesPagination.innerHTML = '';
        notesPagination.hidden = true;
      } else {
        notesPagination.innerHTML = buildPaginationHtml(state.page, state.totalPages);
        notesPagination.hidden = false;
      }
    }

    updateCount();
    syncUrl();
  }

  function updateCount() {
    if (!notesCount) return;
    if (state.total <= 0) {
      notesCount.textContent = '';
      return;
    }
    const start = (state.page - 1) * PAGE_SIZE + 1;
    const end = Math.min(state.page * PAGE_SIZE, state.total);
    notesCount.textContent = `Showing ${start}-${end} of ${state.total} notes`;
  }

  // ---------- URL state ----------
  // Keeps sort, category (unless 'all'), and page (> 1) in the query
  // string so reload and share restore the same view.
  function syncUrl() {
    try {
      const params = new URLSearchParams();
      params.set('sort', state.sort);
      if (state.category !== 'all') params.set('category', state.category);
      if (state.page > 1) params.set('page', String(state.page));
      const url = location.pathname + '?' + params.toString() + location.hash;
      history.replaceState(null, '', url);
    } catch (_) { /* best-effort */ }
  }

  // ---------- Toolbar chips ----------
  function applyChips() {
    if (!notesToolbar) return;
    notesToolbar.querySelectorAll('[data-category]').forEach((chip) => {
      const active = chip.dataset.category === state.category;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    notesToolbar.querySelectorAll('[data-sort]').forEach((chip) => {
      const active = chip.dataset.sort === state.sort;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  if (notesToolbar) {
    notesToolbar.addEventListener('click', async (e) => {
      const chip = e.target.closest('[data-category], [data-sort]');
      if (!chip || !notesToolbar.contains(chip)) return;

      if (chip.hasAttribute('data-category')) {
        const value = chip.dataset.category;
        if (value !== 'all' && !CATEGORY_VALUES.includes(value)) return;
        if (value === state.category) return;
        state.category = value;
      } else {
        const value = chip.dataset.sort;
        if (!SORT_VALUES.includes(value)) return;
        if (value === state.sort) return;
        state.sort = value;
      }

      applyChips();
      await loadPage(1);
      render();
    });
  }

  // ---------- Pagination click handler ----------
  // Delegated handler on the nav element: first / last / prev / next
  // map to a page, numbers jump directly. goToPage() clamps to the valid
  // range and no-ops on the same page. loadPage()'s request guard makes
  // rapid clicks resolve to the latest selection.
  async function goToPage(target) {
    let nextPage = state.page;
    if (target === 'first') nextPage = 1;
    else if (target === 'last') nextPage = state.totalPages;
    else if (target === 'prev') nextPage = state.page - 1;
    else if (target === 'next') nextPage = state.page + 1;
    else {
      const n = parseInt(target, 10);
      if (!Number.isNaN(n)) nextPage = n;
    }
    nextPage = Math.max(1, Math.min(nextPage, state.totalPages || 1));
    if (nextPage === state.page) return;
    await loadPage(nextPage);
    render();
    // Scroll to the top of the grid so the new page is in view.
    const gridTop = document.getElementById('docGrid');
    if (gridTop && typeof gridTop.scrollIntoView === 'function') {
      gridTop.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  if (notesPagination) {
    notesPagination.addEventListener('click', (e) => {
      const btn = e.target.closest('.notes-pagination__btn');
      if (!btn || btn.disabled) return;
      const target = btn.dataset.page;
      if (!target) return;
      goToPage(target);
    });
  }

  // ---------- Boot ----------
  (async function init() {
    const params = new URLSearchParams(location.search);
    const sortParam = params.get('sort');
    const categoryParam = params.get('category');
    const pageParam = parseInt(params.get('page'), 10);

    state.sort = SORT_VALUES.includes(sortParam) ? sortParam : DEFAULT_SORT;
    state.category = CATEGORY_VALUES.includes(categoryParam) ? categoryParam : 'all';
    const initialPage = (Number.isInteger(pageParam) && pageParam > 0) ? pageParam : 1;

    applyChips();
    await loadPage(initialPage);
    render();
  })();
})();
