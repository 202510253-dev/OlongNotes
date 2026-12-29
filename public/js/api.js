// ===================== SHARED API WRAPPER =====================
// Single source of truth for talking to the backend.
// Every page that needs to fetch /api/* goes through apiFetch().
//
// Session: the server keeps the tokens in an HttpOnly cookie. Page
// scripts cannot read them, and no token is stored in localStorage.
// localStorage holds only a signed-in marker ('olongnotes_signed_in')
// so the page knows the user is signed in.
// Base URL: '/api' (relative — same origin as the frontend, so no CORS).
//
// Usage:
//   const notes = await window.OlongNotes.api.get('/notes?limit=4');
//   const note  = await window.OlongNotes.api.get('/notes/123');
//   await window.OlongNotes.api.post('/notes/123/like', null, { auth: true });
//   await window.OlongNotes.api.post('/notes', formData, { auth: true });
//
// Errors: throws ApiError with { status, message, raw }.
// A 401 on a normal API call is handled here: one cookie refresh, then one
// retry. The login state is cleared only when the refresh is rejected.
//   try { await api.get(...) } catch (e) {
//     showInlineError(e.message);
//   }
//
// Helpers also exposed:
//   window.OlongNotes.getToken() / setToken(t) / clearToken()
//   window.OlongNotes.escapeHtml(str)  -- use this everywhere user/DB
//                                          data hits innerHTML

(function () {
  'use strict';

  const SIGNED_IN_KEY = 'olongnotes_signed_in';
  // Old keys from the version that kept tokens in localStorage.
  const LEGACY_KEYS = ['olongnotes_token', 'olongnotes_supabase_session'];
  const BASE = '/api';
  // Key prefix the Supabase SDK uses for its stored session on this page.
  const SUPABASE_KEY_PREFIX = 'sb-' + (location.hostname || 'localhost') + '-auth-token';

  // ---------- Session helpers ----------
  // getToken() returns a marker, not a token. Callers use it only to
  // ask "is a user signed in?". The real token stays in the cookie.
  function getToken() {
    try { return localStorage.getItem(SIGNED_IN_KEY) ? 'session' : null; }
    catch (_) { return null; }
  }

  // The server sets the cookie on /auth/login. Here we only mark the
  // page as signed in. The token argument is ignored and never stored.
  function setToken(token) {
    try {
      if (token) localStorage.setItem(SIGNED_IN_KEY, '1');
      else clearToken();
    } catch (_) { /* private mode / quota — non-fatal */ }
  }

  function clearToken() {
    try {
      localStorage.removeItem(SIGNED_IN_KEY);
      LEGACY_KEYS.forEach((key) => localStorage.removeItem(key));
    } catch (_) { /* non-fatal */ }
  }

  // Removes any Supabase SDK keys (old stored session, PKCE code verifier)
  // from localStorage.
  function clearSupabaseSession() {
    try {
      const doomed = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.indexOf(SUPABASE_KEY_PREFIX) === 0) doomed.push(key);
      }
      doomed.forEach((key) => localStorage.removeItem(key));
    } catch (_) { /* non-fatal */ }
  }

  // ---------- Expired session handling ----------
  // Auth endpoints that answer 401 for reasons other than a dead session
  // (no cookie yet, bad login, logout). A 401 from these must NOT clear the
  // page login state. change-password is not exempt: a wrong current
  // password returns 403, so a 401 there means an expired access token.
  const AUTH_401_EXEMPT = /^\/auth\/(refresh|session|login|register|logout|signout-all)(\/|$|\?)/;

  // Clears the page login state after the server rejects the session.
  // Drops the marker, cached user, leftover SDK keys, then repaints the
  // header as a guest so the Log In / Sign Up buttons come back.
  function clearSignedInState() {
    clearToken();
    try { localStorage.removeItem('olongnotes_user'); } catch (_) {}
    clearSupabaseSession();
    const ON = window.OlongNotes || {};
    if (typeof ON.applyRole === 'function') {
      try { ON.applyRole('viewer'); } catch (_) {}
    } else {
      try {
        window.dispatchEvent(new CustomEvent('olongnotes:auth-changed', { detail: { role: 'viewer' } }));
      } catch (_) {}
    }
  }

  // One shared refresh at a time. Refresh tokens rotate, so two parallel
  // refreshes could make the second one fail and log the user out.
  let refreshInFlight = null;
  function refreshCookieSession() {
    if (!refreshInFlight) {
      refreshInFlight = apiFetch('/auth/refresh', { method: 'POST', body: null })
        .then(
          () => ({ ok: true, rejected: false }),
          (err) => ({ ok: false, rejected: !!err && err.status === 401 })
        )
        .finally(() => { refreshInFlight = null; });
    }
    return refreshInFlight;
  }

  // ---------- Error class ----------
  class ApiError extends Error {
    constructor(status, message, raw) {
      super(message || `Request failed (${status})`);
      this.name = 'ApiError';
      this.status = status;
      this.raw = raw;
    }
  }

  // ---------- Core fetch ----------
  async function apiFetch(path, options = {}, _retried = false) {
    const { method = 'GET', body = null, auth = false, isForm = false } = options;

    const headers = {};
    if (!isForm && body !== null) {
      headers['Content-Type'] = 'application/json';
    }

    let payload = body;
    if (body !== null && !isForm && typeof body !== 'string') {
      payload = JSON.stringify(body);
    }

    let res;
    try {
      res = await fetch(BASE + path, {
        method,
        headers,
        body: payload,
        credentials: 'same-origin',
      });
    } catch (networkErr) {
      // fetch() only rejects on network errors / CORS / abort.
      throw new ApiError(0, 'Network error — please check your connection.', null);
    }

    // 204 No Content (or any empty body) — return null safely.
    const text = await res.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); }
      catch (_) { data = { raw: text }; }
    }

    if (!res.ok) {
      // A 401 on a normal API call can mean the access token expired.
      // Try one cookie refresh and repeat the call. Only a real 401 from
      // the server clears the page login state; a 5xx or network error
      // during refresh keeps the cached login.
      if (res.status === 401 && !AUTH_401_EXEMPT.test(path)) {
        if (!_retried && getToken()) {
          const r = await refreshCookieSession();
          if (r.ok) return apiFetch(path, options, true);
          if (r.rejected) clearSignedInState();
        } else if (_retried) {
          clearSignedInState();
        }
      }
      const message =
        (data && (data.error || data.message)) ||
        `Request failed (${res.status})`;
      throw new ApiError(res.status, message, data);
    }

    return data;
  }

