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
// Sign-in uses the PKCE flow: Google sends back a one-time ?code=, and
// only this browser can trade it for a session (it holds the verifier).
// No access token or refresh token travels in the URL any more, so a
// link that carries someone else's token cannot sign this browser in.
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
  // Our own copy of the Supabase session (access + refresh token). The SDK
  // sometimes does not keep the session from the OAuth redirect, so the next
  // page load found no session and the user looked logged out. This copy is
  // what the page loads the session back from.
  const SESSION_STORAGE_KEY  = 'olongnotes_supabase_session'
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

  function saveSession(session) {
    if (!session || !session.access_token) return
    const old = readStoredSession() || {}
    try {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
        access_token:  session.access_token,
        refresh_token: session.refresh_token || old.refresh_token || '',
      }))
    } catch (_) {}
  }
  function readStoredSession() {
    try {
      const raw = localStorage.getItem(SESSION_STORAGE_KEY)
      return raw ? JSON.parse(raw) : null
    } catch (_) { return null }
  }
  function clearStoredSession() {
    try { localStorage.removeItem(SESSION_STORAGE_KEY) } catch (_) {}
  }

  // Wipes every local auth key: our token, our user copy, our session copy,
  // and the Supabase SDK session. Used when the server rejects the token, so
  // the page falls back to a clean signed-out state instead of a signed-in
  // page with no profile.
  async function clearLocalAuth() {
    clearToken()
    try { localStorage.removeItem(USER_STORAGE_KEY) } catch (_) {}
    clearStoredSession()
    const ON = window.OlongNotes || {}
    if (typeof ON.clearSupabaseSession === 'function') {
      ON.clearSupabaseSession()
    } else {
      try { localStorage.removeItem(SUPABASE_STORAGE_KEY) } catch (_) {}
    }
    if (_supabase) { try { await _supabase.auth.signOut({ scope: 'local' }) } catch (_) {} }
  }

  // script.js paints the header once, at DOMContentLoaded, before this file
  // finishes its async check. After we clear a dead login the header still
  // showed the old avatar, with no profile behind it and no Log Out button.
  // Repaint it as a guest so the Log In / Sign Up buttons come back.
  function repaintAsGuest() {
    const ON = window.OlongNotes || {}
    if (typeof ON.applyRole === 'function') {
      try { ON.applyRole('viewer') } catch (_) {}
    }
  }

  // True when the token can still be sent to the server (60 s of slack).
  function isTokenFresh(token) {
    const claims = decodeJwt(token)
    if (!claims || !claims.exp) return false
    return claims.exp * 1000 - Date.now() > 60 * 1000
  }

  // Reads the payload of a JWT without verifying it. Used only to get the
  // name and email for the header; the server still verifies the token on
  // every API call.
  function decodeJwt(token) {
    try {
      const part = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
      const padded = part + '='.repeat((4 - (part.length % 4)) % 4)
      return JSON.parse(atob(padded))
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

  // Builds a session object from the token we saved on the last visit.
  // When the access token has expired, the refresh token gets a new one.
  async function _restoreSession() {
    const saved = readStoredSession()
    if (!saved || !saved.access_token) return null

    // Use the raw stored token only when there is nothing to refresh with.
    // When a refresh token exists, let the SDK take the session: it renews
    // an old token. Checking `exp` alone kept a token that the server no
    // longer accepts, so every load failed with 401.
    if (isTokenFresh(saved.access_token) && !saved.refresh_token) {
      const claims = decodeJwt(saved.access_token) || {}
      return {
        access_token:  saved.access_token,
        refresh_token: saved.refresh_token || '',
        user: {
          id: claims.sub || null,
          email: claims.email || null,
          user_metadata: claims.user_metadata || {},
        },
      }
    }

    if (!saved.refresh_token) return null
    try {
      const { data, error } = await _supabase.auth.setSession({
        access_token: saved.access_token,
        refresh_token: saved.refresh_token,
      })
      if (!error && data && data.session) return data.session
      console.warn('[GG] refresh failed:', error && error.message)
      // Supabase refused the refresh token (revoked, or signed with an old
      // key). Drop it, or every page load retries the same dead session.
      if (error) clearStoredSession()
    } catch (err) {
      console.warn('[GG] refresh error:', err && err.message)
    }
    return null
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
      // 401 is the server saying the token is dead. Pass it up so the caller
      // can clear the login instead of keeping a broken half-signed-in page.
      if (err && err.status === 401) throw err
      return null
    }
  }

  async function _persistSession(session) {
    if (!session || !session.access_token) {
      clearToken()
      try { localStorage.removeItem(USER_STORAGE_KEY) } catch (_) {}
      clearStoredSession()
      repaintAsGuest()
      return false
    }
    setToken(session.access_token)
    saveSession(session)

    // Values from the Supabase Auth user. Used when the public.users lookup
    // gives no value for a field (or no row at all); never read before it
    // is declared — an undefined reference here threw and left the page
    // signed out even though the token was already stored.
    const fallback = normalizeUser(session.user)
    let profile = null
    let rejected = false
    try {
      profile = await fetchProfile()
    } catch (err) {
      rejected = true
    }

    if (rejected) {
      // Token refused by the server (expired, revoked, or signed with an old
      // key). Drop it. The next load shows the guest header and the Google
      // button works again; before this, the dead login stayed for ever.
      await clearLocalAuth()
      repaintAsGuest()
      return false
    }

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
            // PKCE: the redirect carries a one-time code, never a token.
            flowType:         'pkce',
            persistSession:   true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
            storage:          window.localStorage,
            storageKey:       SUPABASE_STORAGE_KEY,
          },
        })
        console.log('[GG] client created:', !!_supabase, '| auth:', !!_supabase.auth)

        // The client above has detectSessionInUrl, so it trades the ?code=
        // from the redirect for a session while it initialises (it needs the
        // verifier saved on this browser before sign-in). Nothing is read
        // out of the URL by hand here.
        const query = new URLSearchParams(window.location.search)
        const cameFromOAuth = query.has('code') || query.has('error')

        const hadTokenAtStart = !!(window.OlongNotes && window.OlongNotes.getToken && window.OlongNotes.getToken())
        let session = await _readSession()
        let restored = false
        if (!session) {
          session = await _restoreSession()
          restored = !!session
        }
        const signedIn = await _persistSession(session)
        console.log('[GG] Init complete. from OAuth:', cameFromOAuth, '| restored:', restored, '| session:', !!session, '| signed in:', signedIn)

        // On the way back from Google, the page painted its signed-out
        // header before this async init finished, and script.js reads
        // localStorage only once. Reload once so the navbar and the
        // buttons match the new session. Drop the one-time code first —
        // the session is in localStorage now, so reload will not re-prompt.
        if (cameFromOAuth && signedIn) {
          let cleared = false
          try {
            const clean = new URLSearchParams(window.location.search)
            ;['code', 'state', 'error', 'error_code', 'error_description']
              .forEach((key) => clean.delete(key))
            const qs = clean.toString()
            history.replaceState(null, '', window.location.pathname + (qs ? '?' + qs : ''))
            cleared = true
          } catch (_) { /* older browsers: leave the URL, skip the reload */ }
          // Reload only after the code is gone. A reload that keeps it would
          // run this block again and never stop.
          if (cleared) window.location.reload()
        } else if (restored && signedIn && !hadTokenAtStart) {
          // The token was in our saved session but not in the page yet, so
          // the navbar painted the guest state. Reload once; the next load
          // finds the token right away and does not reload again.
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
    clearStoredSession()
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