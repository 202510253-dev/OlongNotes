/**
 * OlongNotes — Landing Page UI Interactions
 * Phase 5 wired: real auth (login / signup / logout) + upload to
 * POST /api/notes via the api.js helper. The dev role switcher is
 * gone — role is now resolved from the JWT + cached user in
 * localStorage (see resolveRole() below).
 *
 * ===========================================================
 * HOW THE ROLE IS DECIDED (see resolveRole() below)
 * ===========================================================
 * Resolved on every page load. Returns 'user' only if BOTH a token
 *   - 'olongnotes_token' (set by login via api.js setToken)
 *   - 'olongnotes_user'  (cached user object, set right after login)
 * exist in localStorage. Missing either → viewer. The token is NOT
 * validated client-side — first protected API call will return 401
 * and the auth flow handles it.
 *
 * Everything role-specific lives inside applyRole(role) — that's
 * the ONLY function that knows what a viewer vs. a user sees.
 */

/* -----------------------------------------------------
   Featured Notes
   Loaded from GET /api/notes?limit=4 on page load.
   Falls back to FEATURED_NOTES if the API is unreachable
   so the page still renders during local dev / outages.
----------------------------------------------------- */
const FEATURED_NOTES = [
  { title: 'General Mathematics Reviewer', school: 'Olongapo City National High School', grade: 'Grade 11', subject: 'Math', likes: 312, downloads: 1225 },
  { title: 'INTRO TO PHILOSOPHY Notes', school: 'Olongapo City National High School', grade: 'Grade 12', subject: 'Philosophy', likes: 264, downloads: 989 },
  { title: 'Statistics Problem Set', school: 'Rizal High School', grade: 'Grade 12', subject: 'Statistics', likes: 198, downloads: 845 },
  { title: 'Earth Science Diagrams', school: 'Subic Bay National High School', grade: 'Grade 11', subject: 'Science', likes: 151, downloads: 685 },
];

const UNIFIED_TINT = '#4a5c82';
// Every subject currently maps to the same tint, so a Proxy/default
// lookup replaces the 20-key object — same result, one line.
const SUBJECT_TINTS = new Proxy({}, { get: () => UNIFIED_TINT });

function hexToSoftTint(hex, alpha = 0.12) {
  const [r, g, b] = hex.match(/\w\w/g).map((h) => parseInt(h, 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// Generic document icon (SVG is reused for all file types — only the
// icon background color changes per file type via --icon-bg below).
const NOTE_ICON_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M14 3v5h5"/></svg>`;
// Inner glyph per file type — drawn inside the colored icon badge so
// each card shows the right shape (PDF / PPTX / DOCX / IMG). Extracted
// from the shared file-type-icons module so the featured grid matches
// the rest of the site's icon language. Falls back to the generic
// NOTE_ICON_SVG when file-type-icons.js failed to load.
function iconInnerFor(fileType) {
  const shared = (window.OlongNotes && window.OlongNotes.fileTypeVisuals);
  if (shared) {
    const v = shared(fileType);
    return v && v.svg ? v.svg : NOTE_ICON_SVG;
  }
  return NOTE_ICON_SVG;
}

// Featured-card icon background colors keyed by the note's MIME type:
//   Word (.doc/.docx)        -> blue
//   Image (image/*)          -> grey
//   Everything else (incl. PPT, PDF) -> red
// Falls back to the unified subject tint for notes with no fileType yet.
const ICON_BG = {
  'application/msword': '#2F6FED',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '#2F6FED',
  'application/vnd.ms-powerpoint': '#E14B4B',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '#E14B4B',
  'application/pdf': '#E14B4B',
};
function iconBgFor(fileType, fallbackTint) {
  if (!fileType) return fallbackTint;
  if (fileType.startsWith('image/')) return '#6B7280';
  return ICON_BG[fileType] || '#E14B4B';
}
const CROWN_ICON_SVG = `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M3 8.5 7 11l5-6 5 6 4-2.5-1.8 9.5a1 1 0 0 1-1 .8H5.8a1 1 0 0 1-1-.8L3 8.5Z"/></svg>`;
const HEART_ICON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20.5s-7.5-4.6-10-9.3C.4 8 2 1.8 4.5 1.8 6.6 1.3 8.6 2.2 9.8 3.9a1 1 0 0 0 1.6 0c1.2-1.7 3.2-2.6 5.3-2.1 3.4.9 4.8 4.4 3.2 7.6-2.5 4.7-10 9.3-10 9.3Z"/></svg>`;
const DOWNLOAD_ICON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>`;

function formatCount(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}K` : String(n);
}

/**
 * Hydrate the platform counters that pages used to hardcode from
 * GET /api/stats:
 *   [data-stat-notes]          discover badge "… Notes" (index.html)
 *   [data-stat-contributors]   discover badge + both marquee copies
 *                              (index.html)
 *   [data-stat-schools]        About-page bullet (about.html)
 *
 * The formatStat helper matches the original markup style ("10,000+",
 * "500+", "78") so the layout never reflows when real values land.
 * Non-numeric (or missing) values keep the static text untouched, and
 * any API failure is swallowed — the page stays fully usable offline.
 */
async function hydrateStats() {
  const ON = window.OlongNotes || {};
  if (!ON.api) return;
  const formatStat = (n) => {
    const v = Number(n);
    if (!Number.isFinite(v) || v < 0) return null;
    if (v >= 1000) {
      const k = v / 1000;
      return `${k % 1 === 0 ? k : k.toFixed(1)}K+`;
    }
    return `${v}+`;
  };
  try {
    const stats = await ON.api.get('/stats');
    const badge = (value, allowNoPlus = false) => {
      const v = Number(value);
      if (!Number.isFinite(v) || v < 0) return null;
      return allowNoPlus ? String(v) : formatStat(v);
    };
    if (stats.notes !== undefined) {
      const label = badge(stats.notes);
      if (label !== null) document.querySelectorAll('[data-stat-notes]').forEach((el) => { el.textContent = label; });
    }
    if (stats.contributors !== undefined) {
      const label = badge(stats.contributors);
      if (label !== null) document.querySelectorAll('[data-stat-contributors]').forEach((el) => { el.textContent = label; });
    }
    if (stats.schools !== undefined) {
      const label = badge(stats.schools, true);
      if (label !== null) document.querySelectorAll('[data-stat-schools]').forEach((el) => { el.textContent = label; });
    }
  } catch (e) {
    console.warn('[OlongNotes] Failed to hydrate platform stats.', e);
  }
}

/**
 * Adapt a backend note row (nested: users/schools/subjects) into the
 * flat shape the renderer expects. Backend returns no tint/rating/
 * ratingCount columns — those get stripped.
 */
function adaptNoteFromApi(row) {
  return {
    id: row.id,
    title: row.title || 'Untitled',
    school: (row.schools && row.schools.school_name) || 'Unknown school',
    grade: row.grade_level || '',
    subject: (row.subjects && row.subjects.subject_name) || 'General',
    likes: typeof row.likes_count === 'number' ? row.likes_count : 0,
    downloads: typeof row.download_count === 'number' ? row.download_count : 0,
    group_id: row.group_id || '',
    fileType: row.file_type || '',
  };
}

/**
 * Fetch featured notes from /api/notes. Returns an array (always —
 * never throws). On any error, returns the FEATURED_NOTES fallback
 * so the page still renders.
 */
async function fetchFeaturedNotes() {
  const ON = window.OlongNotes || {};
  if (!ON.api) {
    // api.js didn't load — use fallback silently.
    return FEATURED_NOTES;
  }
  try {
    // GET /api/featured already returns notes grouped by group_id
    // (multi-image uploads collapsed into one entry with `imageCount`).
    // We pass a cache-buster timestamp so the browser/any intermediary
    // never serves a stale featured list after a new upload. The
    // `limit=4` query param matches the server's FEATURED_LIMIT and
    // documents the contract — server-side limit avoids over-fetching.
    // 4 (not 5) divides cleanly into the 2-col mobile grid so there's
    // never an orphan row at any breakpoint.
    const data = await ON.api.get(`/featured?limit=4&t=${Date.now()}`);
    const featured = Array.isArray(data) ? data : [];

    // The backend already shapes each item with the fields the renderer
    // expects (id, title, school, grade, subject, likes, downloads,
    // imageCount). Map through adaptNoteFromApi only as a safety net for
    // any raw row that somehow lacks that shape.
    return featured.map((item) => {
      // Backend `featured` already carries imageCount. If for any reason
      // an item lacks the grouped shape (e.g. a cached raw row), derive
      // imageCount from a single note.
      const base = item.imageCount !== undefined
        ? item
        : { ...adaptNoteFromApi(item), imageCount: 1 };
      return base;
    });
  } catch (e) {
    console.warn('[OlongNotes] Failed to load featured notes — using fallback.', e);
    return FEATURED_NOTES;
  }
}

function renderFeaturedNotes(notes = FEATURED_NOTES) {
  const grid = document.getElementById('featuredNotesGrid');
  if (!grid) return;

  if (!notes.length) {
    grid.innerHTML = `<div class="featured-notes__empty">No featured notes yet.</div>`;
    return;
  }

  const ranked = [...notes].sort((a, b) => (b.likes + b.downloads) - (a.likes + a.downloads));

  // escapeHtml comes from js/api.js — every dynamic field here is
  // user/DB-controlled, so it must be escaped before innerHTML.
  const esc = (window.OlongNotes && window.OlongNotes.escapeHtml) || ((s) => String(s));

  grid.innerHTML = ranked
    .map((note, index) => {
      const tint = UNIFIED_TINT;
      const tintSoft = hexToSoftTint(tint);
      const iconBg = iconBgFor(note.fileType, tint);
      const rankBadge = index === 0 ? `<span class="featured-card__rank">${CROWN_ICON_SVG}Most Popular</span>` : '';
      // Multi-image uploads are collapsed into a single card (see
      // fetchFeaturedNotes). When that happens we show a small gallery
      // badge so visitors know the card represents several images.
      const galleryBadge = note.imageCount > 1
        ? `<span class="featured-card__gallery">🖼 ${note.imageCount} images</span>`
        : '';
      // Note: `data-note-id` carries the backend ID for Step 4 wiring
      // (document viewer fetches by ?id=X).
      return `
        <article class="featured-card" style="--tint:${tint}; --tint-soft:${tintSoft}; --icon-bg:${iconBg};" data-note-id="${esc(note.id || '')}">
          <div class="featured-card__top">
            <span class="featured-card__icon" aria-hidden="true">${iconInnerFor(note.fileType)}</span>
            ${galleryBadge}
            ${rankBadge}
          </div>
          <div class="featured-card__body">
            <h3 class="featured-card__title">${esc(note.title)}</h3>
            <p class="featured-card__school">${esc(note.school)}</p>
          </div>
          <div class="featured-card__tags">
            <span class="pill">${esc(note.grade)}</span>
            <span class="pill pill--subject">${esc(note.subject)}</span>
          </div>
          <div class="featured-card__stats">
            <span class="stat stat--likes">${HEART_ICON_SVG}${formatCount(note.likes)}</span>
            <span class="stat stat--downloads">${DOWNLOAD_ICON_SVG}${formatCount(note.downloads)}</span>
          </div>
        </article>
      `;
    })
    .join('');
}

/* -----------------------------------------------------
   Generic modal helper
   Every modal in this app (side drawer, auth modal, contributor
   modal, upload modal) follows the same open/close contract:
   toggle an "is-open" class + aria-hidden on the panel, toggle a
   body class, and close on backdrop click / close button / Escape.
   This wraps that once instead of repeating it four times.
----------------------------------------------------- */
function createModal({
  panel,
  backdrop,
  closeBtn,
  bodyClass = 'modal-open',
  triggerAttr,
  canClose,
  onOpen,
  onClose,
  trapFocus = false,
}) {
  if (!panel) return { open() {}, close() {}, isOpen: () => false };

  const preventTouchScroll = (e) => e.preventDefault();

  const open = () => {
    panel.classList.add('is-open');
    panel.setAttribute('aria-hidden', 'false');
    if (triggerAttr) triggerAttr.setAttribute('aria-expanded', 'true');
    document.body.classList.add(bodyClass);
    backdrop?.addEventListener('touchmove', preventTouchScroll, { passive: false });
    if (onOpen) onOpen();
  };

  const close = () => {
    if (canClose && !canClose()) return;
    panel.classList.remove('is-open');
    panel.setAttribute('aria-hidden', 'true');
    if (triggerAttr) triggerAttr.setAttribute('aria-expanded', 'false');
    document.body.classList.remove(bodyClass);
    backdrop?.removeEventListener('touchmove', preventTouchScroll);
    if (onClose) onClose();
  };

  closeBtn?.addEventListener('click', close);
  backdrop?.addEventListener('click', close);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && panel.classList.contains('is-open')) close();
  });

  if (trapFocus) {
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || !panel.classList.contains('is-open')) return;
      const selector = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
      const isFocusable = (el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length > 0;
      const focusables = [];
      panel.querySelectorAll(selector).forEach((el) => {
        if (isFocusable(el)) focusables.push(el);
      });
      // Open custom-select panels live on document.body, outside the modal
      // panel, so include them in the Tab cycle while they are visible.
      const openPanels = Array.from(document.querySelectorAll('.cselect__panel:not([hidden])'));
      openPanels.forEach((p) => {
        p.querySelectorAll(selector).forEach((el) => {
          if (isFocusable(el)) focusables.push(el);
        });
      });
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const inside = panel.contains(active) || openPanels.some((p) => p.contains(active));
      if (!inside) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }, true);
  }

  return { open, close, isOpen: () => panel.classList.contains('is-open') };
}

