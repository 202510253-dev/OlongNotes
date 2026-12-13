// ===================== GOOGLE SIGN-IN GATEWAY =====================
// Bridges Google Identity → Supabase Auth → OlongNotes localStorage.
//
// How it works:
//   1. index.html / about.html load the Supabase JS SDK via <script>
//      BEFORE this file, so window.supabase.createClient is available.
//   2. This file exposes signInWithGoogle() on window.OlongNotes.
//   3. script.js wires the Google button click → signInWithGoogle().
//   4. After the OAuth redirect back, initGoogleAuth() (auto-called on
//      every page load) exchanges the auth code for a session and
//      stores it in olongnotes_token / olongnotes_user.
//
// Dependencies (load order in HTML):
//   1. api.js            — window.OlongNotes.api / setToken / clearToken
//   2. supabase.min.js   — window.supabase.createClient
//   3. auth-gateway.js   — this file
//
// Security:
//   The Supabase anon key is fetched from GET /api/config and is safe
//   to use client-side — it's the same key api.js sends on every
//   request. RLS governs what it can do. The service-role key is
//   never exposed.

;(function () {
  'use strict'

  const SUPABASE_STORAGE_KEY = 'sb-' + (location.hostname || 'localhost') + '-auth-token'
  const USER_STORAGE_KEY     = 'olongnotes_user'
  const TOKEN_KEY            = 'olongnotes_token'

  let _supabase    = null    // Supabase client (created once)
  let _initialising = null   // dedup guard — prevents double init

  // ---- Helpers ----

  function setToken(token) {
    try { localStorage.setItem(TOKEN_KEY, token || '') } catch (_) {}
  }
  function clearToken() {
    try { localStorage.removeItem(TOKEN_KEY) } catch (_) {}
  }
  function writeUser(user) {
    try { localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user)) } catch (_) {}
  }
  function readStoredUser() {
    try {
      const raw = localStorage.getItem(USER_STORAGE_KEY)
      return raw ? JSON.parse(raw) : null
    } catch (_) { return null }
  }

  function normalizeUser(supaUser) {
    if (!supaUser) return null
    const meta = supaUser.user_metadata || {}
    return {
      id:        null,
      auth_id:   supaUser.id,
      username:  meta.full_name || meta.name || (supaUser.email || '').split('@')[0] || 'user',
      role:      meta.role || 'viewer',
      school_id: null,
    }
  }

  async function _readSession() {
    if (!_supabase) return null
    try {
      const { data: { session } } = await _supabase.auth.getSession()
      return session || null
    } catch (_) { return null }
  }

  // Google sign-in gives us the Supabase Auth user only: the real bigint
  // id (used by notes.user_id for uploads) and the real role live in the
  // public.users row. Ask the server for that row and cache it.
  async function fetchProfile() {
    const ON = window.OlongNotes || {}
    if (!ON.api || !ON.getToken || !ON.getToken()) return null
    try {
      const data = await ON.api.get('/auth/me', { auth: true })
      return (data && data.user) || null
    } catch (err) {
      console.warn('[GG] profile fetch failed:', err && err.message)
      return null
    }
  }

  async function _persistSession(session) {
    if (!session || !session.access_token) {
      clearToken()
      try { localStorage.removeItem(USER_STORAGE_KEY) } catch (_) {}
      return false
    }
    setToken(session.access_token)

    // Values from the Supabase Auth user. Used when the public.users lookup
    // gives no value for a field (or no row at all); never read before it
    // is declared — an undefined reference here threw and left the page
    // signed out even though the token was already stored.
    const fallback = normalizeUser(session.user)
    const profile = await fetchProfile()

    if (!profile) {
      // The server lookup failed (network error, 5xx, slow reply). Do not
      // overwrite a good cached user with id:null and role 'viewer' — that
      // would hide the upload button and lose the real user id. Keep the
      // stored user when it belongs to this same Supabase auth user. The
      // token is stored, so the next page load tries the lookup again.
      const stored = readStoredUser()
      const authId = session.user && session.user.id
      if (stored && (!stored.auth_id || !authId || stored.auth_id === authId)) {
        return true
      }
      writeUser(fallback)
      return true
    }

    writeUser({
      id:        profile.id || null,
      auth_id:   profile.auth_id || fallback.auth_id,
      username:  profile.username || fallback.username,
      role:      profile.role || fallback.role,
      school_id: profile.school_id || null,
    })
    return true
  }

  // ---- Init ----

  async function initGoogleAuth() {
    if (_initialising) return _initialising

    _initialising = (async () => {
      try {
        console.log('[GG] Step 1 — SDK check...')
        const sb = window.supabase
        console.log('[GG] window.supabase:', typeof sb, '| createClient:', typeof (sb && sb.createClient))
        if (!sb || typeof sb.createClient !== 'function') {
          throw new Error('Supabase JS SDK not loaded.')
        }

        console.log('[GG] Step 2 — fetch /api/config...')
        const cfgRes = await fetch('/api/config')
        console.log('[GG] /api/config status:', cfgRes.status)
        if (!cfgRes.ok) throw new Error('Config HTTP ' + cfgRes.status)
        const cfg = await cfgRes.json()
        console.log('[GG] config keys:', Object.keys(cfg).join(', '))
        if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) throw new Error('Config incomplete.')

        console.log('[GG] Step 3 — createClient...')
        _supabase = sb.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
          auth: {
            persistSession:   true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
            storage:          window.localStorage,
            storageKey:       SUPABASE_STORAGE_KEY,
          },
        })
        console.log('[GG] client created:', !!_supabase, '| auth:', !!_supabase.auth)

        // The client above uses detectSessionInUrl, so it reads the auth
        // code in the URL by itself and reports any failure on the session.
        // Do not call exchangeCodeForSession(location.href): that form is
        // deprecated and wrapping it in an empty catch hid real errors.
        const cameFromOAuth = /(^|[#&])access_token=/.test(window.location.hash)
        const session = await _readSession()
        const signedIn = await _persistSession(session)
        console.log('[GG] Init complete. session:', !!session)

        // On the way back from Google, the page painted its signed-out
        // header before this async init finished, and script.js reads
        // localStorage only once. Reload once so the navbar and the
        // buttons match the new session. Drop the token hash first — the
        // session is in localStorage now, so reload will not re-prompt.
        if (cameFromOAuth && signedIn) {
          try {
            history.replaceState(null, '', window.location.pathname + window.location.search)
          } catch (_) { /* older browsers: reload keeps the hash */ }
          window.location.reload()
        }
        return true
      } catch (err) {
        console.error('[GG] INIT FAILED:', err && err.message, err)
        _initialising = null
        return false
      }
    })()

    return _initialising
  }

  // ---- Public: sign in / sign out ----

  async function signInWithGoogle() {
    if (!_supabase) throw new Error('Google auth not ready — please refresh.')
    const { error } = await _supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin + window.location.pathname,
        queryParams: { prompt: 'select_account' },
      },
    })
    if (error) throw new Error(error.message || 'Google sign-in failed.')
  }

  async function signOutGoogle() {
    // 1. Revoke this session on the server. The API uses the token from
    //    localStorage, so this must run before any local key is cleared.
    try {
      const ON = window.OlongNotes || {}
      if (ON.api && ON.getToken && ON.getToken()) {
        await ON.api.post('/auth/logout', null, { auth: true })
      }
    } catch (_) { /* best-effort: clear local state anyway */ }

    // 2. End the session in this Supabase client (when the SDK is loaded
    //    on this page). Signing out here also stops the token refresh.
    // 'local' ends only this browser's session. 'global' would sign the
    // user out on every device, which is not what the Log Out button means.
    if (_supabase) { try { await _supabase.auth.signOut({ scope: 'local' }) } catch (_) {} }

    // 3. Clear local state, including the stored Supabase session. Step 3
    //    is what stops initGoogleAuth() from restoring the login on the
    //    next page load.
    clearToken()
    try { localStorage.removeItem(USER_STORAGE_KEY) } catch (_) {}
    const ON = window.OlongNotes || {}
    if (typeof ON.clearSupabaseSession === 'function') {
      ON.clearSupabaseSession()
    } else {
      try { localStorage.removeItem(SUPABASE_STORAGE_KEY) } catch (_) {}
    }
  }

  // ---- Expose + auto-init ----

  window.OlongNotes = window.OlongNotes || {}
  window.OlongNotes.googleAuth = {
    initGoogleAuth,
    signInWithGoogle,
    signOutGoogle,
  }

  // After an OAuth redirect, the browser lands back with a code in the
  // URL — exchange it for a session on every page load.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initGoogleAuth())
  } else {
    initGoogleAuth()
  }
})();