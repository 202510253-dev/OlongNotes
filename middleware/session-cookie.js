// ===================== SESSION COOKIE =====================
// Keeps the Google (Supabase) session in an HttpOnly cookie, so page
// scripts cannot read the access token or the refresh token.
//
// The cookie is sent back to this server on every request. The server
// reads it here; the browser JavaScript never sees its value.
//
// Cookie value: base64url JSON { access_token, refresh_token }.
// Flags: HttpOnly, SameSite=Lax, Path=/, Secure in production.
// SameSite=Lax stops another site from sending the cookie on a fetch.

const COOKIE_NAME = 'olongnotes_session'
const MAX_AGE_S = 60 * 60 * 24 * 30 // 30 days

function parseCookies(header) {
  const out = {}
  if (!header) return out
  String(header).split(';').forEach((part) => {
    const i = part.indexOf('=')
    if (i < 0) return
    const name = part.slice(0, i).trim()
    const value = part.slice(i + 1).trim()
    if (name) out[name] = value
  })
  return out
}

function readSessionCookie(req) {
  const raw = parseCookies(req.headers.cookie)[COOKIE_NAME]
  if (!raw) return null
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (!parsed || typeof parsed.access_token !== 'string' || !parsed.access_token) return null
    return {
      access_token: parsed.access_token,
      refresh_token: typeof parsed.refresh_token === 'string' ? parsed.refresh_token : '',
    }
  } catch (_) {
    return null
  }
}

function cookieAttrs(req, maxAge) {
  const parts = ['Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`]
  if (req.secure || process.env.NODE_ENV === 'production') parts.push('Secure')
  return parts.join('; ')
}

function setSessionCookie(req, res, session) {
  if (!session || !session.access_token) return
  const value = Buffer.from(JSON.stringify({
    access_token: session.access_token,
    refresh_token: session.refresh_token || '',
  })).toString('base64url')
  res.append('Set-Cookie', `${COOKIE_NAME}=${value}; ${cookieAttrs(req, MAX_AGE_S)}`)
}

function clearSessionCookie(req, res) {
  res.append('Set-Cookie', `${COOKIE_NAME}=; ${cookieAttrs(req, 0)}`)
}

// Token for this request: the Bearer header (old clients) first, then
// the session cookie. Returns null when neither has a token.
function getRequestToken(req) {
  const header = req.headers.authorization || ''
  if (header.startsWith('Bearer ')) {
    const token = header.slice(7).trim()
    if (token) return token
  }
  const cookie = readSessionCookie(req)
  return cookie ? cookie.access_token : null
}

module.exports = {
  readSessionCookie,
  setSessionCookie,
  clearSessionCookie,
  getRequestToken,
}
