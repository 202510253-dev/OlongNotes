// ===================== PROFILE PAGE CONTROLLER =====================
// Self-contained IIFE wired to the profile API endpoints.
//
// Conventions:
// - All dynamic text goes through textContent or escapeHtml.
// - No native alert/confirm/prompt and no inline event handlers.
// - Owner-only panels (Bookmarks, Settings) are gated in activate() and
//   in the boot deep-link path, not just hidden with CSS.
// - One shared modal controller handles confirm, message, and collection
//   dialogs with stacking, focus trap/restore, inert background, and body
//   scroll lock.

(function () {
  'use strict';

  const ON = window.OlongNotes || {};
  const api = ON.api;
  const escapeHtml = ON.escapeHtml || ((s) => String(s ?? ''));
  const getToken = ON.getToken || (() => null);

  // ---------- Utilities ----------

  function readJSON(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); }
    catch (_) { return null; }
  }

  function initialsOf(name) {
    if (!name) return '?';
    const cleaned = String(name).trim();
    if (!cleaned) return '?';
    return cleaned.slice(0, 2).toUpperCase();
  }

  function formatCount(n) {
    if (typeof n !== 'number' || Number.isNaN(n)) return '0';
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}K`;
    return String(n);
  }

  function joinedLabel(createdAt) {
    if (!createdAt) return '—';
    const t = new Date(createdAt).getTime();
    if (Number.isNaN(t)) return '—';
    const days = Math.floor((Date.now() - t) / (1000 * 60 * 60 * 24));
    if (days < 1) return 'Today';
    if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
    const months = Math.floor(days / 30);
    if (months < 12) return `${months} month${months === 1 ? '' : 's'} ago`;
    const years = Math.floor(months / 12);
    return `${years} year${years === 1 ? '' : 's'} ago`;
  }

  function formatAbsoluteDate(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '—';
    try {
      return new Intl.DateTimeFormat('en-US', {
        month: 'long', day: 'numeric', year: 'numeric',
      }).format(d);
    } catch (_) {
      return '—';
    }
  }

  function roleLabel(role) {
    const lower = String(role || '').toLowerCase();
    switch (lower) {
      case 'admin': return 'Administrator';
      case 'verified': return 'Verified contributor';
      case 'limited': return 'Limited contributor';
      case 'user':
      case 'viewer':
      default: return 'Member';
    }
  }

  function isContributorRole(role) {
    return ['limited', 'verified', 'admin'].includes(String(role || '').toLowerCase());
  }

  function setEmpty(container, message) {
    if (!container) return;
    container.innerHTML = `<p class="profile-card__empty">${escapeHtml(message)}</p>`;
  }

  // Renders a status/error/empty message with an optional Retry button and
  // optional static link markup. All user-visible strings are escaped.
  function renderStatus(container, message, opts = {}) {
    if (!container) return;
    const tag = opts.li ? 'li' : 'p';
    const actions = [];
    if (opts.retryLabel) {
      actions.push(`<button class="btn btn--outline btn--sm" type="button" data-inline-retry="1">${escapeHtml(opts.retryLabel)}</button>`);
    }
    if (opts.linkHtml) actions.push(opts.linkHtml);
    container.innerHTML =
      `<${tag} class="profile-card__empty">${escapeHtml(message)}${actions.length ? ' ' + actions.join(' ') : ''}</${tag}>`;
    if (opts.retryLabel && typeof opts.onRetry === 'function') {
      const btn = container.querySelector('[data-inline-retry]');
      if (btn) btn.addEventListener('click', opts.onRetry);
    }
  }

  function openNote(noteId) {
    if (!noteId) return;
    window.location.href = 'document-viewer.html?id=' + encodeURIComponent(noteId);
  }

  // ---------- State ----------

  let currentProfile = null;
  let currentStats = null;
  let currentTargetId = null;
  let currentUserId = null;
  let schoolsLoaded = false;
  let schoolsList = [];
  let settingsLoaded = false;
  let settingsLoading = false;
  let userSettings = null;
  let settingsOriginal = null;
  let profileRequestSeq = 0;
  let profileLoaded = false;
  const loadedTabs = new Set();

  // Notes tab state.
  const NOTES_PAGE_LIMIT = 50;
  let allNotes = [];
  let notesTotal = 0;
  let notesLoadingMore = false;

  // Activity tab state.
  let activityQuestions = [];
  let activityAnswers = [];
  let activityQuestionTotal = 0;
  let activityAnswerTotal = 0;
  let activityHiddenByPrivacy = false;
  let activityShowToVisitors = true;

  // Bookmarks tab state.
  let allBookmarks = [];
  let allCollections = [];
  let bookmarkActivity = [];
  let bookmarksExpanded = false;
  let collectionsExpanded = false;
  const SKIM_LIMIT = 6;

  // Collection modal state.
  let activeCollection = null;
  let collectionNotes = [];
  let userNotesForPicker = [];
  let collectionLoadSeq = 0;
  let collectionNotesLoaded = false;
  let pickerLoaded = false;

  // ---------- DOM references ----------

  function $(id) { return document.getElementById(id); }

  const els = {};
  function cacheEls() {
    els.shell = $('profileShell');
    els.empty = $('profileEmpty');
    els.error = $('profileError');
    els.errorText = $('profileErrorText');
    els.retryBtn = $('profileRetryBtn');
    els.private = $('profilePrivate');
    els.privateInitials = $('privateAvatarInitials');
    els.privateImg = $('privateAvatarImg');
    els.privateName = $('privateName');
    els.privateBadge = $('privateBadge');
    els.privateHandle = $('privateHandle');
    els.privateCardText = $('privateCardText');
    els.hero = document.querySelector('.profile-hero');
    els.tabs = document.querySelector('.profile-tabs');
    els.body = document.querySelector('.profile-body');

    els.avatar = $('profileAvatar');
    els.avatarInitials = $('profileAvatarInitials');
    els.avatarImg = $('profileAvatarImg');
    els.avatarEdit = $('profileAvatarEdit');
    els.avatarInput = $('profileAvatarInput');
    els.bannerImg = $('profileBannerImg');
    els.bannerEdit = $('profileBannerEdit');
    els.bannerInput = $('profileBannerInput');
    els.name = $('profileName');
    els.badge = $('profileBadge');
    els.handle = $('profileHandle');
    els.bio = $('profileBio');
    els.city = $('profileCity');
    els.school = $('profileSchool');
    els.grade = $('profileGrade');
    els.statUploads = $('statUploads');
    els.statDownloads = $('statDownloads');
    els.statLikes = $('statLikes');
    els.statBookmarks = $('statBookmarks');

    els.overviewBio = $('overviewBio');
    els.overviewJoined = $('overviewJoined');
    els.overviewEmailRow = $('overviewEmailRow');
    els.overviewEmail = $('overviewEmail');
    els.overviewActivityList = $('overviewActivityList');

    els.notesTabBtn = $('notesTabBtn');
    els.notesList = $('notesList');
    els.notesSidebar = $('notesSidebar');
    els.notesHeading = $('notesHeading');
    els.notesSubheading = $('notesSubheading');
    els.notesSearch = $('notesSearch');
    els.newNoteBtn = $('newNoteBtn');
    els.notesLoadMore = $('notesLoadMore');

    els.bookmarksTabBtn = $('bookmarksTabBtn');
    els.settingsTabBtn = $('settingsTabBtn');

    els.activityList = $('activityList');
    els.activitySidebar = $('activitySidebar');

    els.settingsForm = $('settingsForm');
    els.settingsUsername = $('settingsUsername');
    els.settingsUsernameError = $('settingsUsernameError');
    els.settingsBio = $('settingsBio');
    els.settingsBioCount = $('settingsBioCount');
    els.settingsBioError = $('settingsBioError');
    els.settingsLocation = $('settingsLocation');
    els.settingsStrand = $('settingsStrand');
    els.settingsSchool = $('settingsSchool');
    els.settingsSchoolError = $('settingsSchoolError');
    els.settingsSchoolRetry = $('settingsSchoolRetry');
    els.settingsGrade = $('settingsGrade');
    els.settingsMessage = $('settingsMessage');
    els.privacyMessage = $('privacyMessage');
    els.notificationsMessage = $('notificationsMessage');
    els.securityMessage = $('securityMessage');
    els.privacyLoadError = $('privacyLoadError');
    els.notificationsLoadError = $('notificationsLoadError');
    els.securityForm = $('securityPasswordForm');
    els.securityCurrentPw = $('securityCurrentPw');
    els.securityNewPw = $('securityNewPw');
    els.securityConfirmPw = $('securityConfirmPw');
    els.securityUpdatePwBtn = $('securityUpdatePwBtn');
    els.securitySignOutAllBtn = $('securitySignOutAllBtn');
    els.privacyExportBtn = $('privacyExportBtn');
    els.settingsSaveBtn = $('settingsSaveBtn');
    els.settingsLogoutBtn = $('settingsLogoutBtn');
    els.overviewJoinedSettings = $('overviewJoinedSettings');
    els.overviewRoleSettings = $('overviewRoleSettings');

    els.bookmarksPanelError = $('bookmarksPanelError');
    els.bookmarksPanelErrorText = $('bookmarksPanelErrorText');
    els.bookmarksRetryBtn = $('bookmarksRetryBtn');
    els.bookmarksSearch = $('bookmarksSearch');
    els.bookmarksList = $('bookmarksList');
    els.bookmarksViewAll = $('bookmarksViewAll');
    els.addCollectionBtn = $('addCollectionBtn');
    els.collectionsList = $('collectionsList');
    els.collectionsViewAll = $('collectionsViewAll');
    els.collectionCreateForm = $('collectionCreateForm');
    els.collectionNameInput = $('collectionNameInput');
    els.collectionCreateBtn = $('collectionCreateBtn');
    els.collectionCancelBtn = $('collectionCancelBtn');
    els.collectionCreateError = $('collectionCreateError');
    els.bookmarkActivityList = $('bookmarkActivityList');
    els.catAllBookmarks = $('catAllBookmarks');
    els.catAllCollections = $('catAllCollections');
    els.catSubjects = $('catSubjects');

    els.confirmModal = $('profileConfirmModal');
    els.confirmPanel = $('profileConfirmPanel');
    els.confirmIcon = $('profileConfirmIcon');
    els.confirmCancel = $('profileConfirmCancel');
    els.confirmOk = $('profileConfirmOk');
    els.confirmTitle = $('profileConfirmTitle');
    els.confirmMessage = $('profileConfirmMessage');

    els.collectionModal = $('collectionModal');
    els.collectionPanel = $('collectionModalPanel');
    els.collectionClose = $('collectionClose');
    els.collectionModalTitle = $('collectionModalTitle');
    els.collectionModalSubtitle = $('collectionModalSubtitle');
    els.collectionNotesList = $('collectionNotesList');
    els.collectionNotesError = $('collectionNotesError');
    els.collectionAddNotesBtn = $('collectionAddNotesBtn');
    els.collectionAddPicker = $('collectionAddPicker');
    els.collectionPickerList = $('collectionPickerList');
    els.collectionPickerError = $('collectionPickerError');
    els.collectionPickerStatus = $('collectionPickerStatus');
    els.collectionAddConfirmBtn = $('collectionAddConfirmBtn');
    els.collectionAddCancelBtn = $('collectionAddCancelBtn');
  }

  // ---------- Modal controller (shared, stacked, accessible) ----------

  const MODAL_BG_SELECTOR = '#siteMain, header.navbar, footer.footer, #sideDrawer';
  const modalStack = [];
  let savedBackgroundState = null;
  let savedScrollbarStyle = null;

  const MODAL_ICONS = {
    trash: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="m19 6-1.2 14a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
    warning: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.7 3.86a2 2 0 0 0-3.4 0Z"/></svg>',
    logout: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>',
    info: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg>',
  };

  function topModalEntry() {
    return modalStack.length ? modalStack[modalStack.length - 1] : null;
  }

  function isVisibleElement(el) {
    return Boolean(el && document.contains(el) && !el.disabled && !el.hidden && el.getClientRects().length > 0);
  }

  function focusableIn(panel) {
    if (!panel) return [];
    const selector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(panel.querySelectorAll(selector)).filter(isVisibleElement);
  }

  function pauseBackground() {
    if (!savedBackgroundState) {
      const nodes = Array.from(document.querySelectorAll(MODAL_BG_SELECTOR));
      savedBackgroundState = nodes.map((el) => ({
        el,
        inert: Boolean(el.inert),
        ariaHidden: el.getAttribute('aria-hidden'),
      }));
      nodes.forEach((el) => {
        el.inert = true;
        el.setAttribute('aria-hidden', 'true');
      });
    }
    if (document.body && !document.body.classList.contains('modal-open')) {
      savedScrollbarStyle = {
        hadProperty: document.body.style.getPropertyValue('--modal-scrollbar') !== '',
        value: document.body.style.getPropertyValue('--modal-scrollbar'),
      };
      const gap = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
      document.body.style.setProperty('--modal-scrollbar', gap + 'px');
      document.body.classList.add('modal-open');
    }
  }

  function resumeBackground() {
    if (savedBackgroundState) {
      savedBackgroundState.forEach(({ el, inert, ariaHidden }) => {
        el.inert = inert;
        if (ariaHidden === null) el.removeAttribute('aria-hidden');
        else el.setAttribute('aria-hidden', ariaHidden);
      });
      savedBackgroundState = null;
    }
    if (document.body) {
      document.body.classList.remove('modal-open');
      if (!savedScrollbarStyle || !savedScrollbarStyle.hadProperty) {
        document.body.style.removeProperty('--modal-scrollbar');
      } else {
        document.body.style.setProperty('--modal-scrollbar', savedScrollbarStyle.value);
      }
      savedScrollbarStyle = null;
    }
  }

  function openModal(modalEl, opts = {}) {
    if (!modalEl) return null;
    const existing = modalStack.find((entry) => entry.modalEl === modalEl);
    if (existing) return existing;

    const panel = modalEl.querySelector('[role="dialog"]');
    const entry = {
      modalEl,
      panel,
      opener: opts.opener || document.activeElement,
      fallbackFocus: opts.fallbackFocus || null,
      onClose: opts.onClose || null,
    };

    if (modalStack.length > 0) {
      const prev = topModalEntry();
      if (prev && prev.modalEl) prev.modalEl.inert = true;
    }
    modalStack.push(entry);
    pauseBackground();
    modalEl.hidden = false;

    const backdrop = modalEl.querySelector('.confirm-modal__backdrop, .collection-modal__backdrop');
    if (backdrop) {
      entry.backdropHandler = (e) => {
        if (e.target === backdrop && topModalEntry() === entry) {
          closeModal(entry.modalEl, { fallbackFocus: entry.fallbackFocus });
        }
      };
      backdrop.addEventListener('click', entry.backdropHandler);
    }

    const target = opts.initialFocus || focusableIn(panel)[0] || panel;
    if (target && typeof target.focus === 'function') {
      try { target.focus({ preventScroll: true }); }
      catch (_) { target.focus(); }
    }
    return entry;
  }

  function closeModal(modalEl, opts = {}) {
    const idx = modalStack.map((entry) => entry.modalEl).lastIndexOf(modalEl);
    if (idx === -1) return;
    const entry = modalStack.splice(idx, 1)[0];
    if (entry.backdropHandler) {
      const backdrop = modalEl.querySelector('.confirm-modal__backdrop, .collection-modal__backdrop');
      if (backdrop) backdrop.removeEventListener('click', entry.backdropHandler);
    }
    modalEl.hidden = true;

    if (typeof entry.onClose === 'function') {
      entry.onClose(opts.reason || 'close');
    }

    if (modalStack.length > 0) {
      const top = topModalEntry();
      if (top && top.modalEl) top.modalEl.inert = false;
    } else {
      resumeBackground();
    }

    if (opts.restoreFocus !== false) {
      const top = topModalEntry();
      let target = entry.opener;
      if (!isVisibleElement(target)) target = entry.fallbackFocus || (opts.fallbackFocus || null);
      if (!isVisibleElement(target) && top) {
        target = focusableIn(top.panel)[0] || top.panel;
      }
      if (target && typeof target.focus === 'function') {
        try { target.focus({ preventScroll: true }); }
        catch (_) { target.focus(); }
      }
    }
  }

  function bindModalKeyboard() {
    document.addEventListener('keydown', (e) => {
      const top = topModalEntry();
      if (!top) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal(top.modalEl);
        return;
      }
      if (e.key !== 'Tab') return;
      const panel = top.panel;
      if (!panel) return;
      const list = focusableIn(panel);
      if (list.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !panel.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !panel.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    });
  }

  // Generic confirmation/message dialog. Returns true on confirm, false on
  // cancel/Escape/backdrop. The message variant hides Cancel and uses a
  // single primary button.
  function confirmDialog(opts = {}) {
    return new Promise((resolve) => {
      if (!els.confirmModal) return resolve(false);
      const variant = opts.variant === 'message' ? 'message' : 'confirm';
      const iconKey = MODAL_ICONS[opts.icon] ? opts.icon : (variant === 'message' ? 'info' : 'warning');
      els.confirmTitle.textContent = opts.title || (variant === 'message' ? 'Notice' : 'Are you sure?');
      els.confirmMessage.textContent = opts.message || '';
      els.confirmOk.textContent = opts.okText || (variant === 'message' ? 'OK' : 'Confirm');
      els.confirmCancel.textContent = opts.cancelText || 'Cancel';
      els.confirmCancel.hidden = variant === 'message';
      els.confirmOk.className = variant === 'message' ? 'btn btn--primary btn--sm' : 'btn btn--danger btn--sm';
      els.confirmIcon.innerHTML = MODAL_ICONS[iconKey];
      const iconTone = iconKey === 'trash' || iconKey === 'logout' ? 'danger' : iconKey;
      els.confirmIcon.className = 'confirm-modal__icon confirm-modal__icon--' + iconTone;

      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        els.confirmOk.onclick = null;
        els.confirmCancel.onclick = null;
        closeModal(els.confirmModal);
        resolve(value);
      };
      els.confirmOk.onclick = () => finish(true);
      els.confirmCancel.onclick = () => finish(false);
      openModal(els.confirmModal, {
        initialFocus: els.confirmOk,
        onClose: () => {
          if (!settled) {
            settled = true;
            els.confirmOk.onclick = null;
            els.confirmCancel.onclick = null;
            resolve(false);
          }
        },
      });
    });
  }

  function messageDialog(opts = {}) {
    return confirmDialog({
      variant: 'message',
      icon: opts.icon || 'info',
      title: opts.title || 'Notice',
      message: opts.message || '',
      okText: opts.okText || 'OK',
    });
  }

  // ---------- Ownership helpers ----------

  function isOwner() {
    return currentUserId != null && currentTargetId != null && currentTargetId === currentUserId;
  }

  function isOwnSettings() {
    return isOwner();
  }

  function isBookmarksOwner() {
    return isOwner();
  }

  // ---------- Resolve target user ----------

  function resolveTargetId() {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get('user');
    if (fromUrl) {
      const id = parseInt(fromUrl);
      if (!Number.isNaN(id) && id > 0) return id;
    }
    const cached = readJSON('olongnotes_user');
    const cachedId = cached && (cached.id || cached.user_id);
    if (cachedId) {
      const id = parseInt(cachedId);
      if (!Number.isNaN(id) && id > 0) return id;
    }
    return null;
  }

  function resetProfileState() {
    profileLoaded = false;
    loadedTabs.clear();
    allNotes = [];
    notesTotal = 0;
    notesLoadingMore = false;
    activityQuestions = [];
    activityAnswers = [];
    activityQuestionTotal = 0;
    activityAnswerTotal = 0;
    activityHiddenByPrivacy = false;
    activityShowToVisitors = true;
    allBookmarks = [];
    allCollections = [];
    bookmarkActivity = [];
    bookmarksExpanded = false;
    collectionsExpanded = false;
    schoolsLoaded = false;
    schoolsList = [];
    settingsLoaded = false;
    userSettings = null;
    settingsOriginal = null;
    if (els.notesSearch) els.notesSearch.value = '';
    if (els.bookmarksSearch) els.bookmarksSearch.value = '';
  }

  // ---------- Tab activation ----------

  function scrollActiveTabIntoView(behavior) {
    if (!els.tabs) return;
    const activeTab = document.querySelector('.profile-tab.is-active');
    if (!activeTab) return;
    if (els.tabs.scrollWidth <= els.tabs.clientWidth + 1) return;
    const box = els.tabs.getBoundingClientRect();
    const rect = activeTab.getBoundingClientRect();
    const margin = 12;
    if (rect.left < box.left + margin || rect.right > box.right - margin) {
      const delta = (rect.left + rect.width / 2) - (box.left + box.width / 2);
      els.tabs.scrollTo({ left: els.tabs.scrollLeft + delta, behavior: behavior || 'smooth' });
    }
  }

  function activate(tabName) {
    if (tabName === 'settings' || tabName === 'bookmarks') {
      if (!isOwner()) tabName = 'overview';
    }
    if (currentProfile && currentProfile.is_private === true && !isOwner() && tabName !== 'overview') {
      tabName = 'overview';
    }

    const tabs = document.querySelectorAll('.profile-tab');
    const panels = document.querySelectorAll('.profile-panel');
    tabs.forEach((t) => t.classList.toggle('is-active', t.dataset.tab === tabName));
    panels.forEach((p) => { p.hidden = p.dataset.panel !== tabName; });

    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('tab') !== tabName) {
        url.searchParams.set('tab', tabName);
        window.history.replaceState({}, '', url.toString());
      }
    } catch (_) { /* best-effort */ }

    scrollActiveTabIntoView('smooth');

    if (tabName === 'notes' && !loadedTabs.has('notes')) {
      loadedTabs.add('notes');
      loadMyNotes();
    } else if (tabName === 'activity' && !loadedTabs.has('activity')) {
      loadedTabs.add('activity');
      loadActivity();
    } else if (tabName === 'settings' && !loadedTabs.has('settings')) {
      loadedTabs.add('settings');
      loadSettingsForm();
    } else if (tabName === 'bookmarks' && !loadedTabs.has('bookmarks')) {
      loadedTabs.add('bookmarks');
      loadBookmarks();
    }
  }

  function updateOwnerControls() {
    const owner = isOwner();
    if (els.notesTabBtn) els.notesTabBtn.textContent = owner ? 'My Notes' : 'Notes';
    if (els.newNoteBtn) els.newNoteBtn.hidden = !(owner && currentProfile && isContributorRole(currentProfile.role));
    if (els.settingsLogoutBtn) els.settingsLogoutBtn.hidden = !owner;
    if (els.bookmarksTabBtn) els.bookmarksTabBtn.hidden = !owner;
    if (els.settingsTabBtn) els.settingsTabBtn.hidden = !owner;

    if (!owner) {
      document.querySelectorAll('.profile-panel[data-panel="bookmarks"], .profile-panel[data-panel="settings"]').forEach((p) => {
        p.hidden = true;
      });
      const activeTab = document.querySelector('.profile-tab.is-active');
      if (activeTab && (activeTab.dataset.tab === 'bookmarks' || activeTab.dataset.tab === 'settings')) {
        activate('overview');
      }
    }
  }

  // ---------- Profile loader ----------

  function showEmpty() {
    if (els.shell) els.shell.hidden = true;
    if (els.error) els.error.hidden = true;
    if (els.empty) els.empty.hidden = false;
  }

  function showProfileError(message) {
    if (els.shell) els.shell.hidden = true;
    if (els.empty) els.empty.hidden = true;
    if (els.errorText) els.errorText.textContent = message || 'Please check your connection and try again.';
    if (els.error) els.error.hidden = false;
  }

  function showPrivateState(user) {
    const name = (user && user.username) || 'Member';
    if (els.hero) els.hero.hidden = true;
    if (els.tabs) els.tabs.hidden = true;
    if (els.body) els.body.hidden = true;
    if (els.private) els.private.hidden = false;

    if (els.privateInitials) els.privateInitials.textContent = initialsOf(name);
    if (els.privateImg) {
      const hasAvatar = Boolean(user && user.avatar_url && String(user.avatar_url).trim());
      els.privateImg.hidden = !hasAvatar;
      if (hasAvatar) els.privateImg.src = user.avatar_url;
      else els.privateImg.removeAttribute('src');
    }
    if (els.privateName) els.privateName.textContent = name;
    if (els.privateBadge) els.privateBadge.textContent = roleLabel(user && user.role);
    if (els.privateHandle) {
      const joined = (user && (user.joined_label || joinedLabel(user.created_at))) || '—';
      els.privateHandle.textContent = `@${name} · Joined ${joined}`;
    }
    if (els.privateCardText) {
      const subject = (user && user.username) ? user.username : 'this user';
      els.privateCardText.textContent = `Only ${subject} can see their bio, notes, stats, and activity.`;
    }
  }

  function showNormalState() {
    if (els.private) els.private.hidden = true;
    if (els.hero) els.hero.hidden = false;
    if (els.tabs) els.tabs.hidden = false;
    if (els.body) els.body.hidden = false;
  }

  async function loadProfile(userId) {
    if (!api) {
      console.error('[profile] OlongNotes.api is not loaded.');
      showProfileError('The profile service is not available right now.');
      return false;
    }

    const seq = ++profileRequestSeq;
    if (els.error) els.error.hidden = true;

    try {
      const [profileRes, statsRes] = await Promise.all([
        api.get(`/users/${encodeURIComponent(userId)}`, { auth: true }),
        api.get(`/users/${encodeURIComponent(userId)}/stats`, { auth: true }),
      ]);
      if (seq !== profileRequestSeq) return false;

      currentProfile = (profileRes && profileRes.user) || null;
      currentStats = (statsRes && statsRes.stats) || {};
      currentTargetId = userId;
      if (!currentProfile) {
        showEmpty();
        return false;
      }
      profileLoaded = true;

      const owner = isOwner();
      const isPrivateVisitor = currentProfile.is_private === true && !owner;

      updateOwnerControls();

      if (isPrivateVisitor) {
        showPrivateState(currentProfile);
      } else {
        showNormalState();
        renderHero(currentProfile, currentStats);
        renderOverview(currentProfile);
        loadOverviewActivity();
      }

      if (els.shell) els.shell.hidden = false;
      if (els.empty) els.empty.hidden = true;
      if (els.error) els.error.hidden = true;
      return true;
    } catch (err) {
      if (seq !== profileRequestSeq) return false;
      console.error('[profile] loadProfile failed:', err);
      const status = err && err.status;
      if (status === 404 || status === 400) {
        showEmpty();
      } else {
        showProfileError((err && err.message) || 'Could not load this profile. Please try again.');
      }
      return false;
    }
  }

  function renderHero(user, stats) {
    if (!els.avatar || !user) return;
    const displayName = user.username || 'Member';
    const hasAvatar = user.avatar_url && String(user.avatar_url).trim();
    if (els.avatarInitials) els.avatarInitials.textContent = initialsOf(displayName);
    if (els.avatarImg) {
      els.avatarImg.hidden = !hasAvatar;
      if (hasAvatar) els.avatarImg.src = user.avatar_url;
      else els.avatarImg.removeAttribute('src');
    }
    const hasBanner = user.banner_url && String(user.banner_url).trim();
    if (els.bannerImg) {
      els.bannerImg.hidden = !hasBanner;
      if (hasBanner) els.bannerImg.src = user.banner_url;
      else els.bannerImg.removeAttribute('src');
    }
    if (els.name) els.name.textContent = displayName;
    if (els.badge) els.badge.textContent = roleLabel(user.role);
    if (els.handle) els.handle.textContent = `@${displayName} · Joined ${user.joined_label || joinedLabel(user.created_at)}`;
    if (els.bio) {
      els.bio.textContent = user.bio && String(user.bio).trim()
        ? user.bio
        : "This user hasn't added a bio yet.";
    }

    const canSeeSchool = isOwner() || !user.settings || user.settings.show_school_grade !== false;
    setMeta(els.city, [SVG_PIN, user.location && String(user.location).trim() ? user.location : '—']);
    setMeta(els.school, [SVG_SCHOOL, canSeeSchool ? (user.school_name && String(user.school_name).trim() ? user.school_name : '—') : '—']);
    const gradeStrand = canSeeSchool
      ? ([user.grade_level, user.strand].filter(Boolean).join(' · ') || '—')
      : '—';
    setMeta(els.grade, [SVG_BOOK, gradeStrand]);

    if (els.statUploads) els.statUploads.textContent = formatCount((stats && stats.uploads) || 0);
    if (els.statDownloads) els.statDownloads.textContent = formatCount((stats && stats.downloads) || 0);
    if (els.statLikes) els.statLikes.textContent = formatCount((stats && stats.likes_received) || 0);
    if (els.statBookmarks) els.statBookmarks.textContent = formatCount((stats && stats.bookmarks) || 0);
  }

  function setMeta(host, [iconSvg, text]) {
    if (!host) return;
    host.innerHTML = '';
    if (iconSvg) host.insertAdjacentHTML('afterbegin', iconSvg);
    const span = document.createElement('span');
    span.textContent = text;
    host.appendChild(span);
  }

  const SVG_PIN = '<svg class="profile-meta-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-4.35-7-10a7 7 0 0 1 14 0c0 5.65-7 10-7 10Z"/><circle cx="12" cy="11" r="2.5"/></svg>';
  const SVG_SCHOOL = '<svg class="profile-meta-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10 12 5 2 10l10 5 10-5Z"/><path d="M6 12.5V17c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.5"/></svg>';
  const SVG_BOOK = '<svg class="profile-meta-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/></svg>';

  function renderOverview(user) {
    if (!user) return;
    if (els.overviewBio) {
      els.overviewBio.textContent = user.bio && String(user.bio).trim()
        ? user.bio
        : "This user hasn't added a bio yet.";
    }
    const joined = formatAbsoluteDate(user.created_at);
    if (els.overviewJoined) els.overviewJoined.textContent = joined;
    if (els.overviewJoinedSettings) els.overviewJoinedSettings.textContent = joined;
    if (els.overviewRoleSettings) els.overviewRoleSettings.textContent = roleLabel(user.role);

    if (els.overviewEmailRow && els.overviewEmail) {
      const email = user.email && String(user.email).trim();
      if (email) {
        const hiddenFromVisitors = isOwner() && user.settings && user.settings.show_email === false;
        els.overviewEmail.textContent = hiddenFromVisitors ? email + ' (hidden from visitors)' : email;
        els.overviewEmailRow.hidden = false;
      } else if (isOwner()) {
        els.overviewEmail.textContent = 'Hidden from visitors';
        els.overviewEmailRow.hidden = false;
      } else {
        els.overviewEmail.textContent = '';
        els.overviewEmailRow.hidden = true;
      }
    }
  }

  // ---------- Overview recent note activity ----------

  async function loadOverviewActivity() {
    if (!currentTargetId || !api || !els.overviewActivityList) return;
    els.overviewActivityList.innerHTML = '<p class="profile-card__empty">Loading activity…</p>';
    try {
      const data = await api.get(`/users/${encodeURIComponent(currentTargetId)}/activities?limit=8`, { auth: true });
      if (data && data.hidden_by_privacy) {
        els.overviewActivityList.innerHTML = '<p class="profile-card__empty">This user hides their activity.</p>';
        return;
      }
      const activities = (data && data.activities) || [];
      const ownerHidden = isOwner() && (
        data && data.show_activity === false ||
        (currentProfile && currentProfile.settings && currentProfile.settings.show_activity === false)
      );
      if (activities.length === 0) {
        els.overviewActivityList.innerHTML =
          `<p class="profile-card__empty">No recent activity yet.</p>` +
          (ownerHidden ? '<p class="profile-activity-note">Hidden from visitors.</p>' : '');
        return;
      }
      els.overviewActivityList.innerHTML =
        (ownerHidden ? '<p class="profile-activity-note">Hidden from visitors.</p>' : '') +
        activities.map(renderOverviewActivityItem).join('');
    } catch (err) {
      console.error('[profile] loadOverviewActivity failed:', err);
      renderStatus(els.overviewActivityList, 'Could not load recent activity.', {
        retryLabel: 'Retry',
        onRetry: loadOverviewActivity,
      });
    }
  }

  function renderOverviewActivityItem(a) {
    const desc = formatActivityDescription(a);
    const meta = activityIconMeta(a.type);
    const date = joinedLabel(a.created_at);
    return (
      '<div class="activity-item">' +
        '<span class="activity-item__icon activity-item__icon--' + meta.key + '" aria-hidden="true">' + meta.svg + '</span>' +
        '<div class="activity-item__main">' +
          '<div class="activity-item__top">' +
            '<h4>' + desc + '</h4>' +
            '<span class="activity-item__date">' + escapeHtml(date) + '</span>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function formatActivityDescription(a) {
    const title = (a && a.title) || 'Untitled note';
    return escapeHtml(activityVerb(a.type)) + ': ' + escapeHtml(title);
  }

  function activityVerb(type) {
    switch (type) {
      case 'note_uploaded': return 'Uploaded a new note';
      case 'note_viewed': return 'Viewed note';
      case 'note_liked': return 'Liked note';
      case 'note_bookmarked': return 'Bookmarked note';
      case 'note_reported': return 'Reported note';
      case 'note_deleted': return 'Deleted note';
      default: return type || 'Activity on note';
    }
  }

  function activityIconMeta(type) {
    switch (type) {
      case 'note_uploaded': return { key: 'uploaded', svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12"/><path d="m6 10 6 6 6-6"/><path d="M4 20h16"/></svg>' };
      case 'note_liked': return { key: 'liked', svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78L12 21l8.84-8.61a5.5 5.5 0 0 0 0-7.78Z"/></svg>' };
      case 'note_bookmarked': return { key: 'bookmarked', svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21 12 16l-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16Z"/></svg>' };
      case 'note_viewed': return { key: 'viewed', svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>' };
      case 'note_reported': return { key: 'reported', svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.7 3.86a2 2 0 0 0-3.4 0Z"/></svg>' };
      case 'note_deleted': return { key: 'deleted', svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="m19 6-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>' };
      default: return { key: 'default', svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/></svg>' };
    }
  }

  // ---------- Custom avatar / banner upload (owner only) ----------

  const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
  const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];

  function validateImageFile(file) {
    if (!file) return 'No file selected.';
    if (!ALLOWED_IMAGE_MIMES.includes(file.type)) {
      return 'Please choose an image file (JPG, PNG, or WebP).';
    }
    if (file.size > IMAGE_MAX_BYTES) {
      return 'Image is too large. Maximum size is 5MB.';
    }
    return null;
  }

  function showHeroNotice(text, kind) {
    let notice = document.getElementById('profileHeroNotice');
    if (!notice) {
      notice = document.createElement('div');
      notice.id = 'profileHeroNotice';
      notice.className = 'settings-message';
      notice.setAttribute('role', 'status');
      const hero = document.querySelector('.profile-hero');
      if (hero && hero.parentNode) hero.parentNode.insertBefore(notice, hero);
      else if (els.shell) els.shell.insertBefore(notice, els.shell.firstChild);
    }
    notice.className = 'settings-message settings-message--' + (kind || 'success');
    notice.textContent = text;
    notice.hidden = false;
    clearTimeout(notice._timer);
    notice._timer = setTimeout(() => { notice.hidden = true; }, 5000);
  }

  function fileToDataUrl(file) {
    return new Promise((resolve) => {
      try {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function handleImageUpload({ kind, file, previewEl, imgEl, urlField }) {
    const err = validateImageFile(file);
    if (err) {
      showHeroNotice(err, 'error');
      return;
    }
    const previousUrl = (currentProfile && currentProfile[urlField]) || null;
    // Use a data URL for the preview because the page CSP allows data: images
    // but blocks blob: images.
    const previewUrl = await fileToDataUrl(file);
    if (previewEl && previewUrl) {
      previewEl.hidden = false;
      previewEl.src = previewUrl;
    }

    if (els.avatarEdit) els.avatarEdit.disabled = true;
    if (els.bannerEdit) els.bannerEdit.disabled = true;

    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await api.patch(`/users/me/${kind}`, formData, { auth: true, isForm: true });
      const updatedUser = (res && res.user) || {};
      const newUrl = updatedUser[urlField];
      if (!newUrl) throw new Error('Upload succeeded but no URL was returned.');
      currentProfile = { ...currentProfile, ...updatedUser, [urlField]: newUrl };
      renderHero(currentProfile, currentStats || {});
      showHeroNotice(kind === 'avatar' ? 'Profile photo updated.' : 'Cover photo updated.', 'success');
    } catch (e) {
      console.error(`[profile] ${kind} upload failed:`, e);
      if (imgEl) {
        if (previousUrl) { imgEl.src = previousUrl; imgEl.hidden = false; }
        else { imgEl.hidden = true; imgEl.removeAttribute('src'); }
      }
      if (e && e.status === 401) {
        if (ON.clearToken) ON.clearToken();
        showHeroNotice('Your session expired. Please log in again.', 'error');
      } else {
        showHeroNotice((e && e.message) || 'Upload failed. Please try again.', 'error');
      }
    } finally {
      if (els.avatarEdit) els.avatarEdit.disabled = false;
      if (els.bannerEdit) els.bannerEdit.disabled = false;
    }
  }

  function bindImageUploads() {
    if (!isOwner()) {
      [els.avatarEdit, els.avatarInput, els.bannerEdit, els.bannerInput].forEach((el) => {
        if (el && el.parentNode) el.parentNode.removeChild(el);
      });
      return;
    }
    if (els.avatarEdit && els.avatarInput && !els.avatarEdit.dataset.bound) {
      els.avatarEdit.dataset.bound = '1';
      if (!currentProfile || currentProfile.is_private !== true || isOwner()) els.avatarEdit.hidden = false;
      els.avatarEdit.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        els.avatarInput.click();
      });
      els.avatarInput.addEventListener('change', () => {
        const file = els.avatarInput.files && els.avatarInput.files[0];
        els.avatarInput.value = '';
        if (file) {
          handleImageUpload({
            kind: 'avatar', file,
            previewEl: els.avatarImg, imgEl: els.avatarImg, urlField: 'avatar_url',
          });
        }
      });
    }
    if (els.bannerEdit && els.bannerInput && !els.bannerEdit.dataset.bound) {
      els.bannerEdit.dataset.bound = '1';
      els.bannerEdit.hidden = false;
      els.bannerEdit.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        els.bannerInput.click();
      });
      els.bannerInput.addEventListener('change', () => {
        const file = els.bannerInput.files && els.bannerInput.files[0];
        els.bannerInput.value = '';
        if (file) {
          handleImageUpload({
            kind: 'banner', file,
            previewEl: els.bannerImg, imgEl: els.bannerImg, urlField: 'banner_url',
          });
        }
      });
    }
  }

  // ---------- My Notes ----------

  function notesDisplayName() {
    return (currentProfile && currentProfile.username) || 'This user';
  }

  function setNotesSubheadingFromState() {
    if (!els.notesSubheading) return;
    if (notesTotal === 0) {
      els.notesSubheading.textContent = '';
      return;
    }
    if (allNotes.length < notesTotal) {
      els.notesSubheading.textContent =
        `Showing ${allNotes.length} of ${notesTotal} published note${notesTotal === 1 ? '' : 's'}.`;
    } else {
      els.notesSubheading.textContent =
        `Showing ${allNotes.length} published note${allNotes.length === 1 ? '' : 's'}.`;
    }
  }

  function setNotesHeadingAndEmpty() {
    const owner = isOwner();
    const name = notesDisplayName();
    if (els.notesHeading) els.notesHeading.textContent = owner ? 'My Notes' : (name + "'s Notes");
    if (notesTotal === 0) {
      setEmpty(els.notesList, owner
        ? "You haven't published any notes yet — uploads will appear here once published."
        : `${name} hasn't published any notes yet.`);
    }
  }

  async function loadMyNotes(append = false) {
    if (!currentTargetId || !api) return;
    if (append && notesLoadingMore) return;

    const offset = append ? allNotes.length : 0;
    if (append) {
      notesLoadingMore = true;
      if (els.notesLoadMore) {
        els.notesLoadMore.disabled = true;
        els.notesLoadMore.textContent = 'Loading…';
      }
    } else {
      setEmpty(els.notesList, 'Loading notes…');
      if (els.notesLoadMore) els.notesLoadMore.hidden = true;
      if (els.notesSearch) els.notesSearch.value = '';
    }

    try {
      const data = await api.get(
        `/users/${encodeURIComponent(currentTargetId)}/notes?limit=${NOTES_PAGE_LIMIT}&offset=${offset}`,
        { auth: true }
      );
      if (data && data.hidden_by_privacy) {
        allNotes = [];
        notesTotal = 0;
        if (els.notesList) els.notesList.innerHTML = '';
        renderNotesSidebar([]);
        if (els.notesLoadMore) els.notesLoadMore.hidden = true;
        return;
      }
      const page = (data && data.notes) || [];
      const pagination = (data && data.pagination) || {};
      allNotes = append ? allNotes.concat(page) : page;
      notesTotal = typeof pagination.total === 'number'
        ? pagination.total
        : (append ? allNotes.length : page.length);

      if (els.notesHeading) {
        els.notesHeading.textContent = isOwner() ? 'My Notes' : `${notesDisplayName()}'s Notes`;
      }

      if (allNotes.length === 0) {
        setNotesHeadingAndEmpty();
        setNotesSubheadingFromState();
        renderNotesSidebar([]);
        if (els.notesLoadMore) els.notesLoadMore.hidden = true;
        return;
      }

      renderNotes(allNotes);
      setNotesSubheadingFromState();
      renderNotesSidebar(allNotes);
      applyNotesFilter();

      const hasMore = Boolean(pagination.has_more) || allNotes.length < notesTotal;
      if (els.notesLoadMore) {
        els.notesLoadMore.hidden = !hasMore;
        els.notesLoadMore.disabled = false;
        els.notesLoadMore.textContent = 'Load more notes';
      }
    } catch (err) {
      console.error('[profile] loadMyNotes failed:', err);
      if (append) {
        showHeroNotice((err && err.message) || 'Could not load more notes.', 'error');
      } else {
        renderStatus(els.notesList, 'Could not load notes. Please try again.', {
          retryLabel: 'Retry',
          onRetry: () => loadMyNotes(false),
        });
        renderNotesSidebar([]);
      }
      if (els.notesLoadMore) {
        els.notesLoadMore.hidden = false;
        els.notesLoadMore.disabled = false;
        els.notesLoadMore.textContent = 'Load more notes';
      }
    } finally {
      notesLoadingMore = false;
    }
  }

  function renderNotes(notes) {
    if (!els.notesList) return;
    const fileIconHtml = (window.OlongNotes && window.OlongNotes.fileIconMarkup)
      || (() => '<span class="doc-card__file-icon" aria-hidden="true">' + DOC_ICON_SVG + '</span>');
    const badgeText = (window.OlongNotes && window.OlongNotes.fileTypeBadge)
      || ((ft) => (ft && ft.includes('pdf')) ? 'PDF' : (ft && ft.includes('image/')) ? 'IMG' : 'FILE');

    const heartIcon = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M12 21s-7-4.5-9.5-9.2C.6 7.8 2.7 4 6.3 4c2 0 3.5 1 4.7 2.6C12.2 5 13.7 4 15.7 4c3.6 0 5.7 3.8 3.8 7.8C19 16.5 12 21 12 21z"/></svg>';
    const downloadIcon = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 19h16"/></svg>';

    const canSeeSchool = isOwner() || !currentProfile || !currentProfile.settings || currentProfile.settings.show_school_grade !== false;

    const cards = notes.map((n) => {
      const subject = (n.subjects && n.subjects.subject_name) || 'General';
      const fileType = n.file_type || '';
      const badge = badgeText(fileType);
      const fallbackDescription = !fileType
        ? 'Uploaded note.'
        : ({
            PDF: 'Uploaded PDF document.',
            DOCX: 'Uploaded Word document.',
            XLSX: 'Uploaded Excel spreadsheet.',
            PPTX: 'Uploaded PowerPoint presentation.',
            IMG: 'Uploaded image.',
          }[badge] || 'Uploaded note.');
      const description = (n.annotation && String(n.annotation).trim()) || fallbackDescription;
      const likes = typeof n.likes_count === 'number' ? n.likes_count : 0;
      const downloads = typeof n.download_count === 'number' ? n.download_count : 0;
      const grade = canSeeSchool ? (n.grade_level || '') : '';

      return (
        '<article class="doc-card" data-note-id="' + escapeHtml(String(n.id)) + '">' +
          '<div class="doc-card__top">' +
            fileIconHtml(fileType, 'doc-card__file-icon') +
            '<span class="doc-card__badge">' + escapeHtml(badge) + '</span>' +
          '</div>' +
          '<p class="doc-card__title">' + escapeHtml(n.title || 'Untitled') + '</p>' +
          '<p class="doc-card__caption">' + escapeHtml(description) + '</p>' +
          '<div class="doc-card__tags">' +
            (subject ? '<span class="doc-card__tag">' + escapeHtml(subject) + '</span>' : '') +
            (grade ? '<span class="doc-card__tag">' + escapeHtml(grade) + '</span>' : '') +
          '</div>' +
          '<div class="doc-card__stats">' +
            '<span class="doc-card__stat doc-card__stat--likes">' + heartIcon + ' ' + escapeHtml(String(likes)) + '</span>' +
            '<span class="doc-card__stat doc-card__stat--downloads">' + downloadIcon + ' ' + escapeHtml(String(downloads)) + ' downloads</span>' +
          '</div>' +
          '<button class="btn btn--outline btn--sm doc-card__open" type="button" data-open-note="' + escapeHtml(String(n.id)) + '">Open File</button>' +
        '</article>'
      );
    }).join('');

    els.notesList.innerHTML = cards + '<p class="profile-card__empty" id="notesSearchEmpty" hidden>No notes match your search.</p>';
  }

  function applyNotesFilter() {
    if (!els.notesList) return;
    const rawQuery = els.notesSearch ? (els.notesSearch.value || '').trim() : '';
    const q = rawQuery.toLowerCase();
    const cards = Array.from(els.notesList.querySelectorAll('.doc-card'));
    let visible = 0;
    cards.forEach((card) => {
      const match = !q || card.textContent.toLowerCase().includes(q);
      card.classList.toggle('is-hidden', !match);
      card.hidden = !match;
      if (match) visible++;
    });
    const empty = document.getElementById('notesSearchEmpty');
    if (empty) empty.hidden = !(q && cards.length > 0 && visible === 0);

    if (els.notesSubheading) {
      if (q) {
        els.notesSubheading.textContent = `${visible} match${visible === 1 ? '' : 'es'} for "${rawQuery}".`;
      } else {
        setNotesSubheadingFromState();
      }
    }
  }

  function renderNotesSidebar(notes) {
    if (!els.notesSidebar) return;
    const counts = new Map();
    for (const n of notes) {
      const subj = (n.subjects && n.subjects.subject_name) || 'General';
      counts.set(subj, (counts.get(subj) || 0) + 1);
    }
    const ranked = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const rows = [
      '<li><span>All Notes</span><span>' + notes.length + '</span></li>',
      ...ranked.map(([name, count]) => '<li><span>' + escapeHtml(name) + '</span><span>' + count + '</span></li>'),
    ].join('');
    els.notesSidebar.innerHTML =
      '<div class="profile-card">' +
        '<h2 class="profile-card__title">Categories</h2>' +
        '<ul class="category-list category-list--static">' + rows + '</ul>' +
      '</div>';
  }

  const DOC_ICON_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 2H16l4 4v16H6.5A1.5 1.5 0 0 1 5 20.5v-17A1.5 1.5 0 0 1 6.5 2Z"/><path d="M16 2v4h4M8.5 12h7M8.5 15.5h7M8.5 8.5h3"/></svg>';

  function bindNewNoteButton() {
    if (!els.newNoteBtn) return;
    els.newNoteBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      if (!isOwner()) return;
      if (!currentProfile || !isContributorRole(currentProfile.role)) {
        await messageDialog({
          title: 'Contributor access needed',
          message: 'You need to be a contributor (limited, verified, or admin) to upload. Contact an admin to upgrade your account.',
          icon: 'info',
        });
        return;
      }
      const openUpload = (window.OlongNotes && window.OlongNotes.openUploadModal);
      if (typeof openUpload === 'function') {
        openUpload();
        return;
      }
      window.location.href = els.newNoteBtn.getAttribute('href') || 'index.html#upload';
    });
  }

  function bindNotesSearch() {
    if (!els.notesSearch) return;
    els.notesSearch.addEventListener('input', applyNotesFilter);
  }

  function bindNotesCardClick() {
    if (!els.notesList) return;
    els.notesList.addEventListener('click', (e) => {
      const openBtn = e.target.closest('[data-open-note]');
      if (openBtn) {
        e.stopPropagation();
        openNote(openBtn.getAttribute('data-open-note'));
        return;
      }
      const target = e.target;
      if (target.closest('button, a, input, select, textarea, [data-no-navigate], .actions, .doc-card__actions, .doc-card__menu')) {
        return;
      }
      const card = target.closest('.doc-card');
      if (!card) return;
      openNote(card.dataset.noteId);
    });
  }

  // ---------- Activity tab ----------

  function activityAnswerItem(a) {
    const q = (a && a.questions) || {};
    const subj = (q.subjects && q.subjects.subject_name) || 'General';
    const qTitle = q.title || 'Question';
    const qId = q.id || '';
    const accepted = a.is_accepted
      ? '<span class="activity-item__tag activity-item__tag--accepted">Accepted</span>'
      : '';
    const date = joinedLabel(a.created_at);
    return (
      '<div class="activity-item">' +
        '<span class="activity-item__icon activity-item__icon--answer" aria-hidden="true">' +
          '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.5 2.3 2.3L16 10"/></svg>' +
        '</span>' +
        '<div class="activity-item__main">' +
          '<div class="activity-item__top">' +
            '<h4><a class="activity-item__link" href="question.html?id=' + encodeURIComponent(qId) + '">' + escapeHtml(qTitle) + '</a></h4>' +
            '<span class="activity-item__date">' + escapeHtml(date) + '</span>' +
          '</div>' +
          '<p class="activity-item__desc">' + escapeHtml(a.content_preview || a.content || '') + '</p>' +
          '<div class="activity-item__meta">' +
            '<span class="activity-item__tag">' + escapeHtml(subj) + '</span>' +
            accepted +
            '<span class="activity-item__upvotes">' +
              '<span>Upvotes</span>' +
              '<strong>' +
                '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M2 21h3V10H2v11Zm19-10a2 2 0 0 0-2-2h-6.3l.9-4.4.03-.3a1.5 1.5 0 0 0-.44-1.06L12.17 2 6.59 7.59A2 2 0 0 0 6 9v10a2 2 0 0 0 2 2h9a2 2 0 0 0 1.84-1.21l3-7A2 2 0 0 0 22 12v-1.03L21 11Z"/></svg>' +
                formatCount(a.likes_count || 0) +
              '</strong>' +
            '</span>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function activityQuestionItem(q) {
    const subj = (q.subjects && q.subjects.subject_name) || 'General';
    const date = joinedLabel(q.created_at);
    const answerCount = Number(q.answers_count) || 0;
    const likeCount = Number(q.likes_count) || 0;
    return (
      '<div class="activity-item">' +
        '<span class="activity-item__icon activity-item__icon--question" aria-hidden="true">' +
          '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.7 9.7a2.3 2.3 0 1 1 3.2 2.1c-.8.4-1.4.9-1.4 2"/><path d="M12 16.2h.01"/></svg>' +
        '</span>' +
        '<div class="activity-item__main">' +
          '<div class="activity-item__top">' +
            '<h4><a class="activity-item__link" href="question.html?id=' + encodeURIComponent(q.id) + '">' + escapeHtml(q.title || 'Untitled') + '</a></h4>' +
            '<span class="activity-item__date">' + escapeHtml(date) + '</span>' +
          '</div>' +
          '<div class="activity-item__meta">' +
            '<span class="activity-item__tag">' + escapeHtml(subj) + '</span>' +
            '<span class="activity-item__stats">' +
              '<span class="activity-item__stat">' +
                '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10Z"/></svg>' +
                answerCount + ' Answer' + (answerCount === 1 ? '' : 's') +
              '</span>' +
              '<span class="activity-item__stat">' +
                '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>' +
                likeCount + ' Like' + (likeCount === 1 ? '' : 's') +
              '</span>' +
            '</span>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  async function loadActivity() {
    if (!currentTargetId || !api) return;
    setEmpty(els.activityList, 'Loading activity…');
    setEmpty(els.activitySidebar, 'Loading summary…');
    try {
      const [questionsRes, answersRes] = await Promise.all([
        api.get(`/users/${encodeURIComponent(currentTargetId)}/questions?limit=50&offset=0`, { auth: true }),
        api.get(`/users/${encodeURIComponent(currentTargetId)}/answers?limit=50&offset=0`, { auth: true }),
      ]);
      activityHiddenByPrivacy = Boolean(
        (questionsRes && questionsRes.hidden_by_privacy) ||
        (answersRes && answersRes.hidden_by_privacy)
      );
      const qPagination = (questionsRes && questionsRes.pagination) || {};
      const aPagination = (answersRes && answersRes.pagination) || {};
      activityQuestions = (questionsRes && questionsRes.questions) || [];
      activityAnswers = (answersRes && answersRes.answers) || [];
      activityQuestionTotal = typeof qPagination.total === 'number'
        ? qPagination.total
        : (currentStats && typeof currentStats.questions === 'number' ? currentStats.questions : activityQuestions.length);
      activityAnswerTotal = typeof aPagination.total === 'number'
        ? aPagination.total
        : (currentStats && typeof currentStats.answers === 'number' ? currentStats.answers : activityAnswers.length);
      const showFlag = (answersRes && answersRes.show_activity);
      activityShowToVisitors = showFlag !== false;

      renderActivity();
      renderActivitySidebar();
    } catch (err) {
      console.error('[profile] loadActivity failed:', err);
      renderStatus(els.activityList, 'Could not load activity. Please try again.', {
        retryLabel: 'Retry',
        onRetry: loadActivity,
      });
      setEmpty(els.activitySidebar, 'Could not load summary.');
      if (err && err.status === 401 && ON.clearToken) ON.clearToken();
    }
  }

  const activityLoadingMore = { answers: false, questions: false };

  async function loadMoreActivity(kind) {
    if (!currentTargetId || !api) return;
    const isAnswers = kind === 'answers';
    const loadKey = isAnswers ? 'answers' : 'questions';
    if (activityLoadingMore[loadKey]) return;
    const offset = isAnswers ? activityAnswers.length : activityQuestions.length;
    const total = isAnswers ? activityAnswerTotal : activityQuestionTotal;
    if (offset >= total) return;
    activityLoadingMore[loadKey] = true;
    try {
      const data = isAnswers
        ? await api.get(`/users/${encodeURIComponent(currentTargetId)}/answers?limit=50&offset=${offset}`, { auth: true })
        : await api.get(`/users/${encodeURIComponent(currentTargetId)}/questions?limit=50&offset=${offset}`, { auth: true });
      if (isAnswers) {
        activityAnswers = activityAnswers.concat((data && data.answers) || []);
        if (data && data.pagination && typeof data.pagination.total === 'number') {
          activityAnswerTotal = data.pagination.total;
        }
      } else {
        activityQuestions = activityQuestions.concat((data && data.questions) || []);
        if (data && data.pagination && typeof data.pagination.total === 'number') {
          activityQuestionTotal = data.pagination.total;
        }
      }
      renderActivity();
      renderActivitySidebar();
    } catch (err) {
      console.error('[profile] loadMoreActivity failed:', err);
      await messageDialog({
        title: 'Could not load more',
        message: (err && err.message) || 'Could not load more activity.',
        icon: 'warning',
      });
    } finally {
      activityLoadingMore[loadKey] = false;
    }
  }

  function renderActivity() {
    if (!els.activityList) return;
    if (activityHiddenByPrivacy) {
      els.activityList.innerHTML = '<div class="profile-card"><p class="profile-card__empty">This user hides their activity.</p></div>';
      return;
    }

    const ownerHidden = isOwner() && (
      !activityShowToVisitors ||
      (currentProfile && currentProfile.settings && currentProfile.settings.show_activity === false)
    );

    const qLink = '<a class="activity-empty-link" href="community.html">Browse Q&amp;A</a>';
    const answersHtml = activityAnswers.length === 0
      ? renderStatusHtml('No answers yet.', qLink)
      : activityAnswers.map(activityAnswerItem).join('') +
        (activityAnswers.length < activityAnswerTotal
          ? '<div class="notes-load-more"><button class="btn btn--outline btn--sm" type="button" data-load-more-activity="answers">Load more answers</button></div>'
          : '');
    const questionsHtml = activityQuestions.length === 0
      ? renderStatusHtml('No questions yet.', qLink)
      : activityQuestions.map(activityQuestionItem).join('') +
        (activityQuestions.length < activityQuestionTotal
          ? '<div class="notes-load-more"><button class="btn btn--outline btn--sm" type="button" data-load-more-activity="questions">Load more questions</button></div>'
          : '');

    els.activityList.innerHTML =
      (ownerHidden ? '<p class="settings-notice">Hidden from visitors.</p>' : '') +
      '<div class="profile-card activity-section">' +
        '<div class="activity-section__head">' +
          '<span class="activity-section__icon activity-section__icon--answers" aria-hidden="true">' +
            '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>' +
          '</span>' +
          '<div class="activity-section__title">' +
            '<h3>Answers (' + activityAnswerTotal + ')</h3>' +
            '<p>Answers to community questions</p>' +
          '</div>' +
        '</div>' +
        answersHtml +
      '</div>' +
      '<div class="profile-card activity-section">' +
        '<div class="activity-section__head">' +
          '<span class="activity-section__icon activity-section__icon--questions" aria-hidden="true">' +
            '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.9.4-1.5 1-1.5 2.2"/><path d="M12 17.5h.01"/></svg>' +
          '</span>' +
          '<div class="activity-section__title">' +
            '<h3>Questions (' + activityQuestionTotal + ')</h3>' +
            '<p>Questions you\'ve asked</p>' +
          '</div>' +
        '</div>' +
        questionsHtml +
      '</div>';
  }

  function renderStatusHtml(message, linkHtml) {
    return '<p class="profile-card__empty">' + escapeHtml(message) + (linkHtml ? ' ' + linkHtml : '') + '</p>';
  }

  function renderActivitySidebar() {
    if (!els.activitySidebar) return;
    if (activityHiddenByPrivacy) {
      els.activitySidebar.innerHTML =
        '<div class="profile-card">' +
          '<h2 class="profile-card__title">Contribution Summary</h2>' +
          '<p class="profile-card__empty">This user hides their activity.</p>' +
        '</div>';
      return;
    }

    const counts = new Map();
    for (const q of activityQuestions) {
      const subj = (q.subjects && q.subjects.subject_name) || 'General';
      counts.set(subj, (counts.get(subj) || 0) + 1);
    }
    for (const a of activityAnswers) {
      const subj = (a.questions && a.questions.subjects && a.questions.subjects.subject_name) || 'General';
      counts.set(subj, (counts.get(subj) || 0) + 1);
    }
    const ranked = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);

    const stats = currentStats || {};
    const totalAnswers = typeof stats.answers === 'number' ? stats.answers : activityAnswerTotal;
    const totalQuestions = typeof stats.questions === 'number' ? stats.questions : activityQuestionTotal;
    const totalUpvotes = typeof stats.answers_upvotes === 'number'
      ? stats.answers_upvotes
      : activityAnswers.reduce((sum, a) => sum + (a.likes_count || 0), 0);
    const acceptedAnswers = typeof stats.accepted_answers === 'number'
      ? stats.accepted_answers
      : activityAnswers.filter((a) => a.is_accepted).length;

    const summaryRows = [
      '<li><span>Total answers</span><span>' + totalAnswers + '</span></li>',
      '<li><span>Total questions</span><span>' + totalQuestions + '</span></li>',
      '<li><span>Total upvotes</span><span>' + totalUpvotes + '</span></li>',
      '<li><span>Accepted answers</span><span>' + acceptedAnswers + '</span></li>',
    ].join('');
    const topCats = ranked.length === 0
      ? '<li><span>No categories yet</span><span></span></li>'
      : ranked.map(([name, count]) => '<li><span>' + escapeHtml(name) + '</span><span>' + count + '</span></li>').join('');

    els.activitySidebar.innerHTML =
      '<div class="profile-card">' +
        '<h2 class="profile-card__title">Contribution Summary</h2>' +
        '<ul class="stat-list">' + summaryRows + '</ul>' +
      '</div>' +
      '<div class="profile-card">' +
        '<h2 class="profile-card__title">Top Categories</h2>' +
        '<ul class="category-list category-list--static">' + topCats + '</ul>' +
      '</div>';
  }

  // ---------- Bookmarks tab (owner only) ----------

  async function fetchAllPages(path, key) {
    const results = [];
    let offset = 0;
    let guard = 0;
    while (guard < 1000) {
      const sep = path.includes('?') ? '&' : '?';
      const res = await api.get(`${path}${sep}limit=100&offset=${offset}`, { auth: true });
      const page = (res && res[key]) || [];
      results.push(...page);
      const pagination = res && res.pagination;
      if (!pagination || !pagination.has_more || page.length === 0) break;
      offset += page.length;
      guard++;
    }
    return results;
  }

  function setBookmarksPanelError(message) {
    if (!els.bookmarksPanelError) return;
    if (els.bookmarksPanelErrorText) els.bookmarksPanelErrorText.textContent = message;
    els.bookmarksPanelError.hidden = false;
  }

  function clearBookmarksPanelError() {
    if (els.bookmarksPanelError) els.bookmarksPanelError.hidden = true;
  }

  function setBookmarksSidebarCounts(value) {
    if (els.catAllBookmarks) els.catAllBookmarks.textContent = value;
    if (els.catAllCollections) els.catAllCollections.textContent = value;
    if (els.catSubjects) els.catSubjects.textContent = value;
  }

  async function loadBookmarks() {
    if (!api || !isBookmarksOwner()) return;
    clearBookmarksPanelError();
    setEmpty(els.bookmarksList, 'Loading bookmarks…');
    setEmpty(els.collectionsList, 'Loading collections…');
    if (els.bookmarkActivityList) {
      els.bookmarkActivityList.innerHTML = '<p class="profile-card__empty">Loading activity…</p>';
    }

    try {
      const [bookmarks, folders, activityRes] = await Promise.all([
        fetchAllPages('/users/me/bookmarks', 'bookmarks'),
        fetchAllPages('/users/me/folders', 'folders'),
        api.get('/activities?type=note_bookmarked&limit=8', { auth: true }),
      ]);
      allBookmarks = bookmarks;
      allCollections = folders;
      bookmarkActivity = (activityRes && activityRes.activities) || [];

      renderBookmarks();
      renderCollections();
      renderBookmarkSidebar();
      renderBookmarkActivity();
    } catch (err) {
      console.error('[profile] loadBookmarks failed:', err);
      const sessionExpired = Boolean(err && err.status === 401);
      if (sessionExpired && ON.clearToken) ON.clearToken();
      const message = sessionExpired
        ? 'Your session expired. Please log in again.'
        : (err && err.message) || 'Could not load your bookmarks and collections.';
      allBookmarks = [];
      allCollections = [];
      bookmarkActivity = [];
      setBookmarksPanelError(message);
      setBookmarksSidebarCounts('—');
      const retry = () => loadBookmarks();
      renderStatus(els.bookmarksList, message, { li: true, retryLabel: 'Retry', onRetry: retry });
      renderStatus(els.collectionsList, message, { li: true, retryLabel: 'Retry', onRetry: retry });
      if (els.bookmarkActivityList) {
        renderStatus(els.bookmarkActivityList, message, { retryLabel: 'Retry', onRetry: retry });
      }
    }
  }

  function filteredBookmarks() {
    const q = els.bookmarksSearch ? (els.bookmarksSearch.value || '').trim().toLowerCase() : '';
    if (!q) return allBookmarks;
    return allBookmarks.filter((b) => {
      const haystack = [
        b.title,
        (b.subjects && b.subjects.subject_name) || '',
        (b.schools && b.schools.school_name) || '',
        b.grade_level || '',
      ].join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }

  function renderBookmarks() {
    if (!els.bookmarksList) return;
    const visible = filteredBookmarks();
    const rows = bookmarksExpanded ? visible : visible.slice(0, SKIM_LIMIT);
    const hasMore = visible.length > SKIM_LIMIT;

    if (visible.length === 0) {
      setEmpty(els.bookmarksList, allBookmarks.length === 0
        ? 'No bookmarks yet — click the bookmark icon on any note to save it here.'
        : 'No bookmarks match your search.');
    } else {
      els.bookmarksList.innerHTML = rows.map(renderBookmarkRow).join('');
    }
    if (els.bookmarksViewAll) {
      els.bookmarksViewAll.hidden = !hasMore;
      els.bookmarksViewAll.textContent = bookmarksExpanded ? 'Show Less' : 'View All';
    }
  }

  function renderBookmarkRow(b) {
    const noteId = b.id != null ? String(b.id) : '';
    const title = b.title || 'Untitled';
    const subject = (b.subjects && b.subjects.subject_name) || 'General';
    const school = (b.schools && b.schools.school_name) || '';
    const sub = [subject, school].filter(Boolean).join(' · ');
    return (
      '<li class="bookmark-row">' +
        '<button class="bookmark-row__open" type="button" data-open-bookmark="' + escapeHtml(noteId) + '">' +
          '<span class="bookmark-row__icon ' + bookmarkColorClass(subject) + '" aria-hidden="true">' + SVG_BOOKMARK_ICON + '</span>' +
          '<span class="bookmark-row__body">' +
            '<span class="bookmark-row__title">' + escapeHtml(title) + '</span>' +
            '<span class="bookmark-row__sub">' + escapeHtml(sub) + '</span>' +
          '</span>' +
        '</button>' +
        '<button class="bookmark-row__menu bookmark-row__menu--danger" type="button" data-unbookmark="' + escapeHtml(noteId) + '" aria-label="Remove bookmark: ' + escapeHtml(title) + '">' + SVG_X_ICON + '</button>' +
      '</li>'
    );
  }

  function renderCollections() {
    if (!els.collectionsList) return;
    const rows = collectionsExpanded ? allCollections : allCollections.slice(0, SKIM_LIMIT);
    const hasMore = allCollections.length > SKIM_LIMIT;

    if (allCollections.length === 0) {
      setEmpty(els.collectionsList, 'No collections yet — create one to organize your uploads.');
    } else {
      els.collectionsList.innerHTML = rows.map((f) => {
        const count = Number(f.note_count) || 0;
        const name = f.folder_name || 'Untitled';
        return (
          '<li class="collection-card">' +
            '<button class="collection-card__open" type="button" data-open-folder="' + escapeHtml(String(f.id)) + '">' +
              '<span class="collection-card__icon" aria-hidden="true">' + SVG_FOLDER_ICON + '</span>' +
              '<span class="collection-card__body">' +
                '<span class="collection-card__title">' + escapeHtml(name) + '</span>' +
                '<span class="collection-card__count">' + count + ' note' + (count === 1 ? '' : 's') + '</span>' +
              '</span>' +
              '<span class="collection-card__chevron" aria-hidden="true">' + SVG_CHEVRON_ICON + '</span>' +
            '</button>' +
            '<button class="collection-card__delete" type="button" data-delete-folder="' + escapeHtml(String(f.id)) + '" aria-label="Delete collection: ' + escapeHtml(name) + '">' + SVG_TRASH_ICON + '</button>' +
          '</li>'
        );
      }).join('');
    }
    if (els.collectionsViewAll) {
      els.collectionsViewAll.hidden = !hasMore;
      els.collectionsViewAll.textContent = collectionsExpanded ? 'Show Less' : 'View All';
    }
  }

  function renderBookmarkSidebar() {
    const subjects = new Set();
    for (const b of allBookmarks) {
      subjects.add((b.subjects && b.subjects.subject_name) || 'General');
    }
    if (els.catAllBookmarks) els.catAllBookmarks.textContent = String(allBookmarks.length);
    if (els.catAllCollections) els.catAllCollections.textContent = String(allCollections.length);
    if (els.catSubjects) els.catSubjects.textContent = String(subjects.size);
  }

  function renderBookmarkActivity() {
    if (!els.bookmarkActivityList) return;
    if (bookmarkActivity.length === 0) {
      els.bookmarkActivityList.innerHTML = '<p class="profile-card__empty">No bookmark activity yet.</p>';
      return;
    }
    els.bookmarkActivityList.innerHTML = bookmarkActivity.map(renderOverviewActivityItem).join('');
  }

  async function unbookmark(note) {
    if (!api || !isBookmarksOwner() || !note) return;
    const title = note.title || 'this note';
    const confirmed = await confirmDialog({
      title: 'Remove bookmark?',
      message: `Remove "${title}" from your bookmarks?`,
      okText: 'Remove',
      cancelText: 'Cancel',
      icon: 'trash',
    });
    if (!confirmed) return;
    try {
      await api.post('/notes/' + encodeURIComponent(note.id) + '/bookmark', {}, { auth: true });
      allBookmarks = allBookmarks.filter((b) => String(b.id) !== String(note.id));
      if (currentStats) {
        currentStats.bookmarks = Math.max(0, (Number(currentStats.bookmarks) || 0) - 1);
      }
      renderHero(currentProfile, currentStats || {});
      bookmarkActivity = bookmarkActivity.filter((a) =>
        String(a.note_id) !== String(note.id) && String(a.id) !== String(note.id)
      );
      renderBookmarks();
      renderBookmarkSidebar();
      renderBookmarkActivity();
    } catch (err) {
      console.error('[profile] unbookmark failed:', err);
      await messageDialog({
        title: 'Could not remove bookmark',
        message: (err && err.message) || 'Could not remove bookmark.',
        icon: 'warning',
      });
    }
  }

  async function deleteCollection(folder) {
    if (!api || !isBookmarksOwner() || !folder) return;
    const name = folder.folder_name || 'this collection';
    const confirmed = await confirmDialog({
      title: 'Delete collection?',
      message: `Delete "${name}"? Deleting this collection does not delete the notes in it.`,
      okText: 'Delete',
      cancelText: 'Cancel',
      icon: 'trash',
    });
    if (!confirmed) return;
    try {
      await api.delete('/folders/' + encodeURIComponent(folder.id), { auth: true });
      allCollections = allCollections.filter((f) => String(f.id) !== String(folder.id));
      renderCollections();
      renderBookmarkSidebar();
    } catch (err) {
      console.error('[profile] delete collection failed:', err);
      await messageDialog({
        title: 'Could not delete collection',
        message: (err && err.message) || 'Could not delete collection.',
        icon: 'warning',
      });
    }
  }

  async function createCollection(name) {
    const res = await api.post('/folders', { folder_name: name }, { auth: true });
    const folder = (res && res.folder) || {};
    if (folder.id == null) {
      await loadBookmarks();
      return;
    }
    allCollections = allCollections.concat({
      id: folder.id,
      folder_name: folder.folder_name || name,
      created_at: folder.created_at || null,
      note_count: 0,
    });
    renderCollections();
    renderBookmarkSidebar();
  }

  function bindBookmarkListClick() {
    if (!els.bookmarksList) return;
    els.bookmarksList.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('[data-unbookmark]');
      if (removeBtn) {
        const id = removeBtn.getAttribute('data-unbookmark');
        const note = allBookmarks.find((b) => String(b.id) === String(id));
        unbookmark(note);
        return;
      }
      const row = e.target.closest('[data-open-bookmark]');
      if (row) {
        openNote(row.getAttribute('data-open-bookmark'));
      }
    });
  }

  function bindCollectionsListClick() {
    if (!els.collectionsList) return;
    els.collectionsList.addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-delete-folder]');
      if (delBtn) {
        const id = delBtn.getAttribute('data-delete-folder');
        const folder = allCollections.find((f) => String(f.id) === String(id));
        deleteCollection(folder);
        return;
      }
      const row = e.target.closest('[data-open-folder]');
      if (row) {
        const id = row.getAttribute('data-open-folder');
        const folder = allCollections.find((f) => String(f.id) === String(id));
        openCollection(folder, row);
      }
    });
  }

  // ---------- Collection detail modal ----------

  function setCollectionNotesError(message) {
    if (!els.collectionNotesError) return;
    if (message) {
      els.collectionNotesError.textContent = message;
      els.collectionNotesError.hidden = false;
    } else {
      els.collectionNotesError.textContent = '';
      els.collectionNotesError.hidden = true;
    }
  }

  function setPickerError(message) {
    if (!els.collectionPickerError) return;
    if (message) {
      els.collectionPickerError.textContent = message;
      els.collectionPickerError.hidden = false;
    } else {
      els.collectionPickerError.textContent = '';
      els.collectionPickerError.hidden = true;
    }
  }

  function openCollection(folder, openerEl) {
    if (!folder || !els.collectionModal) return;
    activeCollection = folder;
    collectionNotes = [];
    userNotesForPicker = [];
    collectionNotesLoaded = false;
    pickerLoaded = false;
    const seq = ++collectionLoadSeq;

    if (els.collectionModalTitle) els.collectionModalTitle.textContent = folder.folder_name || 'Collection';
    if (els.collectionModalSubtitle) els.collectionModalSubtitle.textContent = 'Loading…';
    if (els.collectionNotesList) {
      els.collectionNotesList.innerHTML = '<li class="profile-card__empty">Loading notes…</li>';
    }
    setCollectionNotesError('');
    setPickerError('');
    if (els.collectionAddPicker) els.collectionAddPicker.hidden = true;
    if (els.collectionAddNotesBtn) els.collectionAddNotesBtn.setAttribute('aria-expanded', 'false');
    if (els.collectionPickerList) {
      els.collectionPickerList.innerHTML = '<li class="profile-card__empty">Loading your notes…</li>';
    }
    if (els.collectionAddConfirmBtn) els.collectionAddConfirmBtn.disabled = true;

    openModal(els.collectionModal, {
      opener: openerEl || document.activeElement,
      initialFocus: els.collectionClose || els.collectionPanel,
      fallbackFocus: els.addCollectionBtn,
      onClose: () => {
        activeCollection = null;
        collectionLoadSeq++;
      },
    });

    loadCollectionNotes(folder.id, seq);
    loadPickerNotes(seq);
  }

  function closeCollectionModal() {
    if (!els.collectionModal) return;
    closeModal(els.collectionModal, { fallbackFocus: els.addCollectionBtn });
  }

  async function loadCollectionNotes(folderId, seq) {
    if (!api) return;
    try {
      const data = await api.get('/folders/' + encodeURIComponent(folderId), { auth: true });
      if (seq !== collectionLoadSeq || !activeCollection || String(activeCollection.id) !== String(folderId)) return;
      collectionNotes = (data && data.notes) || [];
      collectionNotesLoaded = true;
      renderCollectionNotes();
      if (els.collectionModalSubtitle) {
        const n = collectionNotes.length;
        els.collectionModalSubtitle.textContent = n + ' note' + (n === 1 ? '' : 's');
      }
      if (pickerLoaded) renderPickerNotes();
    } catch (err) {
      if (seq !== collectionLoadSeq || !activeCollection) return;
      console.error('[profile] loadCollectionNotes failed:', err);
      if (els.collectionModalSubtitle) els.collectionModalSubtitle.textContent = 'Could not load notes';
      if (els.collectionNotesList) {
        renderStatus(els.collectionNotesList, 'Could not load collection notes.', {
          li: true,
          retryLabel: 'Retry',
          onRetry: () => {
            if (!activeCollection) return;
            const retrySeq = collectionLoadSeq;
            if (els.collectionNotesList) {
              els.collectionNotesList.innerHTML = '<li class="profile-card__empty">Loading notes…</li>';
            }
            loadCollectionNotes(activeCollection.id, retrySeq);
            if (!pickerLoaded) loadPickerNotes(retrySeq);
          },
        });
      }
    }
  }

  function renderCollectionNotes() {
    if (!els.collectionNotesList) return;
    if (collectionNotes.length === 0) {
      els.collectionNotesList.innerHTML =
        '<li class="collection-empty">' +
          '<span class="collection-empty__icon" aria-hidden="true">' +
            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v11Z"/></svg>' +
          '</span>' +
          '<span>This collection is empty — use Add Notes to add some of your uploads.</span>' +
        '</li>';
      return;
    }
    els.collectionNotesList.innerHTML = collectionNotes.map((n) => {
      const subject = (n.subjects && n.subjects.subject_name) || 'General';
      const school = (n.schools && n.schools.school_name) || '';
      const sub = [subject, school].filter(Boolean).join(' · ') || 'Note';
      return (
        '<li class="collection-note-row">' +
          '<span class="collection-note-row__icon" aria-hidden="true">' + SVG_NOTE_ICON + '</span>' +
          '<button class="collection-note-row__open" type="button" data-open-collection-note="' + escapeHtml(String(n.id)) + '">' +
            '<span class="collection-note-row__body">' +
              '<span class="collection-note-row__title">' + escapeHtml(n.title || 'Untitled') + '</span>' +
              '<span class="collection-note-row__sub">' + escapeHtml(sub) + '</span>' +
            '</span>' +
          '</button>' +
          '<button class="collection-note-row__remove" type="button" data-remove-from-folder="' + escapeHtml(String(n.id)) + '" aria-label="Remove note from collection: ' + escapeHtml(n.title || '') + '">' + SVG_X_ICON + '</button>' +
        '</li>'
      );
    }).join('');
  }

  async function loadPickerNotes(seq) {
    if (!api || !currentUserId) return;
    try {
      const notes = await fetchAllPages('/users/' + encodeURIComponent(currentUserId) + '/notes', 'notes');
      if (seq !== collectionLoadSeq || !activeCollection) return;
      userNotesForPicker = notes;
      pickerLoaded = true;
      if (collectionNotesLoaded) renderPickerNotes();
    } catch (err) {
      if (seq !== collectionLoadSeq || !activeCollection) return;
      console.error('[profile] loadPickerNotes failed:', err);
      pickerLoaded = false;
      if (els.collectionPickerList) {
        renderStatus(els.collectionPickerList, 'Could not load your notes.', {
          li: true,
          retryLabel: 'Retry',
          onRetry: () => {
            if (!activeCollection) return;
            if (els.collectionPickerList) {
              els.collectionPickerList.innerHTML = '<li class="profile-card__empty">Loading your notes…</li>';
            }
            loadPickerNotes(collectionLoadSeq);
          },
        });
      }
    }
  }

  function renderPickerNotes() {
    if (!els.collectionPickerList) return;
    if (userNotesForPicker.length === 0) {
      els.collectionPickerList.innerHTML =
        '<li class="collection-empty">' +
          '<span class="collection-empty__icon" aria-hidden="true">' +
            '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 19h16"/></svg>' +
          '</span>' +
          '<span>You haven\'t published any notes yet.</span>' +
        '</li>';
      updatePickerAddState();
      return;
    }

    // Always recompute from the CURRENT active collection's notes.
    const inCollection = new Set(collectionNotes.map((n) => String(n.id)));
    els.collectionPickerList.innerHTML = userNotesForPicker.map((n) => {
      const subject = (n.subjects && n.subjects.subject_name) || 'General';
      const already = inCollection.has(String(n.id));
      return (
        '<li class="collection-picker-row' + (already ? ' is-in-collection' : '') + '" data-picker-note="' + escapeHtml(String(n.id)) + '">' +
          '<input type="checkbox" data-picker-check="' + escapeHtml(String(n.id)) + '"' + (already ? ' disabled' : '') + ' aria-label="Select note: ' + escapeHtml(n.title || '') + '" />' +
          '<div class="collection-picker-row__body">' +
            '<p class="collection-picker-row__title">' + escapeHtml(n.title || 'Untitled') + '</p>' +
            '<p class="collection-picker-row__sub">' + escapeHtml(subject) + '</p>' +
            (already ? '<span class="collection-picker-badge">Already in this collection</span>' : '') +
          '</div>' +
        '</li>'
      );
    }).join('');
    setPickerError('');
    if (els.collectionPickerStatus) { els.collectionPickerStatus.hidden = true; els.collectionPickerStatus.textContent = ''; }
    updatePickerAddState();
  }

  function updatePickerAddState() {
    if (!els.collectionAddConfirmBtn || !els.collectionPickerList) return;
    const selectable = els.collectionPickerList.querySelectorAll('input[data-picker-check]:not([disabled])');
    const noneSelectable = selectable.length === 0;
    const selected = els.collectionPickerList.querySelectorAll('input[data-picker-check]:checked:not([disabled])');
    els.collectionAddConfirmBtn.disabled = noneSelectable || selected.length === 0;
    const allAlready = noneSelectable && userNotesForPicker.length > 0;
    if (allAlready) {
      if (els.collectionPickerStatus) {
        els.collectionPickerStatus.textContent = 'All your published uploads are already in this collection.';
        els.collectionPickerStatus.hidden = false;
      }
    } else if (els.collectionPickerStatus) {
      els.collectionPickerStatus.hidden = true;
      els.collectionPickerStatus.textContent = '';
    }
  }

  async function refreshCollections() {
    if (!api || !isBookmarksOwner()) return false;
    try {
      const folders = await fetchAllPages('/users/me/folders', 'folders');
      allCollections = folders;
      renderCollections();
      renderBookmarkSidebar();
      if (activeCollection) {
        const updated = allCollections.find((f) => String(f.id) === String(activeCollection.id));
        if (updated) activeCollection = updated;
      }
      return true;
    } catch (err) {
      console.error('[profile] refreshCollections failed:', err);
      return false;
    }
  }

  async function addSelectedToCollection() {
    if (!api || !activeCollection) return;
    if (!els.collectionPickerList) return;
    const checks = els.collectionPickerList.querySelectorAll('input[data-picker-check]:checked:not([disabled])');
    const ids = Array.from(checks).map((c) => c.getAttribute('data-picker-check'));
    if (ids.length === 0) {
      setPickerError('Select at least one note to add.');
      return;
    }
    setPickerError('');
    if (els.collectionPickerStatus) { els.collectionPickerStatus.hidden = true; els.collectionPickerStatus.textContent = ''; }

    // Saving feedback.
    const confirmBtn = els.collectionAddConfirmBtn;
    const originalLabel = confirmBtn ? confirmBtn.textContent : '';
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.setAttribute('aria-busy', 'true');
      confirmBtn.textContent = 'Adding…';
    }
    // Disable picker controls while in flight.
    const pickerChecks = els.collectionPickerList.querySelectorAll('input[data-picker-check]');
    pickerChecks.forEach((c) => { c.disabled = true; });
    if (els.collectionAddCancelBtn) els.collectionAddCancelBtn.disabled = true;

    const folderId = activeCollection.id;
    const seq = collectionLoadSeq;

    let failed = 0;
    let firstError = null;
    try {
      const results = await Promise.allSettled(ids.map((noteId) =>
        api.post('/folders/' + encodeURIComponent(folderId) + '/items', { note_id: parseInt(noteId, 10) }, { auth: true })
      ));
      results.forEach((r) => {
        if (r.status === 'rejected') {
          failed++;
          if (!firstError) firstError = r.reason;
        }
      });
    } finally {
      // Restore button.
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.removeAttribute('aria-busy');
        confirmBtn.textContent = originalLabel || 'Add Selected';
      }
      if (els.collectionAddCancelBtn) els.collectionAddCancelBtn.disabled = false;

      // Always refresh collections list (and sidebar counts) even if modal
      // was closed during saving.
      await refreshCollections();

      // Only reload modal notes when the modal is still open for the same
      // folder/session.
      const stillOpen = activeCollection && String(activeCollection.id) === String(folderId) && seq === collectionLoadSeq;
      if (stillOpen) {
        await loadCollectionNotes(folderId, seq);
      }
    }

    const stillOpen = activeCollection && String(activeCollection.id) === String(folderId) && seq === collectionLoadSeq;
    if (stillOpen) {
      if (failed === 0) {
        if (els.collectionAddPicker) els.collectionAddPicker.hidden = true;
        if (els.collectionAddNotesBtn) {
          els.collectionAddNotesBtn.setAttribute('aria-expanded', 'false');
          els.collectionAddNotesBtn.focus();
        }
        setPickerError('');
        if (els.collectionPickerStatus) { els.collectionPickerStatus.hidden = true; els.collectionPickerStatus.textContent = ''; }
      } else if (failed < ids.length) {
        setPickerError('Some notes could not be added. Check the list and try again.');
        if (els.collectionPickerStatus) { els.collectionPickerStatus.hidden = true; els.collectionPickerStatus.textContent = ''; }
      } else {
        setPickerError((firstError && firstError.message) || 'Could not add notes to this collection.');
      }
      updatePickerAddState();
      // Keep focus inside the dialog.
      if (els.collectionModal && !els.collectionModal.hidden) {
        const target = els.collectionAddNotesBtn || els.collectionClose;
        if (target && typeof target.focus === 'function') {
          try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
        }
      }
    }
  }

  async function removeFromCollection(noteId) {
    if (!api || !activeCollection) return;
    const confirmed = await confirmDialog({
      title: 'Remove note from collection?',
      message: 'This removes the note from this collection. The note itself will not be deleted.',
      okText: 'Remove',
      cancelText: 'Cancel',
      icon: 'trash',
    });
    if (!confirmed) return;
    if (!activeCollection) return;
    const folderId = activeCollection.id;
    const seq = collectionLoadSeq;
    setCollectionNotesError('');
    let ok = true;
    try {
      await api.delete('/folders/' + encodeURIComponent(folderId) + '/items/' + encodeURIComponent(noteId), { auth: true });
    } catch (err) {
      ok = false;
      console.error('[profile] removeFromCollection failed:', err);
      if (seq === collectionLoadSeq && activeCollection) {
        setCollectionNotesError((err && err.message) || 'Could not remove note from collection.');
      }
    }
    // Always refresh collections list and counts.
    await refreshCollections();
    // Reload modal notes only if still open for same folder/session.
    const stillOpen = activeCollection && String(activeCollection.id) === String(folderId) && seq === collectionLoadSeq;
    if (stillOpen) {
      await loadCollectionNotes(folderId, seq);
      if (ok) {
        // Keep focus inside the dialog: next remaining note control or Add Notes.
        const nextRemove = els.collectionNotesList?.querySelector('[data-remove-from-folder]');
        const target = nextRemove || els.collectionAddNotesBtn || els.collectionClose;
        if (target && typeof target.focus === 'function') {
          try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
        }
      }
    }
  }

  function bindCollectionModal() {
    if (!els.collectionModal) return;
    els.collectionClose?.addEventListener('click', closeCollectionModal);

    els.collectionAddNotesBtn?.addEventListener('click', () => {
      if (!els.collectionAddPicker) return;
      const willOpen = els.collectionAddPicker.hidden;
      els.collectionAddPicker.hidden = !willOpen;
      els.collectionAddNotesBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      if (willOpen) {
        setPickerError('');
        if (pickerLoaded && collectionNotesLoaded) renderPickerNotes();
        const firstCheck = els.collectionPickerList?.querySelector('input[data-picker-check]:not([disabled])');
        if (firstCheck) firstCheck.focus();
      }
    });
    els.collectionAddCancelBtn?.addEventListener('click', () => {
      if (els.collectionAddPicker) els.collectionAddPicker.hidden = true;
      if (els.collectionAddNotesBtn) {
        els.collectionAddNotesBtn.setAttribute('aria-expanded', 'false');
        els.collectionAddNotesBtn.focus();
      }
      setPickerError('');
    });
    els.collectionAddConfirmBtn?.addEventListener('click', addSelectedToCollection);

    els.collectionNotesList?.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('[data-remove-from-folder]');
      if (removeBtn) {
        removeFromCollection(removeBtn.getAttribute('data-remove-from-folder'));
        return;
      }
      const row = e.target.closest('[data-open-collection-note]');
      if (row) openNote(row.getAttribute('data-open-collection-note'));
    });

    els.collectionPickerList?.addEventListener('click', (e) => {
      const row = e.target.closest('[data-picker-note]');
      if (!row || e.target.closest('input')) return;
      const check = row.querySelector('input[data-picker-check]');
      if (check && !check.disabled) {
        check.checked = !check.checked;
        setPickerError('');
        updatePickerAddState();
      }
    });
    els.collectionPickerList?.addEventListener('change', (e) => {
      if (e.target && e.target.matches('input[data-picker-check]')) {
        setPickerError('');
        updatePickerAddState();
      }
    });
  }

  function bindBookmarksSearch() {
    if (!els.bookmarksSearch) return;
    els.bookmarksSearch.addEventListener('input', () => renderBookmarks());
  }

  function bindBookmarksToggles() {
    if (els.bookmarksViewAll) {
      els.bookmarksViewAll.addEventListener('click', () => {
        bookmarksExpanded = !bookmarksExpanded;
        renderBookmarks();
      });
    }
    if (els.collectionsViewAll) {
      els.collectionsViewAll.addEventListener('click', () => {
        collectionsExpanded = !collectionsExpanded;
        renderCollections();
      });
    }
  }

  function bindBookmarksRetry() {
    if (els.bookmarksRetryBtn) els.bookmarksRetryBtn.addEventListener('click', loadBookmarks);
  }

  function bindCollectionCreate() {
    if (!els.addCollectionBtn || !els.collectionCreateForm) return;

    els.addCollectionBtn.addEventListener('click', () => {
      els.collectionCreateForm.hidden = !els.collectionCreateForm.hidden;
      if (!els.collectionCreateForm.hidden && els.collectionNameInput) {
        els.collectionNameInput.value = '';
        if (els.collectionCreateError) els.collectionCreateError.hidden = true;
        els.collectionNameInput.focus();
      }
    });

    if (els.collectionCancelBtn) {
      els.collectionCancelBtn.addEventListener('click', () => {
        els.collectionCreateForm.hidden = true;
        if (els.collectionCreateError) els.collectionCreateError.hidden = true;
        if (els.addCollectionBtn) els.addCollectionBtn.focus();
      });
    }

    els.collectionCreateForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (els.collectionCreateError) els.collectionCreateError.hidden = true;
      const raw = els.collectionNameInput ? els.collectionNameInput.value : '';
      const name = raw.trim();
      if (!name) {
        if (els.collectionCreateError) {
          els.collectionCreateError.textContent = 'Enter a collection name.';
          els.collectionCreateError.hidden = false;
        }
        if (els.collectionNameInput) els.collectionNameInput.focus();
        return;
      }
      if (name.length > 60) {
        if (els.collectionCreateError) {
          els.collectionCreateError.textContent = 'Collection name must be 60 characters or fewer.';
          els.collectionCreateError.hidden = false;
        }
        if (els.collectionNameInput) els.collectionNameInput.focus();
        return;
      }
      if (els.collectionCreateBtn) els.collectionCreateBtn.disabled = true;
      try {
        await createCollection(name);
        els.collectionCreateForm.hidden = true;
        if (els.collectionNameInput) els.collectionNameInput.value = '';
        if (els.addCollectionBtn) els.addCollectionBtn.focus();
      } catch (err) {
        console.error('[profile] create collection failed:', err);
        if (els.collectionCreateError) {
          els.collectionCreateError.textContent = (err && err.message) || 'Could not create collection.';
          els.collectionCreateError.hidden = false;
        }
        if (els.collectionNameInput) els.collectionNameInput.focus();
      } finally {
        if (els.collectionCreateBtn) els.collectionCreateBtn.disabled = false;
      }
    });
  }

  function bookmarkColorClass(subject) {
    let hash = 0;
    const s = String(subject || '');
    for (let i = 0; i < s.length; i++) {
      hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
    }
    return 'bookmark-color-' + ((hash % 6) + 1);
  }

  const SVG_BOOKMARK_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21 12 16l-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16Z"/></svg>';
  const SVG_FOLDER_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v11Z"/></svg>';
  const SVG_NOTE_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>';
  const SVG_CHEVRON_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';
  const SVG_X_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
  const SVG_TRASH_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="m19 6-1.2 14a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8L5 6"/></svg>';

  // ---------- Settings form ----------

  function setFieldError(el, message) {
    if (!el) return;
    if (message) {
      el.textContent = message;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }

  function prefillSettingsForm() {
    if (!currentProfile) return;
    if (els.settingsUsername) els.settingsUsername.value = currentProfile.username || '';
    if (els.settingsBio) els.settingsBio.value = currentProfile.bio || '';
    if (els.settingsLocation) els.settingsLocation.value = currentProfile.location || '';
    if (els.settingsStrand) els.settingsStrand.value = currentProfile.strand || '';
    if (els.settingsGrade) els.settingsGrade.value = currentProfile.grade_level || '';
    settingsOriginal = {
      username: (els.settingsUsername && els.settingsUsername.value || '').trim(),
      bio: (els.settingsBio && els.settingsBio.value || '').trim(),
      location: (els.settingsLocation && els.settingsLocation.value || '').trim(),
      strand: (els.settingsStrand && els.settingsStrand.value || '').trim(),
      school_id: currentProfile.school_id != null ? String(currentProfile.school_id) : '',
      grade_level: currentProfile.grade_level || '',
    };
    updateBioCount();
    setFieldError(els.settingsUsernameError, '');
    setFieldError(els.settingsBioError, '');
  }

  function populateSchoolOptions(failed) {
    if (!els.settingsSchool) return;
    const currentId = currentProfile && currentProfile.school_id != null ? String(currentProfile.school_id) : '';
    const currentName = (currentProfile && currentProfile.school_name) || '';
    const desired = els.settingsSchool.value;

    const list = schoolsLoaded && Array.isArray(schoolsList) ? schoolsList : [];
    let hasCurrent = false;
    let html = '<option value="">No school</option>';
    html += list.map((s) => {
      const id = String(s.id);
      if (id === currentId) hasCurrent = true;
      return '<option value="' + escapeHtml(id) + '">' + escapeHtml(s.school_name || 'School') + '</option>';
    }).join('');
    if (currentId && !hasCurrent) {
      html += '<option value="' + escapeHtml(currentId) + '">' + escapeHtml(currentName || 'Current school') + '</option>';
    }

    els.settingsSchool.innerHTML = html;
    const options = Array.from(els.settingsSchool.options).map((o) => o.value);
    const target = desired && options.includes(desired) ? desired : (currentId && options.includes(currentId) ? currentId : '');
    els.settingsSchool.value = target;
    if (els.settingsSchool.refreshCselect) els.settingsSchool.refreshCselect();
    if (failed) {
      if (els.settingsSchoolError) els.settingsSchoolError.hidden = false;
    } else {
      if (els.settingsSchoolError) els.settingsSchoolError.hidden = true;
    }
  }

  async function loadSchools(force = false) {
    if (!api) return false;
    if (schoolsLoaded && !force) {
      populateSchoolOptions(false);
      return true;
    }
    try {
      const res = await api.get('/schools');
      if (!Array.isArray(res)) throw new Error('Could not load schools.');
      schoolsList = res;
      schoolsLoaded = true;
      populateSchoolOptions(false);
      return true;
    } catch (err) {
      console.warn('[profile] schools load failed:', err);
      schoolsLoaded = false;
      populateSchoolOptions(true);
      return false;
    }
  }

  async function loadSettingsForm() {
    if (!currentProfile || !els.settingsForm) return;
    if (!isOwnSettings()) return;

    prefillSettingsForm();
    await loadSchools(false);
    if (els.settingsGrade) {
      els.settingsGrade.value = currentProfile.grade_level || '';
      if (els.settingsGrade.refreshCselect) els.settingsGrade.refreshCselect();
    }
    updateBioCount();
    await loadUserSettings();
  }

  function updateBioCount() {
    if (!els.settingsBioCount || !els.settingsBio) return;
    els.settingsBioCount.textContent = els.settingsBio.value.length + ' / 500';
  }

  // ---------- Privacy / Notifications settings ----------

  function showPanelMessage(el, text, kind) {
    if (!el) return;
    el.textContent = text;
    el.className = 'settings-message settings-message--' + (kind || 'success');
    el.hidden = false;
    clearTimeout(el._timer);
    el._timer = setTimeout(() => { el.hidden = true; }, 4000);
  }

  function setSettingsLoadError(error, sessionExpired) {
    const privacyMsg = sessionExpired
      ? 'Your session expired. Please log in again.'
      : 'Could not load your privacy settings.';
    const notifMsg = sessionExpired
      ? 'Your session expired. Please log in again.'
      : 'Could not load your notification preferences.';
    if (els.privacyLoadError) {
      const span = els.privacyLoadError.querySelector('span');
      if (span) span.textContent = privacyMsg;
      els.privacyLoadError.hidden = false;
    }
    if (els.notificationsLoadError) {
      const span = els.notificationsLoadError.querySelector('span');
      if (span) span.textContent = notifMsg;
      els.notificationsLoadError.hidden = false;
    }
  }

  function clearSettingsLoadErrors() {
    if (els.privacyLoadError) els.privacyLoadError.hidden = true;
    if (els.notificationsLoadError) els.notificationsLoadError.hidden = true;
  }

  function applyUserSettingsToToggles() {
    document.querySelectorAll('.settings-toggle input[data-setting]').forEach((input) => {
      const key = input.dataset.setting || '';
      const isNotify = key.startsWith('notify_');
      if (settingsLoaded && userSettings && key in userSettings) {
        input.checked = key === 'is_private' ? !userSettings[key] : Boolean(userSettings[key]);
      }
      input.disabled = isNotify || !settingsLoaded;
    });
  }

  async function loadUserSettings(force = false) {
    if (settingsLoading) return;
    if (settingsLoaded && userSettings && !force) {
      applyUserSettingsToToggles();
      return;
    }
    settingsLoading = true;
    clearSettingsLoadErrors();
    // Never let toggles look editable (or falsely unchecked) while loading.
    document.querySelectorAll('.settings-toggle input[data-setting]').forEach((input) => {
      input.disabled = true;
    });

    if (!api || !getToken()) {
      settingsLoaded = false;
      userSettings = null;
      applyUserSettingsToToggles();
      setSettingsLoadError(new Error('No session'), true);
      settingsLoading = false;
      return;
    }

    try {
      const res = await api.get('/users/me/settings', { auth: true });
      if (!res || typeof res.settings !== 'object' || res.settings === null) {
        throw new Error('Could not load settings.');
      }
      userSettings = res.settings;
      settingsLoaded = true;
      clearSettingsLoadErrors();
      applyUserSettingsToToggles();
    } catch (err) {
      console.warn('[profile] settings load failed:', err);
      settingsLoaded = false;
      userSettings = null;
      applyUserSettingsToToggles();
      const sessionExpired = Boolean(err && err.status === 401);
      if (sessionExpired && ON.clearToken) ON.clearToken();
      setSettingsLoadError(err, sessionExpired);
    } finally {
      settingsLoading = false;
    }
  }

  async function saveSettingToggle(input) {
    if (!isOwnSettings()) return;
    if (!settingsLoaded || !userSettings) {
      input.disabled = true;
      return;
    }
    const key = input.dataset.setting;
    if (!key) return;
    const previousChecked = key === 'is_private' ? !userSettings[key] : Boolean(userSettings[key]);
    const value = key === 'is_private' ? !input.checked : input.checked;
    const panel = input.closest('[data-settings-panel]');
    const messageEl = panel ? panel.querySelector('.settings-message') : null;

    input.disabled = true;
    try {
      const res = await api.patch('/users/me/settings', { [key]: value }, { auth: true });
      userSettings = (res && res.settings) || { ...userSettings, [key]: value };
      if (currentProfile && currentProfile.settings) {
        currentProfile.settings = { ...currentProfile.settings, [key]: userSettings[key] };
      }
      showPanelMessage(messageEl, 'Saved.', 'success');
      try {
        await loadProfile(currentTargetId);
        if (loadedTabs.has('activity')) await loadActivity();
      } catch (refreshErr) {
        console.warn('[profile] refresh after settings save failed:', refreshErr);
      }
    } catch (err) {
      input.checked = previousChecked;
      if (err && err.status === 401) {
        if (ON.clearToken) ON.clearToken();
        showPanelMessage(messageEl, 'Your session expired. Please log in again.', 'error');
      } else {
        showPanelMessage(messageEl, (err && err.message) || 'Could not save this setting.', 'error');
      }
    } finally {
      applyUserSettingsToToggles();
    }
  }

  async function exportMyData() {
    if (!isOwnSettings()) return;
    if (!els.privacyMessage) return;
    if (!api || !getToken()) {
      showPanelMessage(els.privacyMessage, 'Your session has expired. Please log in again.', 'error');
      return;
    }
    els.privacyExportBtn.disabled = true;
    els.privacyExportBtn.textContent = 'Exporting…';
    try {
      const data = await api.get('/users/me/export', { auth: true });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'olongnotes-export-' + (currentTargetId || 'me') + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showPanelMessage(els.privacyMessage, 'Your data has been exported.', 'success');
    } catch (err) {
      console.error('[profile] export failed:', err);
      showPanelMessage(els.privacyMessage, (err && err.message) || 'Could not export your data.', 'error');
    } finally {
      els.privacyExportBtn.disabled = false;
      els.privacyExportBtn.textContent = 'Export';
    }
  }

  // ---------- Security actions ----------

  async function updatePassword() {
    if (!isOwnSettings()) return;
    if (!els.securityMessage) return;
    const current = els.securityCurrentPw ? els.securityCurrentPw.value : '';
    const next = els.securityNewPw ? els.securityNewPw.value : '';
    const confirm = els.securityConfirmPw ? els.securityConfirmPw.value : '';

    if (!current) return showPanelMessage(els.securityMessage, 'Enter your current password.', 'error');
    const passwordError = validateNewPassword(next);
    if (passwordError) return showPanelMessage(els.securityMessage, passwordError, 'error');
    if (next !== confirm) return showPanelMessage(els.securityMessage, 'New passwords do not match.', 'error');

    els.securityUpdatePwBtn.disabled = true;
    els.securityUpdatePwBtn.textContent = 'Updating…';
    try {
      const res = await api.post('/auth/change-password', {
        current_password: current,
        new_password: next,
      }, { auth: true });
      if (els.securityCurrentPw) els.securityCurrentPw.value = '';
      if (els.securityNewPw) els.securityNewPw.value = '';
      if (els.securityConfirmPw) els.securityConfirmPw.value = '';
      showPanelMessage(els.securityMessage, (res && res.message) || 'Password updated successfully.', 'success');
    } catch (err) {
      showPanelMessage(els.securityMessage, (err && err.message) || 'Could not update your password.', 'error');
    } finally {
      els.securityUpdatePwBtn.disabled = false;
      els.securityUpdatePwBtn.textContent = 'Update Password';
    }
  }

  // Same rules and wording as validateStrongPassword on the server.
  function validateNewPassword(value) {
    const pw = typeof value === 'string' ? value : '';
    if (pw.length < 8) return 'Password must be at least 8 characters.';
    if (pw.length > 128) return 'Password must be at most 128 characters.';
    if (!/[A-Z]/.test(pw)) return 'Password must contain at least one uppercase letter.';
    if (!/[a-z]/.test(pw)) return 'Password must contain at least one lowercase letter.';
    if (!/\d/.test(pw)) return 'Password must contain at least one number.';
    if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?`~]/.test(pw)) return 'Password must contain at least one special character (!@#$%^&* etc.).';
    return null;
  }

  async function signOutAllSessions() {
    if (!isOwnSettings()) return;
    if (!els.securityMessage) return;
    if (!getToken()) {
      showPanelMessage(els.securityMessage, 'Your session has expired. Please log in again.', 'error');
      return;
    }
    const ok = await confirmDialog({
      title: 'Sign out of all sessions?',
      message: 'This ends every session on every device, including this one. You will need to log in again.',
      okText: 'Sign out all',
      cancelText: 'Cancel',
      icon: 'logout',
    });
    if (!ok) return;

    els.securitySignOutAllBtn.disabled = true;
    try {
      await api.post('/auth/signout-all', null, { auth: true });
      if (ON.clearToken) ON.clearToken();
      try { localStorage.removeItem('olongnotes_user'); } catch (_) {}
      if (ON.clearSupabaseSession) ON.clearSupabaseSession();
      window.location.href = 'index.html';
    } catch (err) {
      console.error('[profile] signout-all failed:', err);
      showPanelMessage(els.securityMessage, (err && err.message) || 'Could not sign out all sessions.', 'error');
      els.securitySignOutAllBtn.disabled = false;
    }
  }

  function showSettingsMessage(text, kind) {
    if (!els.settingsMessage) return;
    els.settingsMessage.textContent = text;
    els.settingsMessage.className = 'settings-message settings-message--' + (kind || 'success');
    els.settingsMessage.hidden = false;
    clearTimeout(els.settingsMessage._timer);
    els.settingsMessage._timer = setTimeout(() => {
      els.settingsMessage.hidden = true;
    }, 4000);
  }

  function syncOriginalFromProfile(profile) {
    settingsOriginal = {
      username: (profile && profile.username) || '',
      bio: (profile && profile.bio) || '',
      location: (profile && profile.location) || '',
      strand: (profile && profile.strand) || '',
      school_id: profile && profile.school_id != null ? String(profile.school_id) : '',
      grade_level: (profile && profile.grade_level) || '',
    };
  }

  async function saveSettings() {
    if (!api || !currentTargetId) return;
    if (!getToken()) {
      showSettingsMessage('Your session has expired. Please log in again.', 'error');
      return;
    }
    if (!isOwnSettings()) {
      showSettingsMessage('You can only edit your own profile.', 'error');
      return;
    }

    setFieldError(els.settingsUsernameError, '');
    setFieldError(els.settingsBioError, '');

    const current = {
      username: (els.settingsUsername ? els.settingsUsername.value : '').trim(),
      bio: (els.settingsBio ? els.settingsBio.value : '').trim(),
      location: (els.settingsLocation ? els.settingsLocation.value : '').trim(),
      strand: (els.settingsStrand ? els.settingsStrand.value : '').trim(),
      school_id: els.settingsSchool ? (els.settingsSchool.value || '') : '',
      grade_level: els.settingsGrade ? (els.settingsGrade.value || '') : '',
    };

    let invalid = false;
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(current.username)) {
      setFieldError(els.settingsUsernameError, 'Username must be 3-20 characters of letters, numbers, or underscores.');
      invalid = true;
    }
    if (current.bio.length > 500) {
      setFieldError(els.settingsBioError, 'Bio must be 500 characters or fewer.');
      invalid = true;
    }
    if (current.location.length > 120) {
      showSettingsMessage('Location must be 120 characters or fewer.', 'error');
      invalid = true;
    }
    if (current.strand.length > 80) {
      showSettingsMessage('Strand must be 80 characters or fewer.', 'error');
      invalid = true;
    }
    if (invalid) {
      if (els.settingsUsernameError && !els.settingsUsernameError.hidden) els.settingsUsername?.focus();
      else if (els.settingsBioError && !els.settingsBioError.hidden) els.settingsBio?.focus();
      return;
    }

    const original = settingsOriginal || {
      username: (currentProfile && currentProfile.username) || '',
      bio: (currentProfile && currentProfile.bio) || '',
      location: (currentProfile && currentProfile.location) || '',
      strand: (currentProfile && currentProfile.strand) || '',
      school_id: currentProfile && currentProfile.school_id != null ? String(currentProfile.school_id) : '',
      grade_level: (currentProfile && currentProfile.grade_level) || '',
    };

    const payload = {};
    ['username', 'bio', 'location', 'strand'].forEach((field) => {
      if (current[field] !== original[field]) payload[field] = current[field];
    });
    if (current.grade_level !== (original.grade_level || '')) {
      payload.grade_level = current.grade_level || null;
    }
    if (current.school_id !== (original.school_id || '')) {
      payload.school_id = current.school_id ? parseInt(current.school_id, 10) : null;
    }

    if (Object.keys(payload).length === 0) {
      showSettingsMessage('No changes to save.', 'success');
      return;
    }

    if (els.settingsSaveBtn) els.settingsSaveBtn.disabled = true;
    try {
      const res = await api.patch(`/users/${encodeURIComponent(currentTargetId)}`, payload, { auth: true });
      currentProfile = (res && res.user) || currentProfile;
      syncOriginalFromProfile(currentProfile);

      if (els.settingsUsername) els.settingsUsername.value = currentProfile.username || '';
      if (els.settingsBio) els.settingsBio.value = currentProfile.bio || '';
      if (els.settingsLocation) els.settingsLocation.value = currentProfile.location || '';
      if (els.settingsStrand) els.settingsStrand.value = currentProfile.strand || '';
      if (els.settingsGrade) {
        els.settingsGrade.value = currentProfile.grade_level || '';
        if (els.settingsGrade.refreshCselect) els.settingsGrade.refreshCselect();
      }
      populateSchoolOptions(!schoolsLoaded);
      updateBioCount();

      renderHero(currentProfile, currentStats || {});
      renderOverview(currentProfile);
      updateOwnerControls();

      const cached = readJSON('olongnotes_user');
      if (cached && parseInt(cached.id) === currentTargetId) {
        cached.username = currentProfile.username;
        try { localStorage.setItem('olongnotes_user', JSON.stringify(cached)); } catch (_) {}
      }
      showSettingsMessage('Profile updated.', 'success');
    } catch (err) {
      console.error('[profile] saveSettings failed:', err);
      if (err && err.status === 401) {
        if (ON.clearToken) ON.clearToken();
        showSettingsMessage('Your session expired. Please log in again.', 'error');
      } else {
        showSettingsMessage((err && err.message) || 'Could not save changes.', 'error');
      }
    } finally {
      if (els.settingsSaveBtn) els.settingsSaveBtn.disabled = false;
    }
  }

  // ---------- Settings nav & bindings ----------

  function switchSettingsPanel(name) {
    document.querySelectorAll('.settings-nav a').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.settingsNav === name);
    });
    document.querySelectorAll('.settings-content [data-settings-panel]').forEach((p) => {
      p.hidden = p.dataset.settingsPanel !== name;
    });
  }

  function bindSettingsNav() {
    document.querySelectorAll('.settings-nav a').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const name = a.dataset.settingsNav;
        switchSettingsPanel(name);
        if (name === 'profile') {
          document.querySelector('.settings-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });
  }

  function bindSettingsControls() {
    document.querySelectorAll('.settings-toggle input[data-setting]').forEach((input) => {
      input.addEventListener('change', () => saveSettingToggle(input));
    });
    document.querySelectorAll('[data-retry-settings]').forEach((btn) => {
      btn.addEventListener('click', () => loadUserSettings(true));
    });
    els.privacyExportBtn?.addEventListener('click', exportMyData);
    els.securitySignOutAllBtn?.addEventListener('click', signOutAllSessions);
    els.settingsBio?.addEventListener('input', updateBioCount);
    els.settingsForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      saveSettings();
    });
    els.securityForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      updatePassword();
    });
    els.settingsSchoolRetry?.addEventListener('click', () => loadSchools(true));
    els.settingsLogoutBtn?.addEventListener('click', logoutFromSettings);
  }

  // ---------- Logout from settings ----------

  async function logoutFromSettings() {
    if (!isOwnSettings()) return;
    const confirmed = await confirmDialog({
      title: 'Log out of OlongNotes?',
      message: 'You will need to log in again on this browser.',
      okText: 'Log Out',
      cancelText: 'Cancel',
      icon: 'logout',
    });
    if (!confirmed) return;

    const gw = window.OlongNotes && window.OlongNotes.googleAuth;
    if (gw && typeof gw.signOutGoogle === 'function') {
      await gw.signOutGoogle();
    } else {
      try { await api.post('/auth/logout', null, { auth: true }); }
      catch (_) { /* best-effort */ }
      if (ON.clearToken) ON.clearToken();
      try { localStorage.removeItem('olongnotes_user'); } catch (_) {}
      if (ON.clearSupabaseSession) ON.clearSupabaseSession();
    }
    window.location.href = 'index.html';
  }

  // ---------- Boot ----------

  async function loadAndWire(userId, honorDeepLink) {
    const ok = await loadProfile(userId);
    bindImageUploads();
    if (!ok || !profileLoaded) return;

    if (honorDeepLink) {
      const params = new URLSearchParams(window.location.search);
      const tab = params.get('tab');
      if (tab && ['overview', 'notes', 'bookmarks', 'activity', 'settings'].includes(tab)) {
        if ((tab === 'bookmarks' || tab === 'settings') && !isOwner()) activate('overview');
        else activate(tab);
      }
    }
  }

  async function boot() {
    cacheEls();
    bindModalKeyboard();

    const initCustomSelect = (window.OlongNotes?.shared?.initCustomSelect) || (() => {});
    [els.settingsSchool, els.settingsGrade].forEach((el) => el && initCustomSelect(el));

    const cached = readJSON('olongnotes_user');
    if (cached && cached.id) {
      const id = parseInt(cached.id);
      if (!Number.isNaN(id)) currentUserId = id;
    }

    // The HttpOnly session cookie is the source of truth for ownership. This
    // also covers reloads where localStorage was cleared after login.
    if (api && typeof api.get === 'function') {
      try {
        const me = await api.get('/auth/me', { auth: true });
        const authUser = me && me.user;
        if (authUser && authUser.id != null) {
          const id = parseInt(authUser.id);
          if (!Number.isNaN(id)) currentUserId = id;
          try { localStorage.setItem('olongnotes_user', JSON.stringify(authUser)); } catch (_) {}
        }
      } catch (err) {
        if (err && err.status === 401) {
          currentUserId = null;
          try { localStorage.removeItem('olongnotes_user'); } catch (_) {}
        }
      }
    }

    document.querySelectorAll('.profile-tab').forEach((tab) => {
      tab.addEventListener('click', () => activate(tab.dataset.tab));
    });
    window.addEventListener('resize', () => scrollActiveTabIntoView('auto'));

    bindSettingsNav();
    bindNotesSearch();
    bindNotesCardClick();
    bindNewNoteButton();
    els.notesLoadMore?.addEventListener('click', () => loadMyNotes(true));
    els.activityList?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-load-more-activity]');
      if (btn) loadMoreActivity(btn.getAttribute('data-load-more-activity'));
    });
    bindBookmarkListClick();
    bindCollectionsListClick();
    bindBookmarksSearch();
    bindBookmarksToggles();
    bindBookmarksRetry();
    bindCollectionCreate();
    bindCollectionModal();
    bindSettingsControls();

    els.retryBtn?.addEventListener('click', () => {
      const targetId = currentTargetId || resolveTargetId();
      if (!targetId) showEmpty();
      else loadAndWire(targetId, false);
    });

    const targetId = resolveTargetId();
    if (!targetId) {
      showEmpty();
      return;
    }
    loadAndWire(targetId, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