/* =======================================================
   ROLE RESOLUTION
   ======================================================= */

// Token comes from localStorage (set by login flow) — same key api.js uses.
// We cache the user object under 'olongnotes_user' so applyRole() can read
// role + username + initials without re-fetching. Cleared on logout.
const USER_STORAGE_KEY = 'olongnotes_user';

function readStoredUser() {
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}
function writeStoredUser(user) {
  try {
    if (user) localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user));
    else localStorage.removeItem(USER_STORAGE_KEY);
  } catch (_) { /* private mode */ }
}

// Used by applyRole() + the auth flow. Returns 'user' only if we actually
// have BOTH a token AND a cached user record. Missing either → viewer.
// We do NOT validate the token here — first protected call will 401 and
// the auth flow handles that. This is "best-effort" session detection,
// which matches how the prototype toggled roles.
function resolveRole() {
  const token = (window.OlongNotes && window.OlongNotes.getToken && window.OlongNotes.getToken()) || null;
  const user = readStoredUser();
  return (token && user) ? 'user' : 'viewer';
}

// Returns a {name, initials, role} object — falls back to a neutral
// placeholder if storage is empty. applyRole() reads from this.
function currentDisplayUser() {
  const u = readStoredUser();
  if (!u) return null;
  return {
    name: u.username || 'Member',
    initials: (u.username || '?').slice(0, 2).toUpperCase(),
    role: u.role || 'user',
  };
}

// The auth modal instance, set once createModal() has built it below.
// applyRole() lives at module scope, so it reaches the modal through this
// reference and calls the modal's own close() instead of poking at classes.
let authModalApi = null;

// EDIT 5: role gate for upload actions.
function roleAllowedForUpload() {
  const u = readStoredUser();
  return u && ['limited', 'verified', 'admin'].includes(u.role);
}

// Admin nav link — one shared source of truth for every page that
// loads script.js. The link is created by JS (so it does not exist in
// static HTML) and stays hidden unless the signed-in user's role is
// 'admin'. Added to the navbar links and the side-drawer nav.
function syncAdminLinks(isAdmin) {
  document.querySelectorAll('.navbar__links, .side-drawer__nav').forEach((nav) => {
    let link = nav.querySelector('.admin-only-link');
    if (!link) {
      link = document.createElement('a');
      link.href = 'admin.html';
      link.textContent = 'Admin';
      link.className = nav.classList.contains('side-drawer__nav')
        ? 'side-drawer__link admin-only-link'
        : 'admin-only-link';
      link.hidden = true;
      nav.appendChild(link);
    }
    link.hidden = !isAdmin;
  });
}

/* =======================================================
   APPLY ROLE
   The one function that knows what each perspective looks
   like. Everything else just wires up behavior; this wires
   up *visibility*.

   Defined at module scope and queries the DOM directly on
   every call, so it is safe to invoke immediately on
   DOMContentLoaded — even before the larger init blocks
   that reference the same elements. This guarantees the
   Log In / Sign Up buttons are hidden (and the profile
   chip/icon shown) for signed-in users regardless of
   whether any later init code throws.
   ======================================================= */
function applyRole(role) {
  document.body.dataset.role = role;

  const isUser = role === 'user';
  const user = currentDisplayUser();
  const storedUser = readStoredUser();
  syncAdminLinks(Boolean(isUser && storedUser && storedUser.role === 'admin'));

  // Modern navbar (index.html): guest actions group + profile chip.
  const navGuestActions = document.getElementById('navGuestActions');
  const navProfileChip = document.getElementById('navProfileChip');
  const navProfileName = document.getElementById('navProfileName');
  const navProfileAvatar = document.getElementById('navProfileAvatar');
  const navLogoutBtn = document.getElementById('navLogoutBtn');

  if (navGuestActions) navGuestActions.hidden = isUser;
  if (navProfileChip) navProfileChip.hidden = !isUser;
  if (navLogoutBtn) navLogoutBtn.hidden = !isUser;
  if (isUser && user) {
    if (navProfileName) navProfileName.textContent = user.name;
    if (navProfileAvatar) navProfileAvatar.textContent = user.initials;
  }

  // Legacy navbar (most other pages): Log In + Sign Up + profile icon.
  const legacyLoginBtn = document.getElementById('navLoginBtn');
  const legacySignupBtn = document.getElementById('navSignupBtn');
  const legacyProfileIcon = document.querySelector('.profile-icon');

  if (legacyLoginBtn) legacyLoginBtn.hidden = isUser;
  if (legacySignupBtn) legacySignupBtn.hidden = isUser;
  if (legacyProfileIcon) legacyProfileIcon.hidden = !isUser;

  const heroContribBtn = document.getElementById('heroContribBtn');
  const heroUploadBtn = document.getElementById('heroUploadBtn');
  const topContributorsSection = document.getElementById('topContributorsSection');

  if (heroContribBtn) heroContribBtn.hidden = isUser;
  if (heroUploadBtn) heroUploadBtn.hidden = !isUser;
  if (topContributorsSection) topContributorsSection.hidden = !isUser;

  // Auth modal shouldn't stay open for a signed-in user. Use the modal's
  // close() so aria-hidden, the body class and the touch-scroll listener
  // all reset together. Before the modal exists this is a no-op.
  if (isUser && authModalApi) authModalApi.close();

  // Notify any auth-aware helpers (auth-drawer.js: hides the Recent
  // Activities link for anonymous viewers). Fire it on every role
  // change so login → the link appears without a page reload.
  window.dispatchEvent(new CustomEvent('olongnotes:auth-changed', { detail: { role } }));
}

// Expose the repaint so other files can reset the header. auth-gateway.js
// clears a session the server rejects after this page has painted, and
// without a repaint the old avatar stayed with no working profile or logout.
window.OlongNotes = window.OlongNotes || {};
window.OlongNotes.applyRole = applyRole;

