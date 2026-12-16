// ===================== GOOGLE SIGN-IN GATEWAY =====================
// Bridges Google Identity -> Supabase Auth -> OlongNotes session cookie.
//
// The access token and the refresh token stay in an HttpOnly cookie set
// by the server. Page scripts cannot read them, and nothing writes them
// to localStorage. localStorage holds only the cached user
// ('olongnotes_user') and a signed-in marker ('olongnotes_signed_in').
//
// How it works:
//   1. index.html / about.html load api.js, the Supabase JS SDK, and
//      this file (in that order).
//   2. signInWithGoogle() starts the PKCE redirect to Google. Google
//      sends back a one-time ?code=; only this browser holds the
//      verifier that can trade it for a session.
//   3. On return, the SDK trades the code for a session in memory. This
//      file sends the two tokens once to POST /api/auth/session. The
//      server checks them and sets the HttpOnly cookie. The tokens are
//      not saved in the page.
//   4. On every later page load, the login comes from GET /api/auth/me
//      (the browser sends the cookie). An expired access token is
//      renewed with POST /api/auth/refresh, then /auth/me is tried again.
//   5. Log out calls POST /api/auth/logout (the server clears the
//      cookie) and clears the local marker and cached user.

;(function () {
  'use strict'

  const SUPABASE_STORAGE_KEY = 'sb-' + (location.hostname || 'localhost') + '-auth-token'
  const USER_STORAGE_KEY     = 'olongnotes_user'
  // Old localStorage keys from the token-in-localStorage version. Read
  // once to move an existing login into the cookie, then removed.
  const LEGACY_SESSION_KEY   = 'olongnotes_supabase_session'
  const LEGACY_TOKEN_KEY     = 'olongnotes_token'

  let _supabase     = null    // Supabase client (created once)
  let _initialising = null    // dedup guard — prevents double init

  // ---- Helpers ----

  function writeUser(user) {
    try { localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user)) } catch (_) {}
  }
  function readStoredUser() {
    try {
      const raw = localStorage.getItem(USER_STORAGE_KEY)
      return raw ? JSON.parse(raw) : null
    } catch (_) { return null }
  }

  // Wipes local auth state: signed-in marker, cached user, old token
  // keys, leftover Supabase SDK keys, and the in-memory SDK session.
  async function clearLocalAuth() {
    const ON = window.OlongNotes || {}
    if (typeof ON.clearToken === 'function') ON.clearToken()
    try { localStorage.removeItem(LEGACY_TOKEN_KEY) } catch (_) {}
    try { localStorage.removeItem(USER_STORAGE_KEY) } catch (_) {}
    try { localStorage.removeItem(LEGACY_SESSION_KEY) } catch (_) {}
    if (typeof ON.clearSupabaseSession === 'function') {
      ON.clearSupabaseSession()
    } else {
      try { localStorage.removeItem(SUPABASE_STORAGE_KEY) } catch (_) {}
    }
    if (_supabase) { try { await _supabase.auth.signOut({ scope: 'local' }) } catch (_) {} }
  }

  // script.js paints the header once, at DOMContentLoaded, before this
  // file finishes its async check. After a dead login is cleared the
  // header still showed the old avatar. Repaint it as a guest so the
  // Log In / Sign Up buttons come back.
  function repaintAsGuest() {
    const ON = window.OlongNotes || {}
    if (typeof ON.applyRole === 'function') {
      try { ON.applyRole('viewer') } catch (_) {}
    }
  }

  // Values from the Supabase Auth user. Used when the public.users
  // lookup gives no value for a field, or when it cannot run.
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

  // ---- Server session calls ----

  // Sends the tokens to the server once. The server checks the access
  // token and sets the HttpOnly cookie. Returns true when stored.
  async function postSession(accessToken, refreshToken) {
    const ON = window.OlongNotes || {}
    if (!ON.api) return false
    try {
      await ON.api.post('/auth/session', {
        access_token: accessToken,
        refresh_token: refreshToken || '',
      })
      return true
    } catch (err) {
      console.warn('[GG] session store failed:', err && err.message)
      return false
    }
  }

  // Asks the server to renew the cookie session with its refresh token.
  async function refreshSession() {
    const ON = window.OlongNotes || {}
    if (!ON.api) return false
    try {
      await ON.api.post('/auth/refresh')
      return true
    } catch (err) {
      console.warn('[GG] refresh failed:', err && err.message)
      return false
    }
  }

  // Google sign-in gives us the Supabase Auth user only: the real bigint
  // id (used by notes.user_id for uploads) and the real role live in the
  // public.users row. Ask the server for that row and cache it.
  // The cookie carries the session, so no token is passed here.
  async function fetchProfile() {
    const ON = window.OlongNotes || {}
    if (!ON.api) return null
    try {
      const data = await ON.api.get('/auth/me', { auth: true })
      return (data && data.user) || null
    } catch (err) {
      // 401 is the server saying the session is dead. Pass it up.
      if (err && err.status === 401) throw err
      console.warn('[GG] profile fetch failed:', err && err.message)
      return null
    }
  }

  // Loads the profile from /auth/me and caches it. On 401, renews the
  // cookie with /auth/refresh once and tries again. Returns true when
  // the page has a usable signed-in user.
  async function loadProfile(fallback, allowRefresh) {
    let profile = null
    let rejected = false
    try {
      profile = await fetchProfile()
    } catch (err) {
      rejected = true
    }

    if (rejected && allowRefresh) {
      const refreshed = await refreshSession()
      if (refreshed) {
        try {
          profile = await fetchProfile()
          rejected = false
        } catch (err) {
          rejected = true
        }
      }
    }

    if (rejected) return false

    if (!profile) {
      // Network error or 5xx: keep a good cached user. The cookie stays,
      // so the next page load tries the lookup again.
      if (readStoredUser()) return true
      if (fallback) { writeUser(fallback); return true }
      return false
    }

    writeUser({
      id:        profile.id || null,
      auth_id:   profile.auth_id || (fallback && fallback.auth_id) || null,
      username:  profile.username || (fallback && fallback.username) || 'user',
      role:      profile.role || (fallback && fallback.role) || 'viewer',
      school_id: profile.school_id || null,
    })
    return true
  }

  // Moves a login saved by the old version (tokens in localStorage) into
  // the HttpOnly cookie, then deletes the old keys. Returns true when a
  // saved session was moved into the cookie.
  async function migrateLegacySession() {
    let saved = null
    try {
      const raw = localStorage.getItem(LEGACY_SESSION_KEY)
      saved = raw ? JSON.parse(raw) : null
    } catch (_) { saved = null }

    let migrated = false
    if (saved && saved.access_token) {
      migrated = await postSession(saved.access_token, saved.refresh_token)
    }
    try { localStorage.removeItem(LEGACY_SESSION_KEY) } catch (_) {}
    try { localStorage.removeItem(LEGACY_TOKEN_KEY) } catch (_) {}
    return migrated
  }

  // ---- Init ----

  async function initGoogleAuth() {
    if (_initialising) return _initialising

    _initialising = (async () => {
      try {
        console.log('[GG] Step 1 — SDK check...')
        const sb = window.supabase
        if (!sb || typeof sb.createClient !== 'function') {
          throw new Error('Supabase JS SDK not loaded.')
        }

        console.log('[GG] Step 2 — fetch /api/config...')
        const cfgRes = await fetch('/api/config')
        if (!cfgRes.ok) throw new Error('Config HTTP ' + cfgRes.status)
        const cfg = await cfgRes.json()
        if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) throw new Error('Config incomplete.')

        console.log('[GG] Step 3 — createClient...')
        _supabase = sb.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
          auth: {
            // PKCE: the redirect carries a one-time code, never a token.
            flowType:           'pkce',
            // The session stays in memory only, long enough to send the
            // tokens to POST /api/auth/session. The server keeps them in
            // the HttpOnly cookie; nothing is saved here.
            persistSession:     false,
            autoRefreshToken:   false,
            detectSessionInUrl: true,
            // The PKCE code verifier must survive the redirect to Google.
            storage:            window.localStorage,
            storageKey:         SUPABASE_STORAGE_KEY,
          },
        })

        const ON = window.OlongNotes || {}
        const query = new URLSearchParams(window.location.search)
        const cameFromOAuth = query.has('code') || query.has('error')
        const hadTokenAtStart = !!(ON.getToken && ON.getToken())
        let restored = false
        let signedIn = false

        if (cameFromOAuth) {
          // The auth middleware exchanges the ?code= while the SDK
          // initialises. Ask for the session (in memory only).
          let session = null
          try {
            const { data } = await _supabase.auth.getSession()
            session = (data && data.session) || null
          } catch (err) {
            console.warn('[GG] code exchange error:', err && err.message)
          }

          if (session && session.access_token) {
            const stored = await postSession(session.access_token, session.refresh_token)
            if (stored) {
              if (typeof ON.setToken === 'function') ON.setToken('cookie')
              signedIn = await loadProfile(normalizeUser(session.user), false)
              if (!signedIn) {
                await clearLocalAuth()
                repaintAsGuest()
              }
            } else {
              await clearLocalAuth()
              repaintAsGuest()
            }
          }

          // The one-time code is used. Drop the PKCE verifier, any old
          // SDK keys and the old localStorage token keys.
          if (typeof ON.clearSupabaseSession === 'function') ON.clearSupabaseSession()
          await migrateLegacySession()
        } else {
          // Normal page load: the cookie is the session.
          restored = await migrateLegacySession()
          // Only try a refresh when this browser had a session before.
          signedIn = await loadProfile(null, hadTokenAtStart)
          if (signedIn) {
            if (typeof ON.setToken === 'function') ON.setToken('cookie')
          } else {
            await clearLocalAuth()
            repaintAsGuest()
          }
        }

        console.log('[GG] Init complete. from OAuth:', cameFromOAuth, '| restored:', restored, '| session:', signedIn, '| signed in:', signedIn)

        // On the way back from Google, the page painted its signed-out
        // header before this async init finished, and script.js reads the
        // stored state only once. Reload once so the navbar and the
        // buttons match the new session. Drop the one-time code first.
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
          if (cleared) {
            window.location.reload()
          } else if (typeof ON.applyRole === 'function') {
            ON.applyRole('user')
          }
        } else if (signedIn && !hadTokenAtStart) {
          // The session is in the cookie but the page painted the guest
          // state. Reload once; the next load sees the marker at once.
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
    const ON = window.OlongNotes || {}

    // 1. End the session on the server. The browser sends the cookie;
    //    the server revokes the token and clears the cookie.
    if (ON.api) {
      try { await ON.api.post('/auth/logout', null, { auth: true }) } catch (_) {}
    }

    // 2. End the session in the in-memory SDK client (when loaded on this
    //    page). 'local' ends only this browser's session.
    if (_supabase) { try { await _supabase.auth.signOut({ scope: 'local' }) } catch (_) {} }

    // 3. Clear the marker, cached user and any leftover keys.
    await clearLocalAuth()
  }

  // ---- Expose + auto-init ----

  window.OlongNotes = window.OlongNotes || {}
  window.OlongNotes.googleAuth = {
    initGoogleAuth,
    signInWithGoogle,
    signOutGoogle,
  }

  // On every page load, check the cookie session and handle the OAuth
  // redirect when the browser lands back with a code in the URL.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initGoogleAuth())
  } else {
    initGoogleAuth()
  }
})();