// ---------- Convenience methods ----------
  const get  = (path, opts = {}) => apiFetch(path, { ...opts, method: 'GET' });
  const post = (path, body = null, opts = {}) => apiFetch(path, { ...opts, method: 'POST', body });
  const del  = (path, opts = {}) => apiFetch(path, { ...opts, method: 'DELETE', body: null });
  const patch = (path, body = null, opts = {}) => apiFetch(path, { ...opts, method: 'PATCH', body });

  /**
   * Upload helper — wraps apiFetch for multipart/form-data.
   * Pass a FormData instance; auth: true is required for POST /api/notes.
   */
  function upload(path, formData, opts = {}) {
    return apiFetch(path, { ...opts, method: 'POST', body: formData, isForm: true });
  }

  // ---------- escapeHtml (lifted from browse-community.js:765) ----------
  // Used everywhere user/DB data hits innerHTML. Plain text fields should
  // use textContent instead — this is only for mixed HTML strings.
  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ---------- Expose on window.OlongNotes ----------
  // Merge with whatever already lives there (e.g. notes-data.js puts
  // subjectLabels and notes on the same namespace).
  window.OlongNotes = window.OlongNotes || {};
window.OlongNotes.api = { get, post, patch, delete: del, upload };
  window.OlongNotes.apiFetch = apiFetch;       // raw, for unusual cases
  window.OlongNotes.ApiError = ApiError;
  window.OlongNotes.getToken = getToken;
  window.OlongNotes.setToken = setToken;
  window.OlongNotes.clearToken = clearToken;
  window.OlongNotes.clearSupabaseSession = clearSupabaseSession;
  window.OlongNotes.refreshSession = refreshCookieSession;
  window.OlongNotes.escapeHtml = escapeHtml;
})();