document.addEventListener('DOMContentLoaded', () => {
  /* =======================================================
     APPLY ROLE — run FIRST
     The one function that knows what each perspective looks
     like. Resolved from the real session (JWT + cached user)
     so on every page the Log In / Sign Up buttons are hidden
     (and the profile chip/icon shown) as soon as the DOM is
     ready. Running it here — before any potentially-fragile
     init code below — guarantees the auth-state visibility is
     always applied, even if a later init block throws and the
     rest of DOMContentLoaded aborts.
     ======================================================= */
  applyRole(resolveRole());

  // Load featured notes from /api/notes?limit=4, then render.
  // fetchFeaturedNotes() never throws — on error it falls back to
  // FEATURED_NOTES so the page still renders.
  fetchFeaturedNotes().then(renderFeaturedNotes);

  // Hydrate the platform counters (discover badges, marquee, About-page
  // school count) from GET /api/stats. Never throws — on failure the
  // static fallback numbers simply stay put, and it deliberately runs
  // AFTER applyRole() above so nothing timing-sensitive is delayed.
  hydrateStats();

  // Click delegation on the featured grid → navigate to the document
  // viewer by backend note ID. Cards carry data-note-id from Step 3.
  const featuredGrid = document.getElementById('featuredNotesGrid');
  featuredGrid?.addEventListener('click', (e) => {
    const card = e.target.closest('.featured-card[data-note-id]');
    if (!card) return;
    const id = card.getAttribute('data-note-id');
    if (!id) return;
    window.location.href = `document-viewer.html?id=${encodeURIComponent(id)}`;
  });

  /* ---------------- Side drawer ---------------- */
  const navBurger = document.getElementById('navBurger');
  const sideDrawer = createModal({
    panel: document.getElementById('sideDrawer'),
    backdrop: document.getElementById('sideDrawerBackdrop'),
    closeBtn: document.getElementById('sideDrawerClose'),
    triggerAttr: navBurger,
    bodyClass: 'side-drawer-open',
  });
  navBurger?.addEventListener('click', () => (sideDrawer.isOpen() ? sideDrawer.close() : sideDrawer.open()));

  /* ---------------- Light / Dark theme toggle ----------------
   Add this block to script.js (anywhere after the DOM is ready
   is fine — same pattern as your other init blocks). It:
   - Reads a saved preference from localStorage if one exists.
   - Otherwise falls back to the OS-level prefers-color-scheme.
   - Sets data-theme="dark" on <html> (style.css's dark overrides
     are all scoped to `[data-theme="dark"]`, so this one
     attribute is all that's needed to flip the whole site).
   - Keeps the existing toggle button's aria-pressed in sync so
     its CSS (.theme-toggle[aria-pressed="true"] .theme-toggle__thumb)
     keeps working exactly as already styled.
------------------------------------------------------------- */
(() => {
  const THEME_KEY = 'olongnotes-theme';
  const root = document.documentElement;
  const themeToggle = document.getElementById('themeToggle');

  const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)');

  const applyTheme = (theme) => {
    if (theme === 'dark') {
      root.setAttribute('data-theme', 'dark');
    } else {
      root.removeAttribute('data-theme');
    }
    if (themeToggle) {
      themeToggle.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
    }
    // Swap every .site-logo to the variant that has contrast against
    // the current theme. The original logo is dark-on-light; the
    // white version is for dark mode. We iterate every instance so
    // navbar + side-drawer + footer (and every page that shares the
    // markup) flip in one place. Called both on initial load and on
    // toggle click, so the correct variant is showing before paint
    // (no flash of the wrong-colored logo on page load in dark mode).
    document.querySelectorAll('img.site-logo').forEach((img) => {
      img.src = theme === 'dark' ? 'img/olongnotesW.png' : 'img/olongnotes.png';
    });
    // Stamp <html> with data-logo-swapped="1" once the logo src has
    // been corrected for the current theme. style.css has a CSS gate
    // html:not([data-logo-swapped]) img.site-logo { visibility:hidden }
    // that hides the logos until this stamp is set, so the swap has
    // to happen BEFORE the stamp. The inline head-blocker does this
    // for pages that ship it; script.js is the fallback for pages
    // that don't ship the head-blocker but DO load this script
    // (every page except admin.html). Without this stamp, logos on
    // those pages stay invisible forever.
    document.documentElement.setAttribute('data-logo-swapped', '1');
  };

  const getStoredTheme = () => {
    try {
      return localStorage.getItem(THEME_KEY);
    } catch (err) {
      return null;
    }
  };

  const storeTheme = (theme) => {
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch (err) {
      /* ignore write errors (private browsing, etc.) */
    }
  };

  // Initial theme: saved preference wins; otherwise OS setting.
  const initialTheme = getStoredTheme() || (systemPrefersDark.matches ? 'dark' : 'light');
  applyTheme(initialTheme);

  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      const isDark = root.getAttribute('data-theme') === 'dark';
      const nextTheme = isDark ? 'light' : 'dark';
      applyTheme(nextTheme);
      storeTheme(nextTheme);
    });
  }

  // If the person never explicitly chose (no saved preference),
  // keep following the OS setting live.
  systemPrefersDark.addEventListener('change', (e) => {
    if (!getStoredTheme()) {
      applyTheme(e.matches ? 'dark' : 'light');
    }
  });
})();

  /* ---------------- Sticky navbar shadow ---------------- */
  // Toggles `.navbar--scrolled` once the page has scrolled past the
  // top 8px. CSS handles the actual shadow deepening (var(--shadow-md)
  // vs var(--shadow-sm)). Toggling a class beats inline styles because
  // it composes cleanly with theme switches and any future per-page
  // overrides, and the listener is passive so it doesn't block scroll.
  const navbar = document.getElementById('navbar');
  // Hysteresis collapse: 8px to shrink, 2px to expand. A single 8px
  // boundary creates a feedback loop — the 28px layout reflow from the
  // height transition can push window.scrollY back across the line mid-
  // transition, so the class flipped continuously and the navbar visibly
  // "shook" near the top on desktop. Two thresholds (collapse > 8,
  // expand <= 2) let the class flip only once per pass through the top.
  let navbarCollapsed = false;
  const updateNavbarScrollState = () => {
    if (!navbar) return;
    const y = window.scrollY;
    if (!navbarCollapsed && y > 8) {
      navbarCollapsed = true;
      navbar.classList.add('navbar--scrolled');
    } else if (navbarCollapsed && y <= 2) {
      navbarCollapsed = false;
      navbar.classList.remove('navbar--scrolled');
    }
  };
  window.addEventListener('scroll', updateNavbarScrollState, { passive: true });
  updateNavbarScrollState();

  /* ---------------- Populate filter dropdowns on page load ---------------- */
  async function populateFilters() {
    const ON = window.OlongNotes || {};
    // School and subject names are user/DB data. They go into innerHTML
    // below, so escape them: the JWT sits in localStorage and a stored
    // script would be able to read it.
    const esc = ON.escapeHtml || ((s) => String(s ?? ''));

    // Schools
    const schoolSelect = document.getElementById('schoolFilter');
    if (schoolSelect && ON.api) {
      try {
        const schools = await ON.api.get('/schools');
        if (schools && Array.isArray(schools)) {
          const options = '<option value="">All Schools</option>' +
            schools.map(s => `<option value="${esc(s.id)}">${esc(s.school_name)}</option>`).join('');
          schoolSelect.innerHTML = options;
        }
      } catch (e) {
        console.error('[OlongNotes] Failed to load schools', e);
      }
    }

    // Subjects
    const subjectSelect = document.getElementById('subjectFilter');
    if (subjectSelect && ON.api) {
      try {
        const subjects = await ON.api.get('/subjects?education_level=senior_high');
        const data = subjects?.subjects || subjects || [];
        if (Array.isArray(data) && data.length > 0) {
          const options = '<option value="">All Subjects</option>' +
            data.map(s => `<option value="${esc(s.id)}">${esc(s.subject_name)}</option>`).join('');
          subjectSelect.innerHTML = options;
        }
      } catch (e) {
        console.error('[OlongNotes] Failed to load subjects', e);
      }
    }

    // Grade levels (static)
    const gradeSelect = document.getElementById('gradeFilter');
    if (gradeSelect) {
      const grades = ['Grade 7', 'Grade 8', 'Grade 9', 'Grade 10', 'Grade 11', 'Grade 12', 'College'];
      const options = '<option value="">All Grade Levels</option>' +
        grades.map(g => `<option value="${g}">${g}</option>`).join('');
      gradeSelect.innerHTML = options;
    }
  }

  // Populate dropdowns when API is ready
  if (window.OlongNotes && window.OlongNotes.api) {
    populateFilters();
  } else {
    // Wait for API to be available
    let attempts = 0;
    const waitForAPI = setInterval(() => {
      if (window.OlongNotes?.api) {
        clearInterval(waitForAPI);
        populateFilters();
      }
      attempts++;
      if (attempts > 50) clearInterval(waitForAPI);
    }, 100);
  }

  /* ---------------- Search button handler — navigate with filters ---------------- */
  const searchBtn = document.getElementById('searchBtn');
  const schoolSelect = document.getElementById('schoolFilter');
  const gradeSelect = document.getElementById('gradeFilter');
  const subjectSelect = document.getElementById('subjectFilter');

  searchBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    const params = new URLSearchParams();

    const schoolId = schoolSelect?.value;
    const grade = gradeSelect?.value;
    const subjectId = subjectSelect?.value;

    if (schoolId) params.set('school_id', schoolId);
    if (grade) params.set('grade_level', grade);
    // subject-notes.html reads `?subject=<id>` (matches the Subjects
    // catalog link in subjects.js:202). The earlier `subject_id` key
    // silently failed because the destination page never picked it up.
    if (subjectId) params.set('subject', subjectId);

    window.location.href = `subject-notes.html?${params.toString()}`;
  });

  /* ---------------- Hero "Browse Questions" button → Q&A page ---------------- */
  document.querySelectorAll('.hero__actions .btn--goldenrod').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      // The hero goldenrod button is the "Browse Questions" link. Let the
      // browser follow its href to the Q&A page (community.html). We only
      // guard the case where the element is genuinely a link and has an href.
      if (btn.tagName === 'A' && btn.getAttribute('href')) {
        return; // allow default navigation
      }
      e.preventDefault();
      window.location.href = 'community.html';
    });
  });

  /* ---------------- Auth modal (VIEWER only) ---------------- */
  const authCard = document.getElementById('authCard');
  const authModal = createModal({
    panel: document.getElementById('authModal'),
    backdrop: document.getElementById('authBackdrop'),
    closeBtn: document.getElementById('authClose'),
  });
  authModalApi = authModal;

  const openAuth = (mode) => {
    if (!authCard) return;
    authCard.classList.toggle('is-signup', mode === 'signup');
    authModal.open();
  };

  if (authCard) {
    document.getElementById('authGoSignUp')?.addEventListener('click', () => authCard.classList.add('is-signup'));
    document.getElementById('authGoSignIn')?.addEventListener('click', () => authCard.classList.remove('is-signup'));
    document.getElementById('navLoginBtn')?.addEventListener('click', () => openAuth('signin'));
    document.getElementById('navSignupBtn')?.addEventListener('click', () => openAuth('signup'));

    // ---------- Google Sign-In ----------
    // auth-gateway.js loads the Supabase JS SDK dynamically (only once,
    // on first click) and calls signInWithOAuth({ provider: 'google' }).
    // After the Google consent screen + redirect, initGoogleAuth()
    // (called on every page load by auth-gateway.js) persists the new
    // session into olongnotes_token + olongnotes_user.
    (function initGoogleButtons() {
      const btns = authCard.querySelectorAll('[data-provider="google"]');
      if (!btns.length) {
        console.warn('[OlongNotes] No Google buttons found (data-provider="google").');
        return;
      }
      btns.forEach((btn) => {
        btn.addEventListener('click', async () => {
          console.log('[OlongNotes] Google button clicked.');
          clearAuthError();

          const gw = window.OlongNotes && window.OlongNotes.googleAuth;
          if (!gw || !gw.initGoogleAuth) {
            console.error('[OlongNotes] googleAuth gateway not loaded.');
            showAuthError('Google sign-in is loading — please wait a moment and try again.');
            return;
          }

          try {
            btn.disabled = true;
            btn.style.opacity = '0.5';
            showAuthError('Connecting to Google\u2026');

            console.log('[OlongNotes] Calling initGoogleAuth()...');
            const ready = await gw.initGoogleAuth();
            console.log('[OlongNotes] initGoogleAuth returned:', ready);
            if (!ready) throw new Error('Could not initialise Google sign-in.');

            console.log('[OlongNotes] Calling signInWithGoogle()...');
            await gw.signInWithGoogle();
            console.log('[OlongNotes] signInWithGoogle resolved — redirecting to Google.');
            // signInWithGoogle() opens the consent screen — on return the
            // session is handled by auth-gateway.js on the next page load.
          } catch (err) {
            console.error('[OlongNotes] Google sign-in error:', err);
            const msg = (err && err.message) || 'Google sign-in failed.';
            // Don't confuse the user with low-level popup/abort noise.
            if (!/popup_closed|closed_by_user|cancelled/i.test(msg)) {
              showAuthError(msg);
            }
          } finally {
            btn.disabled = false;
            btn.style.opacity = '';
          }
        });
      });
    })();

    // EDIT 3: real login + signup against /api/auth/*.
    const ON = window.OlongNotes || {};
    const api = ON.api;
    const setToken = ON.setToken;

    const showAuthError = (msg) => {
      // Remove any stale error first (might be in the wrong form).
      authCard.querySelectorAll('.auth-form__error').forEach((e) => e.remove());
      const el = document.createElement('div');
      el.className = 'auth-form__error';
      el.setAttribute('role', 'alert');
      el.style.cssText = 'color:#c53030;background:#fed7d7;padding:8px 12px;border-radius:4px;margin:0 0 12px;font-size:13px;';
      // Insert into the VISIBLE form's <h2> — not the first one globally.
      const visibleForm = authCard.querySelector(
        authCard.classList.contains('is-signup')
          ? '.auth-form-container--signup'
          : '.auth-form-container--signin'
      );
      const anchor = (visibleForm || authCard).querySelector('h2');
      anchor?.insertAdjacentElement('afterend', el);
      el.textContent = msg;
    };
    const clearAuthError = () => {
      authCard.querySelectorAll('.auth-form__error').forEach((e) => e.remove());
    };

    const [loginForm, createForm] = Array.from(authCard.querySelectorAll('form.auth-form'));

    if (loginForm) {
      loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearAuthError();
        const inputs = loginForm.querySelectorAll('input');
        const email = inputs[0]?.value?.trim() || '';
        const password = inputs[1]?.value || '';
        if (!email || !password) {
          showAuthError('Email and password required.');
          return;
        }
        try {
          const data = await api.post('/auth/login', { email, password });
          // The server sets the session cookie. Mark the page as signed in.
          setToken('session');
          writeStoredUser(data.user);
          applyRole('user');
          authModal.close();
          loginForm.reset();
        } catch (err) {
          // Plain text: showAuthError writes with textContent, so escaping
          // here would show &#39; instead of an apostrophe.
          showAuthError((err && err.message) || 'Login failed.');
        }
      });
    }

    if (createForm) {
      createForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearAuthError();
        // Form order from index.html: full name, email, password
        const inputs = createForm.querySelectorAll('input');
        const fullName = inputs[0]?.value?.trim() || '';
        const email = inputs[1]?.value?.trim() || '';
        const password = inputs[2]?.value || '';
        if (!fullName || !email || !password) {
          showAuthError('All fields required.');
          return;
        }
        // Run the same password rules the backend enforces.
        // This catches weak passwords instantly instead of waiting
        // for a round-trip to the server.
        const pwCheck = checkPasswordStrength(password);
        if (pwCheck.level < 3) {
          showAuthError('Password must be at least 8 characters with an uppercase letter, a lowercase letter, a number, and a special character (!@#$%^&*…).');
          return;
        }
        // Map full_name → username (server pattern: 3-20 chars, [a-zA-Z0-9_]).
        const username = fullName.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 20);
        if (username.length < 3) {
          showAuthError('Username must be at least 3 characters.');
          return;
        }
        try {
          await api.post('/auth/register', { username, email, password });
          // Register returns NO token. Chain a login.
          const login = await api.post('/auth/login', { email, password });
          setToken('session');
          writeStoredUser(login.user);
          applyRole('user');
          authModal.close();
          createForm.reset();
        } catch (err) {
          showAuthError((err && err.message) || 'Sign-up failed.');
        }
      });
    }

    // ---------- Password strength indicator ----------
    // Mirrors the exact rules enforced by the backend
    // (routes/auth.js validateStrongPassword):
    //   1. At least 8 chars
    //   2. At most 128 chars
    //   3. One uppercase letter
    //   4. One lowercase letter
    //   5. One digit
    //   6. One special character
    // The coloured bar + text hint update on every keystroke so the
    // user gets immediate feedback before submitting.
    const PW_RULES = [
      { test: (v) => v.length >= 8,                    msg: 'Use 8+ characters' },
      { test: (v) => v.length <= 128,                  msg: 'At most 128 characters' },
      { test: (v) => /[A-Z]/.test(v),                 msg: 'Add an uppercase letter' },
      { test: (v) => /[a-z]/.test(v),                 msg: 'Add a lowercase letter' },
      { test: (v) => /\d/.test(v),                     msg: 'Add a number' },
      { test: (v) => /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?`~]/.test(v), msg: 'Add a special character (!@#$%^&*…)' },
    ]
    function checkPasswordStrength(pw) {
      const passed = PW_RULES.filter((r) => r.test(pw)).length
      const total  = PW_RULES.length
      const suggestions = PW_RULES.filter((r) => !r.test(pw)).map((r) => r.msg)
      // level 0 = empty, 1 = weak (1-2 rules), 2 = fair (3-4), 3 = good (5), 4 = strong (6/6)
      let level, label, color
      if (!pw) {
        level = 0; label = ''; color = ''
      } else if (passed <= 2) {
        level = 1; label = 'Weak'; color = '#e0556f'
      } else if (passed <= 4) {
        level = 2; label = 'Fair'; color = '#e0b23c'
      } else if (passed === 5) {
        level = 3; label = 'Good'; color = '#3d8bf0'
      } else {
        level = 4; label = 'Strong'; color = '#2e9e5b'
      }
      return { level, label, color, suggestions }
    }

    if (createForm) {
      const pwInput  = createForm.querySelector('input[type="password"]');
      const pwMeter  = createForm.querySelector('.auth-pw-strength');
      if (pwInput && pwMeter) {
        pwInput.addEventListener('input', () => {
          const { level, label, color, suggestions } = checkPasswordStrength(pwInput.value)
          if (!pwInput.value) {
            pwMeter.removeAttribute('data-visible')
            pwMeter.innerHTML = ''
            return
          }
          pwMeter.setAttribute('data-visible', 'true')
          const barWidth = level === 0 ? 0 : (level / 4) * 100
          const ruleHints = suggestions.length > 0
            ? suggestions.slice(0, 3).map((s) => '· ' + s).join('<br>')
            : 'All requirements met.'
          pwMeter.innerHTML =
            '<span class="auth-pw-strength__bar" style="width:' + barWidth + '%;background:' + color + ';display:block"></span>' +
            '<span style="color:' + color + ';font-weight:600">' + label + '</span> — ' + ruleHints
        })
      }
    }
  } else {
    // Pages WITHOUT the auth modal (community.html, question.html,
    // schools.html, subjects.html, etc.): clicking Log In / Sign Up
    // routes to the landing page's modal via the ?auth= deep link —
    // the same mechanism the legacy profile icon uses below. Without
    // this fallback the buttons render but do nothing when clicked.
    document.getElementById('navLoginBtn')?.addEventListener('click', (e) => {
      e.preventDefault();
      window.location.href = 'index.html?auth=signin';
    });
    document.getElementById('navSignupBtn')?.addEventListener('click', (e) => {
      e.preventDefault();
      window.location.href = 'index.html?auth=signup';
    });
  }

  // EDIT 4 (continued): heroContribBtn now opens auth-modal in signup
  // mode (the contrib-modal was deleted along with this handler block).
  document.getElementById('heroContribBtn')?.addEventListener('click', () => openAuth('signup'));

  /* ---------------- Upload Notes modal (USER only) ---------------- */
  const uploadForm = document.getElementById('uploadForm');
  const uploadCard = document.getElementById('uploadCard');
  const noteFileInput = document.getElementById('noteFileInput');
  const noteFileDrop = document.getElementById('noteFileDrop');
  const noteFileList = document.getElementById('noteFileList');
  const uploadFileField = document.getElementById('uploadFileField');
  const uploadGradeField = document.getElementById('uploadGradeField');
  const uploadSubjectField = document.getElementById('uploadSubjectField');
  const uploadSubjectSelect = document.getElementById('uploadSubjectSelect');
  const uploadGradeLevel = document.getElementById('uploadGradeLevel');
  const uploadCollegeFields = document.getElementById('uploadCollegeFields');
  const uploadCollegeDeptField = document.getElementById('uploadCollegeDeptField');
  const uploadCollegeProgramField = document.getElementById('uploadCollegeProgramField');
  const uploadCollegeMajorField = document.getElementById('uploadCollegeMajorField');
  const uploadCollegeMajorLabel = document.getElementById('uploadCollegeMajorLabel');
  const uploadCollegeCategorySelect = document.getElementById('uploadCollegeCategorySelect');
  const uploadCollegeProgramSelect = document.getElementById('uploadCollegeProgramSelect');
  const uploadCollegeMajorSelect = document.getElementById('uploadCollegeMajorSelect');
  const uploadSchoolField = document.getElementById('uploadSchoolField');
  const uploadSchoolSelect = document.getElementById('uploadSchoolSelect');
  const uploadConfirmBtn = document.getElementById('uploadConfirmBtn');
  const uploadCloseBtn = document.getElementById('uploadClose');
  const MAX_UPLOAD_FILES = 10;
  const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
  const ALLOWED_UPLOAD_EXTENSIONS = ['pdf', 'doc', 'docx', 'ppt', 'pptx', 'jpg', 'jpeg', 'png'];
  let selectedUploadFiles = [];
  let uploadOpener = null;
  let uploadSuccessPanel = null;
  let uploadSchoolsLoaded = false;
  let uploadFullSubjectList = []; // senior_high only — cached for "More subjects" expansion
  let subjectLoadSeq = 0;
  const MORE_SUBJECTS_VALUE = '__more_subjects__';

  // Custom-select enhancement is shared (community-shared.js): it works on
  // ANY native <select>, so we resolve it from the shared namespace here.
  const initCustomSelect = (window.OlongNotes?.shared?.initCustomSelect) || (() => {});

  [uploadGradeLevel, uploadSubjectSelect, uploadCollegeCategorySelect, uploadCollegeProgramSelect, uploadCollegeMajorSelect, uploadSchoolSelect]
    .forEach(initCustomSelect);

  // Home-page search-card filters: make School / Grade / Subject dropdowns
  // searchable + scrollable (same custom-select enhancement as the upload
  // modal). They render inside .select wrappers — see CSS for the
  // .select.cselect adjustments that keep the layout intact.
  [document.getElementById('schoolFilter'), document.getElementById('gradeFilter'), document.getElementById('subjectFilter')]
    .filter(Boolean)
    .forEach(initCustomSelect);

  const focusUploadInitial = () => {
    if (!uploadModal.isOpen()) return;
    requestAnimationFrame(() => {
      if (window.matchMedia('(min-width: 641px)').matches) {
        uploadForm?.querySelector('input[name="title"]')?.focus({ preventScroll: true });
      } else if (uploadCard) {
        // Mobile bottom sheet: focus the card, never a text input (the
        // on-screen keyboard would pop up and cover the sheet).
        uploadCard.focus({ preventScroll: true });
      }
    });
  };

  const uploadModal = createModal({
    panel: document.getElementById('uploadModal'),
    backdrop: document.getElementById('uploadBackdrop'),
    closeBtn: uploadCloseBtn,
    bodyClass: 'upload-modal-open',
    canClose: () => uploadForm?.dataset.uploading !== '1',
    onOpen: () => { focusUploadInitial(); },
    onClose: () => {
      if (uploadOpener && document.contains(uploadOpener)) uploadOpener.focus({ preventScroll: true });
      uploadOpener = null;
    },
    trapFocus: true,
  });

  const createUploadOption = (value, label, disabled = false, selected = false) => {
    const option = document.createElement('option');
    option.value = value == null ? '' : String(value);
    option.textContent = label;
    if (disabled) option.disabled = true;
    if (selected) option.selected = true;
    return option;
  };

  const resetSelect = (select, placeholder, disabled = true) => {
    if (!select) return;
    select.innerHTML = '';
    select.appendChild(createUploadOption('', placeholder, true, true));
    select.disabled = disabled;
  };

  const populateSelect = (select, items, valueKey, labelKey, placeholder) => {
    if (!select) return;
    resetSelect(select, placeholder, !Array.isArray(items) || items.length === 0);
    if (!Array.isArray(items) || items.length === 0) return;
    select.disabled = false;
    items.forEach((item) => {
      const value = item[valueKey];
      const label = item[labelKey] || item[valueKey] || 'Unnamed';
      select.appendChild(createUploadOption(value, label));
    });
  };

  const mapGradeLevelToEducationLevel = (gradeLevel) => {
    if (gradeLevel === 'Grade 11' || gradeLevel === 'Grade 12') return 'senior_high';
    return 'k10';
  };

  /* ---- Errors: top banner + inline field errors ---- */

  const clearUploadError = () => {
    uploadForm?.querySelector('.auth-form__error')?.remove();
  };

  const showUploadError = (msg, { reveal = true } = {}) => {
    if (!uploadForm) return;
    let el = uploadForm.querySelector('.auth-form__error');
    if (!el) {
      el = document.createElement('div');
      el.className = 'auth-form__error upload-form-error';
      el.setAttribute('role', 'alert');
      uploadForm.prepend(el);
    }
    el.textContent = msg;
    if (reveal) el.scrollIntoView({ block: 'nearest' });
  };

  const clearFieldError = (fieldEl) => {
    if (!fieldEl) return;
    fieldEl.classList.remove('auth-field--invalid');
    fieldEl.querySelectorAll('.auth-field__error').forEach((el) => el.remove());
    fieldEl.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
  };

  const getUploadFieldControl = (fieldEl) => {
    if (!fieldEl) return null;
    if (fieldEl.id === 'uploadFileField') return noteFileInput;
    return fieldEl.querySelector('.cselect__trigger')
      || fieldEl.querySelector('input:not([type="file"]):not(.cselect__native), textarea, select:not(.cselect__native)');
  };

  const showFieldError = (fieldEl, msg) => {
    if (!fieldEl) { showUploadError(msg); return; }
    clearFieldError(fieldEl);
    fieldEl.classList.add('auth-field--invalid');
    const errorEl = document.createElement('span');
    errorEl.className = 'auth-field__error';
    errorEl.textContent = msg;
    fieldEl.appendChild(errorEl);
    const control = getUploadFieldControl(fieldEl);
    if (control) {
      control.setAttribute('aria-invalid', 'true');
      control.focus({ preventScroll: true });
    }
    fieldEl.scrollIntoView({
      block: 'center',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  };

  const clearAllFieldErrors = () => {
    uploadForm?.querySelectorAll('.auth-field--invalid').forEach((fieldEl) => clearFieldError(fieldEl));
  };

  const clearModeFieldErrors = () => {
    [uploadGradeField, uploadSubjectField, uploadCollegeDeptField, uploadCollegeProgramField, uploadCollegeMajorField]
      .forEach((fieldEl) => clearFieldError(fieldEl));
  };

  /* ---- Selected files: validation, list rendering, picker + drag&drop ---- */

  const fileExtension = (name) => {
    const str = String(name || '');
    const dot = str.lastIndexOf('.');
    return dot >= 0 ? str.slice(dot + 1).toLowerCase() : '';
  };

  const formatFileSize = (bytes) => {
    const size = Number(bytes) || 0;
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  };

  const validateFileSelection = (files) => {
    const list = Array.from(files || []);
    if (list.length === 0) return 'Please choose at least one file.';
    if (list.length > MAX_UPLOAD_FILES) return `You can upload up to ${MAX_UPLOAD_FILES} files at a time.`;
    const unsupported = list.find((f) => !ALLOWED_UPLOAD_EXTENSIONS.includes(fileExtension(f.name)));
    if (unsupported) {
      return `"${unsupported.name}" is not a supported file type. Use PDF, DOC, DOCX, PPT, PPTX, JPG or PNG.`;
    }
    const empty = list.find((f) => f.size === 0);
    if (empty) return `"${empty.name}" is empty.`;
    const tooBig = list.find((f) => f.size > MAX_UPLOAD_BYTES);
    if (tooBig) return `"${tooBig.name}" is larger than 10 MB.`;
    return '';
  };

  const renderSelectedFiles = () => {
    if (!noteFileList) return;
    noteFileList.textContent = '';
    const count = selectedUploadFiles.length;
    noteFileList.hidden = count === 0;
    noteFileDrop?.classList.toggle('has-file', count > 0);
    selectedUploadFiles.forEach((file, index) => {
      const item = document.createElement('li');
      item.className = 'file-list__item';

      const ext = document.createElement('span');
      ext.className = 'file-list__ext';
      ext.textContent = (fileExtension(file.name) || 'file').toUpperCase();

      const name = document.createElement('span');
      name.className = 'file-list__name';
      name.title = file.name;
      name.textContent = file.name;

      const size = document.createElement('span');
      size.className = 'file-list__size';
      size.textContent = formatFileSize(file.size);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'file-list__remove';
      remove.setAttribute('aria-label', `Remove ${file.name}`);
      remove.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>';
      remove.addEventListener('click', () => {
        selectedUploadFiles.splice(index, 1);
        renderSelectedFiles();
        if (uploadFileField) clearFieldError(uploadFileField);
      });

      item.append(ext, name, size, remove);
      noteFileList.appendChild(item);
    });
  };

  const handleFilesPicked = (fileList, { append = false } = {}) => {
    const incoming = Array.from(fileList || []).filter((file) => file instanceof File);
    const candidate = append ? selectedUploadFiles.concat(incoming) : incoming;
    if (candidate.length === 0) {
      selectedUploadFiles = [];
      renderSelectedFiles();
      if (uploadFileField) clearFieldError(uploadFileField);
      return;
    }
    const error = validateFileSelection(candidate);
    if (error) {
      if (uploadFileField) showFieldError(uploadFileField, error);
      return;
    }
    if (uploadFileField) clearFieldError(uploadFileField);
    selectedUploadFiles = candidate;
    renderSelectedFiles();
  };

  const subjectTrackStrand = (subject) => {
    const strand = subject.shs_strands;
    return {
      strandName: strand ? strand.strand_name : null,
      trackName: strand && strand.shs_tracks ? strand.shs_tracks.track_name : null,
    };
  };

  const populateSubjectSelectGrouped = (select, items, placeholder) => {
    if (!select) return;
    select.innerHTML = '';
    select.appendChild(createUploadOption('', placeholder, true, true));
    select.disabled = items.length === 0;
    if (items.length === 0) return;

    const grouped = new Map();
    items.forEach((item) => {
      const { trackName, strandName } = subjectTrackStrand(item);
      const track = trackName || 'Other';
      const strand = strandName || 'General';
      if (!grouped.has(track)) grouped.set(track, new Map());
      const strandMap = grouped.get(track);
      if (!strandMap.has(strand)) strandMap.set(strand, []);
      strandMap.get(strand).push(item);
    });

    grouped.forEach((strandMap, trackName) => {
      strandMap.forEach((subjects, strandName) => {
        const optgroup = document.createElement('optgroup');
        optgroup.label = `${trackName} — ${strandName}`;
        subjects.forEach((subject) => {
          optgroup.appendChild(createUploadOption(subject.id, subject.subject_name));
        });
        select.appendChild(optgroup);
      });
    });
  };

  const loadSubjectsForLevel = async (educationLevel) => {
    const seq = ++subjectLoadSeq;
    try {
      const data = await window.OlongNotes.api.get(`/subjects?education_level=${encodeURIComponent(educationLevel)}`);
      if (seq !== subjectLoadSeq) return;
      const subjects = Array.isArray(data) ? data : [];

      if (educationLevel === 'senior_high') {
        uploadFullSubjectList = subjects;
        const core = subjects.filter((s) => !s.shs_strands);
        const hasMore = subjects.length > core.length;
        resetSelect(uploadSubjectSelect, 'Select a subject', core.length === 0 && !hasMore);
        core.forEach((s) => uploadSubjectSelect.appendChild(createUploadOption(s.id, s.subject_name)));
        if (hasMore) {
          const moreOpt = createUploadOption(MORE_SUBJECTS_VALUE, 'More subjects...');
          moreOpt.dataset.action = 'more';
          uploadSubjectSelect.appendChild(moreOpt);
        }
      } else {
        uploadFullSubjectList = [];
        populateSelect(uploadSubjectSelect, subjects, 'id', 'subject_name', 'Select a subject');
      }
    } catch (err) {
      if (seq !== subjectLoadSeq) return;
      resetSelect(uploadSubjectSelect, 'Unable to load subjects');
      showUploadError('Could not load subjects. Please try again.', { reveal: false });
      console.error('[upload] Failed to load subjects for', educationLevel, err);
    }
  };

  // College Department → Program (→ Major) cascade is shared with the
  // Q&A ask modal (community-shared.js → createCollegeCascade). We keep
  // the upload page's own wrappers so callers below don't change, but the
  // fetch/populate/disabled logic lives in ONE place. Guarded: script.js
  // is also loaded on pages that do NOT include community-shared.js.
  const collegeCascade =
    window.OlongNotes?.shared?.createCollegeCascade &&
    uploadCollegeCategorySelect && uploadCollegeProgramSelect && uploadCollegeMajorSelect
      ? window.OlongNotes.shared.createCollegeCascade({
          api: window.OlongNotes?.api,
          categorySelect: uploadCollegeCategorySelect,
          programSelect: uploadCollegeProgramSelect,
          majorSelect: uploadCollegeMajorSelect,
          onError: (msg) => {
            if (uploadGradeLevel && uploadGradeLevel.value === 'College') {
              showUploadError(msg, { reveal: false });
            }
          },
        })
      : null;

  const loadCollegeCategories = () => collegeCascade?.populateDepartments();
  const loadProgramsForCategory = (categoryId) => collegeCascade?.loadProgramsForCategory?.(categoryId);
  const loadMajorsForProgram = (programId) => collegeCascade?.loadMajorsForProgram?.(programId);

  const loadSchoolsForUpload = async () => {
    if (uploadSchoolsLoaded || !uploadSchoolSelect) return;
    try {
      const data = await window.OlongNotes.api.get('/schools');
      const schools = Array.isArray(data) ? data : [];
      uploadSchoolSelect.innerHTML = '';
      uploadSchoolSelect.appendChild(createUploadOption('', 'No specific school', false, true));
      schools.forEach((s) => uploadSchoolSelect.appendChild(createUploadOption(s.id, s.school_name)));
      uploadSchoolsLoaded = true;
    } catch (err) {
      uploadSchoolSelect.innerHTML = '';
      uploadSchoolSelect.appendChild(createUploadOption('', 'No specific school', false, true));
      showUploadError('Could not load the schools list. You can still upload without selecting one.', { reveal: false });
      console.error('[upload] Failed to load schools', err);
    }
  };

  const showCollegeMode = async () => {
    // Cancel any in-flight subject load for a previous non-College grade so
    // its late response cannot touch the (now hidden) subject select.
    subjectLoadSeq++;
    clearModeFieldErrors();
    if (uploadSubjectField) uploadSubjectField.style.display = 'none';
    if (uploadSubjectSelect) uploadSubjectSelect.disabled = true;
    if (uploadCollegeFields) uploadCollegeFields.style.display = 'grid';
    await loadCollegeCategories();
  };

  const showK10OrShsMode = async (gradeLevel) => {
    clearModeFieldErrors();
    if (uploadCollegeFields) uploadCollegeFields.style.display = 'none';
    resetSelect(uploadCollegeCategorySelect, 'Select a department', true);
    resetSelect(uploadCollegeProgramSelect, 'Select a program', true);
    resetSelect(uploadCollegeMajorSelect, 'Select a major (optional)', true);
    if (uploadCollegeMajorLabel) uploadCollegeMajorLabel.textContent = 'Major';
    if (uploadSubjectField) uploadSubjectField.style.display = '';
    await loadSubjectsForLevel(mapGradeLevelToEducationLevel(gradeLevel));
  };

  const resetUploadFieldsToPlaceholder = () => {
    uploadFullSubjectList = [];
    clearModeFieldErrors();
    if (uploadSubjectField) uploadSubjectField.style.display = '';
    resetSelect(uploadSubjectSelect, 'Select grade level first', true);
    if (uploadCollegeFields) uploadCollegeFields.style.display = 'none';
    resetSelect(uploadCollegeCategorySelect, 'Select a department', true);
    resetSelect(uploadCollegeProgramSelect, 'Select a program', true);
    resetSelect(uploadCollegeMajorSelect, 'Select a major (optional)', true);
    if (uploadCollegeMajorLabel) uploadCollegeMajorLabel.textContent = 'Major';
    if (uploadSchoolSelect) {
      uploadSchoolSelect.value = '';
      uploadSchoolSelect.refreshCselect?.();
    }
  };

  const setUploading = (isUploading) => {
    if (!uploadForm) return;
    if (isUploading) uploadForm.dataset.uploading = '1';
    else delete uploadForm.dataset.uploading;
    uploadForm.classList.toggle('is-uploading', isUploading);
    uploadForm.setAttribute('aria-busy', String(isUploading));
    if (uploadConfirmBtn) {
      uploadConfirmBtn.disabled = isUploading;
      uploadConfirmBtn.classList.toggle('is-uploading', isUploading);
      const label = uploadConfirmBtn.querySelector('.upload-submit__label');
      if (label) label.textContent = isUploading ? 'Uploading…' : 'Upload Notes';
    }
    if (uploadCloseBtn) uploadCloseBtn.disabled = isUploading;
  };

  const hideUploadSuccess = () => {
    if (uploadSuccessPanel) uploadSuccessPanel.hidden = true;
    if (uploadForm) uploadForm.hidden = false;
  };

  const showUploadSuccess = (message) => {
    if (!uploadForm) return;
    if (uploadCard) uploadCard.scrollTop = 0;
    uploadForm.scrollTop = 0;
    uploadForm.hidden = true;
    if (!uploadSuccessPanel) {
      uploadSuccessPanel = document.createElement('div');
      uploadSuccessPanel.id = 'uploadSuccess';
      uploadSuccessPanel.className = 'upload-success';
      uploadSuccessPanel.setAttribute('role', 'status');
      uploadSuccessPanel.hidden = true;
      uploadSuccessPanel.innerHTML =
        '<div class="upload-success__box">' +
          '<span class="upload-success__icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg></span>' +
          '<div class="upload-success__text"><h3>Submitted for review</h3><p class="upload-success__message"></p></div>' +
        '</div>' +
        '<div class="upload-success__actions">' +
          '<button type="button" class="btn btn--outline" id="uploadAnotherBtn">Upload another</button>' +
          '<button type="button" class="btn btn--primary" id="uploadSuccessDone">Done</button>' +
        '</div>';
      uploadForm.insertAdjacentElement('afterend', uploadSuccessPanel);
      uploadSuccessPanel.querySelector('#uploadSuccessDone').addEventListener('click', () => uploadModal.close());
      uploadSuccessPanel.querySelector('#uploadAnotherBtn').addEventListener('click', () => {
        resetUploadForm();
        if (uploadCard) uploadCard.scrollTop = 0;
        if (uploadForm) uploadForm.scrollTop = 0;
        focusUploadInitial();
      });
    }
    uploadSuccessPanel.querySelector('.upload-success__message').textContent = message;
    uploadSuccessPanel.hidden = false;
  };

  const resetUploadForm = () => {
    uploadForm?.reset();
    if (uploadGradeLevel) {
      uploadGradeLevel.value = '';
      uploadGradeLevel.refreshCselect?.();
    }
    resetUploadFieldsToPlaceholder();
    clearUploadError();
    clearAllFieldErrors();
    hideUploadSuccess();
    selectedUploadFiles = [];
    renderSelectedFiles();
    setUploading(false);
  };

  const openUploadModal = () => {
    uploadOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    resetUploadForm();
    uploadModal.open();
    if (uploadCard) uploadCard.scrollTop = 0;
    if (uploadForm) uploadForm.scrollTop = 0;
    // Load the optional school list in the background; do not block opening.
    loadSchoolsForUpload();
  };

  // Expose the existing upload-modal opener so other pages (e.g. the
  // profile page's "+ New Note" button) can reuse THIS modal + its form
  // logic/validation instead of building a new one. Guarded so callers
  // can gracefully fall back to index.html#upload if API/Auth is absent.
  try {
    window.OlongNotes = window.OlongNotes || {};
    window.OlongNotes.openUploadModal = openUploadModal;
  } catch (_) { /* best-effort */ }

  document.getElementById('heroUploadBtn')?.addEventListener('click', () => {
    if (!roleAllowedForUpload()) {
      alert('You need to be a contributor (limited, verified, or admin) to upload. Contact an admin to upgrade your account.');
      return;
    }
    openUploadModal();
  });

  noteFileInput?.addEventListener('change', () => {
    handleFilesPicked(noteFileInput.files, { append: false });
    // Clear the native input so picking the same file again fires change
    // again — selectedUploadFiles is the source of truth.
    noteFileInput.value = '';
  });

  if (noteFileDrop) {
    const hasDroppedFiles = (e) => Boolean(e.dataTransfer) && Array.from(e.dataTransfer.types || []).includes('Files');
    noteFileDrop.addEventListener('dragenter', (e) => {
      if (!hasDroppedFiles(e)) return;
      e.preventDefault();
      noteFileDrop.classList.add('is-dragover');
    });
    noteFileDrop.addEventListener('dragover', (e) => {
      if (!hasDroppedFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      noteFileDrop.classList.add('is-dragover');
    });
    noteFileDrop.addEventListener('dragleave', (e) => {
      if (!noteFileDrop.contains(e.relatedTarget)) noteFileDrop.classList.remove('is-dragover');
    });
    noteFileDrop.addEventListener('drop', (e) => {
      if (!hasDroppedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      noteFileDrop.classList.remove('is-dragover');
      handleFilesPicked(e.dataTransfer.files, { append: true });
    });
  }

  uploadGradeLevel?.addEventListener('change', async () => {
    const selectedLevel = uploadGradeLevel.value;
    if (!selectedLevel) {
      resetUploadFieldsToPlaceholder();
    } else if (selectedLevel === 'College') {
      await showCollegeMode();
    } else {
      await showK10OrShsMode(selectedLevel);
    }
  });

  uploadCollegeCategorySelect?.addEventListener('change', async () => {
    await loadProgramsForCategory(uploadCollegeCategorySelect.value);
  });

  uploadCollegeProgramSelect?.addEventListener('change', async () => {
    const result = await loadMajorsForProgram(uploadCollegeProgramSelect.value);
    if (uploadCollegeMajorLabel && result && !result.stale) {
      uploadCollegeMajorLabel.textContent =
        result.kind === 'subjects' ? 'Subject' : result.kind === 'majors' ? 'Major' : 'Major / Subject';
    }
  });

  uploadSubjectSelect?.addEventListener('change', () => {
    if (uploadSubjectSelect.value === MORE_SUBJECTS_VALUE) {
      populateSubjectSelectGrouped(uploadSubjectSelect, uploadFullSubjectList, 'Select a subject');
    }
  });

  if (uploadForm) {
    // Typing / selecting clears that field's inline error. The top banner
    // stays until the next submit. The file input manages its own error in
    // handleFilesPicked (an invalid pick must keep its message visible).
    const clearClosestFieldError = (e) => {
      if (e.target === noteFileInput) return;
      const fieldEl = e.target instanceof Element ? e.target.closest('.auth-field') : null;
      if (fieldEl) clearFieldError(fieldEl);
    };
    uploadForm.addEventListener('input', clearClosestFieldError);
    uploadForm.addEventListener('change', clearClosestFieldError);
  }

  const validateUploadForm = () => {
    if (!uploadForm) return false;
    const titleInput = uploadForm.querySelector('input[name="title"]');
    const captionInput = uploadForm.querySelector('textarea[name="caption"]');
    if (!String(titleInput?.value || '').trim()) {
      showFieldError(titleInput?.closest('.auth-field'), 'Please enter a title.');
      return false;
    }
    if (!String(captionInput?.value || '').trim()) {
      showFieldError(captionInput?.closest('.auth-field'), 'Please enter a caption.');
      return false;
    }
    const gradeLevel = uploadGradeLevel?.value || '';
    if (!gradeLevel) {
      showFieldError(uploadGradeField, 'Please select a grade level.');
      return false;
    }
    if (gradeLevel === 'College') {
      if (!uploadCollegeCategorySelect?.value) {
        showFieldError(uploadCollegeDeptField, 'Please select a department.');
        return false;
      }
      if (!uploadCollegeProgramSelect?.value) {
        showFieldError(uploadCollegeProgramField, 'Please select a program.');
        return false;
      }
    } else if (!uploadSubjectSelect?.value) {
      showFieldError(uploadSubjectField, 'Please select a subject before uploading.');
      return false;
    }
    const fileError = validateFileSelection(selectedUploadFiles);
    if (fileError) {
      showFieldError(uploadFileField, fileError);
      return false;
    }
    return true;
  };

  const handleUploadSubmit = async (e) => {
    e.preventDefault();
    if (uploadForm.dataset.uploading === '1') return;

    clearUploadError();
    clearAllFieldErrors();
    if (!validateUploadForm()) return;

    const fd = new FormData(uploadForm);
    const title = String(fd.get('title') || '').trim();
    const caption = String(fd.get('caption') || '').trim();
    const gradeLevel = uploadGradeLevel?.value || '';
    const fileList = selectedUploadFiles.slice();

    setUploading(true);

    try {
      let subjectId = '';
      if (gradeLevel === 'College') {
        // The College cascade can populate the Major dropdown with either
        //   - child majors (programs with parent_program_id = <program>)
        //   - subjects (when the program has no child majors)
        // Each <option> carries a data-kind tag from createCollegeCascade
        // so we can tell which kind the user picked. If the user picked
        // a subject, use it directly. If they picked a major (or left
        // the dropdown empty), resolve to the first subject under the
        // program/major.
        const majorVal = uploadCollegeMajorSelect?.value || '';
        const majorKind = uploadCollegeMajorSelect
          ?.querySelector(`option[value="${CSS.escape(majorVal)}"]`)
          ?.dataset?.kind || '';
        if (majorKind === 'subject' && majorVal) {
          subjectId = String(majorVal);
        } else {
          const lookupId = majorVal || uploadCollegeProgramSelect?.value || '';
          if (lookupId && window.OlongNotes?.api) {
            try {
              const subjects = await window.OlongNotes.api.get(`/subjects?program_id=${encodeURIComponent(lookupId)}`);
              const list = Array.isArray(subjects) ? subjects : [];
              if (list.length > 0) subjectId = String(list[0].id);
            } catch (_) {
              // Lookup failed — fall through with empty subjectId.
            }
          }
        }
      } else {
        subjectId = uploadSubjectSelect?.value || '';
      }

      const remapped = new FormData();
      remapped.append('title', title);
      remapped.append('annotation', caption);
      remapped.append('grade_level', gradeLevel);
      if (subjectId) remapped.append('subject_id', subjectId);
      remapped.append('school_id', uploadSchoolSelect?.value || '');
      fileList.forEach((file) => remapped.append('file', file));

      const ON2 = window.OlongNotes || {};
      const data = await ON2.api.upload('/notes', remapped, { auth: true });
      const created = data && data.note;
      const notes = data && (data.notes || []);
      const firstNote = created || (notes && notes[0]);
      const successMessage = (data && data.message) || 'Note uploaded successfully. It will appear after admin review.';

      if (firstNote && firstNote.status === 'published' && firstNote.id) {
        // Admin uploads are published immediately → the viewer can load them.
        setUploading(false);
        uploadModal.close();
        resetUploadForm();
        window.location.href = `document-viewer.html?id=${encodeURIComponent(firstNote.id)}`;
        return;
      }

      // Non-admin uploads are pending, and GET /api/notes/:id only serves
      // published notes — so confirm inside the modal instead of redirecting
      // to a viewer that would show "This note doesn't exist".
      setUploading(false);
      resetUploadForm();
      showUploadSuccess(successMessage);
    } catch (err) {
      const ON2 = window.OlongNotes || {};
      if (err && err.status === 401) {
        if (ON2.clearToken) ON2.clearToken();
        if (ON2.applyRole) ON2.applyRole('viewer');
        setUploading(false);
        uploadModal.close();
        resetUploadForm();
        if (document.getElementById('authCard')) openAuth('signin');
        else window.location.href = 'index.html?auth=signin';
        return;
      }
      showUploadError((err && err.message) || 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  if (uploadForm) {
    // Guard against double-binding: remove then re-add so hot-reloads /
    // multiple initializations never stack duplicate submit handlers.
    uploadForm.removeEventListener('submit', handleUploadSubmit);
    uploadForm.addEventListener('submit', handleUploadSubmit);
  }

  /* ---------------- CTA "Upload Notes" button (role-dependent target) ----------------
     EDIT 6: viewer path now opens auth-modal signup (no more contrib-modal). */
  document.getElementById('ctaContribBtn')?.addEventListener('click', () => {
    if (document.body.dataset.role === 'user') {
      if (!roleAllowedForUpload()) {
        alert('You need to be a contributor (limited, verified, or admin) to upload. Contact an admin to upgrade your account.');
        return;
      }
      openUploadModal();
    } else {
      openAuth('signup');
    }
  });

  /* =======================================================
     APPLY ROLE
     The one function that knows what each perspective looks
     like. Everything above just wires up behavior; this wires
     up *visibility*.
     ======================================================= */
  // Modern navbar (index.html): guest actions group + profile chip.
  const navGuestActions = document.getElementById('navGuestActions');
  const navProfileChip = document.getElementById('navProfileChip');
  const navProfileName = document.getElementById('navProfileName');
  const navProfileAvatar = document.getElementById('navProfileAvatar');

  // Legacy navbar (document-viewer.html): profile icon.
  const legacyLoginBtn = document.getElementById('navLoginBtn');
  const legacySignupBtn = document.getElementById('navSignupBtn');
  const legacyProfileIcon = document.querySelector('.profile-icon');
  const navLogoutBtn = document.getElementById('navLogoutBtn');

  const heroContribBtn = document.getElementById('heroContribBtn');
  const heroUploadBtn = document.getElementById('heroUploadBtn');
  const topContributorsSection = document.getElementById('topContributorsSection');

  /* NOTE: applyRole() is defined at module scope (above) and runs first
     in this handler, so the auth-state visibility is always applied even
     if a later init block throws. The `const` refs above are kept only
     for the click listeners below. */

  // EDIT 11: navbar profile chip → navigate to own profile (logout lives
  // in the Settings tab on the profile page — clicking the avatar should
  // take the user to their profile, not log them out).
  navProfileChip?.addEventListener('click', (e) => {
    e.preventDefault();
    const u = readStoredUser();
    const selfId = u && (u.id || u.user_id);
    if (!selfId) return;
    window.location.href = `profile.html?user=${encodeURIComponent(selfId)}`;
  });

  // Log Out from the index navbar. The profile page was the only place to
  // log out, and it needs a profile id — so a broken session left the user
  // stuck signed in. This path needs no profile: it revokes the server
  // session (best effort), ends the Supabase session and clears local keys.
  navLogoutBtn?.addEventListener('click', async () => {
    if (!confirm('Log out of OlongNotes?')) return;

    const gw = window.OlongNotes && window.OlongNotes.googleAuth;
    if (gw && typeof gw.signOutGoogle === 'function') {
      try { await gw.signOutGoogle(); } catch (_) { /* clear anyway */ }
    } else {
      const ON = window.OlongNotes || {};
      if (ON.api && ON.getToken && ON.getToken()) {
        try { await ON.api.post('/auth/logout', null, { auth: true }); } catch (_) {}
      }
      if (ON.clearToken) ON.clearToken();
      try { localStorage.removeItem(USER_STORAGE_KEY); } catch (_) {}
      if (ON.clearSupabaseSession) ON.clearSupabaseSession();
    }

    window.location.href = 'index.html';
  });

  // Legacy navbar profile icon (document-viewer.html etc.) — same nav
  // behavior: logged in → own profile; logged out → bounce to index
  // with the auth modal open in signin mode (index.html owns the modal).
  legacyProfileIcon?.addEventListener('click', (e) => {
    e.preventDefault();
    const u = readStoredUser();
    const selfId = u && (u.id || u.user_id);
    if (selfId) {
      window.location.href = `profile.html?user=${encodeURIComponent(selfId)}`;
      return;
    }
    window.location.href = 'index.html?auth=signin';
  });

// EDIT 7: dev role switcher block — DELETED. Real session decides role.
  // (applyRole(resolveRole()) already ran at the top of this handler, so
  // the auth-state visibility is guaranteed even if a later block threw.)

  /* ---------------- ?auth= deep-link from other pages ----------------
   Other pages (recent-activities.html, etc.) don't carry the auth
   modal — when an unauthenticated viewer clicks Log In / Sign Up
   there, they're routed here with `?auth=signin` or `?auth=signup`
   and we open the modal in the requested mode. If the viewer is
   already signed in, no-op. The query string is cleaned from the
   address bar so a refresh doesn't re-open the modal. */
  try {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('auth');
    if ((mode === 'signin' || mode === 'signup') && resolveRole() === 'viewer') {
      openAuth(mode === 'signup' ? 'signup' : 'signin');
      params.delete('auth');
      const cleaned = params.toString();
      const next = window.location.pathname + (cleaned ? `?${cleaned}` : '') + window.location.hash;
      window.history.replaceState({}, '', next);
    }
  } catch (_) { /* query-string inspection is best-effort */ }

  /* ---------------- Discover heading typewriter ----------------
   Watches the section heading above the 3-card Discover / Learn /
   Interact row. When ~50% of it scrolls into view, types the
   heading text character-by-character (40ms / char — natural
   typing pace). Fires once per page load (observer unobserves
   after first trigger) and respects prefers-reduced-motion by
   showing the full heading immediately.

   Markup contract (matches index.html):
     <h2 class="discover-heading" data-typewriter
         data-typewriter-text="Everything you need to learn and share, in one place.">
       <span class="discover-heading__text" aria-hidden="true"></span>
       <span class="discover-heading__sr">…</span>
       <span class="discover-heading__cursor" aria-hidden="true">|</span>
     </h2>

   The .discover-heading__sr copy is read by screen readers even
   before JS runs (or if JS fails to load), so the section still
   has an accessible heading. The visible text + cursor are
   decorative duplicates. */
  const typewriterHeading = document.querySelector('.discover-heading[data-typewriter]');
  if (typewriterHeading) {
    const textEl = typewriterHeading.querySelector('.discover-heading__text');
    const cursorEl = typewriterHeading.querySelector('.discover-heading__cursor');
    const fullText = typewriterHeading.getAttribute('data-typewriter-text') || '';

    // Reduced motion: skip the animation entirely. Show full text,
    // hide the cursor, mark as typed so the cursor stays gone if
    // styles re-evaluate. No observer needed — no scroll trigger.
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion || !fullText || !textEl || !cursorEl) {
      if (textEl) textEl.textContent = fullText;
      if (cursorEl) cursorEl.style.display = 'none';
      typewriterHeading.classList.add('is-typed');
    } else {
      // 40ms per character = ~25 chars/sec, natural typing pace.
      // Slight jitter (±20ms) keeps the animation from feeling
      // mechanical on longer strings. Random within range per char.
      const PER_CHAR_BASE_MS = 40;
      const PER_CHAR_JITTER_MS = 20;

      const runTypewriter = () => {
        let i = 0;
        const tick = () => {
          if (i <= fullText.length) {
            textEl.textContent = fullText.slice(0, i);
            i += 1;
            const delay = PER_CHAR_BASE_MS + Math.floor(Math.random() * PER_CHAR_JITTER_MS);
            setTimeout(tick, delay);
          } else {
            // Typing complete — fade the cursor out via the
            // .is-typed class so the heading lands on the final
            // clean look the design intended.
            typewriterHeading.classList.add('is-typed');
          }
        };
        tick();
      };

      // IntersectionObserver fires once when ~50% of the heading
      // is visible. threshold: 0.5 means "50% of the element".
      // { once: true } via unobserving in the callback is the
      // bulletproof version (Safari < 15.4 didn't support the
      // once option on IO callbacks).
      if ('IntersectionObserver' in window) {
        const io = new IntersectionObserver((entries, obs) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              obs.unobserve(entry.target); // fire once, never again
              runTypewriter();
              break;
            }
          }
        }, { threshold: 0.5 });
        io.observe(typewriterHeading);
      } else {
        // Very old browsers without IO: just run it immediately.
        // The heading still appears (no IntersectionObserver
        // support = no animation library guarantee either way).
        runTypewriter();
      }
    }
  }

  /* ---------------- Discover stat pills scroll-in ----------------
   The 3 stat pills (.discover-badge) stagger in left-to-right with a
   fade+rise entrance — feels like part of the same scroll choreography
   as the typewriter heading above.

   Markup contract: 3 siblings (.discover-badge) inside .discover-badge-list.
   Reduced motion users see the final state immediately (handled in CSS). */
  const reduceMotionForReveal = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (!reduceMotionForReveal && 'IntersectionObserver' in window) {
    // ---- Stat pills: stagger the 3 badges when the badge-list is
    // ~25% visible. 80ms stagger between siblings so they cascade
    // left-to-right without feeling slow. ----
    const badgeList = document.querySelector('.discover-badge-list');
    if (badgeList) {
      const badges = Array.from(badgeList.querySelectorAll('.discover-badge'));
      const badgeIO = new IntersectionObserver((entries, obs) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            badges.forEach((badge, idx) => {
              setTimeout(() => badge.classList.add('is-visible'), idx * 80);
            });
            obs.unobserve(entry.target);
            break;
          }
        }
      }, { threshold: 0.25 });
      badgeIO.observe(badgeList);
    }
  } else {
    // No IO support or reduced motion: reveal everything immediately
    // so nothing stays at opacity:0 forever.
    document.querySelectorAll('.discover-badge').forEach((el) => {
      el.classList.add('is-visible');
    });
  }

  /* ---------------- Top Contributors mobile scroll-in ----------------
     Mobile-only entrance: the 4 .contributor-card elements fade + rise
     in sequence as the user scrolls the section into view. Desktop
     skips this entirely — the @media (min-width: 769px) block in
     style.css keeps cards at their final state by default, so the
     desktop layout is bit-identical to before this was added.

     Markup contract: 4 siblings (.contributor-card) inside .contributors-grid.
     Reduced motion + no-IO users see the final state immediately
     (handled by the CSS fallback + the else branch below). */
  const isMobileViewport = window.matchMedia('(max-width: 768px)').matches;
  const contributorsGrid = document.querySelector('.contributors-grid');

  if (contributorsGrid) {
    if (isMobileViewport && !reduceMotionForReveal && 'IntersectionObserver' in window) {
      // ---- Mobile + IO: stagger the 4 cards when ~20% of the grid
      // is visible. 100ms stagger so 4 cards finish cascading in
      // ~400ms — feels responsive without dragging. ----
      const cards = Array.from(contributorsGrid.querySelectorAll('.contributor-card'));
      const contributorsIO = new IntersectionObserver((entries, obs) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            cards.forEach((card, idx) => {
              setTimeout(() => card.classList.add('is-visible'), idx * 100);
            });
            obs.unobserve(entry.target);
            break;
          }
        }
      }, { threshold: 0.2 });
      contributorsIO.observe(contributorsGrid);
    } else {
      // Desktop, reduced motion, or no IO: reveal all cards
      // immediately so the section never sits empty.
      contributorsGrid.querySelectorAll('.contributor-card').forEach((el) => {
        el.classList.add('is-visible');
      });
    }
  }
});