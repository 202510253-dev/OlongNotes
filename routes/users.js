// ===================== USERS =====================
// Profile page endpoints (Phase 6 cut 1).
//
// Surface area:
//   GET    /api/users/:id               (public)        Profile header + bio.
//   GET    /api/users/:id/notes         (public)        Notes this user published.
//   GET    /api/users/:id/questions     (public)        Questions asked by this user.
//   GET    /api/users/:id/answers       (public)        Answers this user wrote.
//   GET    /api/users/:id/stats         (public)        Hero stat counters.
//   PATCH  /api/users/:id               (auth, owner)   Edit own profile fields.
//
// All reads use the anon PostgREST client (`supabase`) and rely on the
// existing RLS policies. users.* is publicly readable; only the row
// owner (or an admin) can PATCH it.
//
// Deferred to later cuts:
//   GET /api/users/:id/bookmarks        — Phase 6.2
//   GET /api/users/:id/activity        — Phase 6.3 (use /api/activities)

const express = require('express')
const router = express.Router()
const { supabase, supabaseAdmin } = require('../supabase')
const auth = require('../middleware/auth')
const { getRequestToken } = require('../middleware/session-cookie')
const multer = require('multer')
const { randomUUID } = require('crypto')

// ---------- Constants ----------
const PROFILE_SELECT =
  'id, user_name, role, bio, avatar_url, banner_url, location, strand, school_id, ' +
  'grade_level, created_at, verified_at, account_status, email'

const NOTE_SELECT =
  'id, title, subject_id, grade_level, created_at, updated_at, ' +
  'download_count, view_count, likes_count, bookmarks_count, ' +
  'file_type, annotation, subjects ( subject_name ), schools ( school_name )'

const QUESTION_SELECT =
  'id, title, body, status, created_at, likes_count, answers_count, ' +
  'grade_level, subjects ( subject_name )'

const ANSWER_SELECT =
  'id, question_id, content, created_at, likes_count, is_accepted, ' +
  'questions!inner ( id, title, subjects ( subject_name ), archived_at )'

const ALLOWED_GRADE_LEVELS = new Set([
  'Grade 7', 'Grade 8', 'Grade 9', 'Grade 10',
  'Grade 11', 'Grade 12', 'College',
])

// ---------- User settings (Privacy / Notifications) ----------
// These live as boolean columns on the `users` row, added by a one-time
// migration (see the SQL tip in the routes/users.js notes / final summary).
// Every read here is guarded so a missing column (pre-migration) degrades
// to these defaults instead of breaking the profile page.
const DEFAULT_USER_SETTINGS = {
  is_private: false,
  show_email: false,
  show_school_grade: true,
  show_activity: true,
  allow_downloads: true,
  notify_answers: true,
  notify_accepted: true,
  notify_likes: true,
  notify_followers: true,
  notify_email: true,
  notify_digest: false,
}

const SETTINGS_COLUMNS = Object.keys(DEFAULT_USER_SETTINGS)

// Reads a user's settings, always returning a complete settings object.
// Uses the service-role client scoped to the userId (never leaks other
// rows). Returns { ok, settings, error } — settings is always the full
// defaults-overlaid shape; error is non-null if the read failed (most
// likely the migration columns don't exist yet).
async function fetchUserSettings(userId) {
  const fallback = { ok: false, settings: { ...DEFAULT_USER_SETTINGS }, error: null }
  try {
    const { data, error } = await supabaseAdmin
      .from('users')
      .select(SETTINGS_COLUMNS.join(', '))
      .eq('id', userId)
      .maybeSingle()
    if (error) return { ...fallback, error }
    const settings = { ...DEFAULT_USER_SETTINGS }
    for (const key of SETTINGS_COLUMNS) {
      if (data && typeof data[key] === 'boolean') settings[key] = data[key]
    }
    return { ok: true, settings, error: null }
  } catch (err) {
    return { ...fallback, error: err }
  }
}

// Returns the caller's users row ({ id, role }) when the request carries
// a valid Bearer token, or null for anonymous callers / bad tokens.
// The public profile routes are open, so this is an OPTIONAL check: it
// lets the owner and admins see a private profile.
async function getViewer(req) {
  const token = getRequestToken(req)
  if (!token) return null

  try {
    const { data: { user: authUser }, error } = await supabase.auth.getUser(token)
    if (error || !authUser) return null

    const { data: row, error: rowError } = await supabaseAdmin
      .from('users')
      .select('id, role')
      .eq('auth_id', authUser.id)
      .maybeSingle()
    if (rowError || !row) return null

    return row
  } catch (_) {
    return null
  }
}

// A private profile is hidden from everyone except its owner and admins.
// Missing settings (pre-migration) fall back to is_private: false, so
// this never hides content by accident.
function isHiddenFrom(viewer, userId, settings) {
  if (!settings || !settings.is_private) return false
  return !(viewer && (viewer.id === userId || viewer.role === 'admin'))
}

const PAGE_LIMIT_DEFAULT = 50
const PAGE_LIMIT_MAX = 100

const NOTE_STATUS_PUBLISHED = 'published'

function isOwnerOrAdmin(viewer, userId) {
  return Boolean(viewer && (viewer.id === userId || viewer.role === 'admin'))
}

function clampLimit(raw, fallback = PAGE_LIMIT_DEFAULT) {
  const n = parseInt(raw)
  if (Number.isNaN(n) || n <= 0) return fallback
  return Math.min(n, PAGE_LIMIT_MAX)
}

function clampOffset(raw) {
  const n = parseInt(raw)
  if (Number.isNaN(n) || n < 0) return 0
  return n
}

function paginationMeta(total, limit, offset) {
  const safeTotal = typeof total === 'number' ? total : 0
  return {
    total: safeTotal,
    limit,
    offset,
    has_more: offset + limit < safeTotal,
  }
}

// Profiles never send notification preferences to visitors. Only the
// visibility flags the profile UI needs are exposed.
function publicSettings(settings) {
  const s = settings || DEFAULT_USER_SETTINGS
  return {
    is_private: !!s.is_private,
    show_email: !!s.show_email,
    show_school_grade: !!s.show_school_grade,
    show_activity: !!s.show_activity,
    allow_downloads: !!s.allow_downloads,
  }
}

// Builds the exact same profile shape for GET /:id, PATCH /:id, and image
// upload responses. The owner and admins get real school/grade values and
// the full settings object; visitors get redacted values and only the
// visibility flags.
function shapeProfile(row, schoolRow, settings, viewer, userId) {
  const profile = pickProfile(row, schoolRow)
  if (!profile) return null
  profile.joined_label = joinedLabel(row.created_at)
  const privileged = isOwnerOrAdmin(viewer, userId)
  const s = settings || DEFAULT_USER_SETTINGS
  // Owner/admin always get their own email; visitors only when the owner
  // chose show_email.
  if (s.show_email || privileged) profile.email = row.email || null
  if (!s.show_school_grade && !privileged) {
    profile.school_id = null
    profile.school_name = null
    profile.strand = null
    profile.grade_level = null
  }
  profile.settings = privileged ? { ...s } : publicSettings(s)
  return profile
}

// ---------- Helpers ----------

// Maps a raw `users` row (+ optional joined schools row) into the
// shape the frontend expects. Empty strings coalesce to null so the
// UI never has to render undefined. Verified schema 2026-08-07:
//
//   users: id (bigint), user_name, role, bio, avatar_url, banner_url,
//          location, strand, school_id, grade_level, created_at,
//          verified_at, account_status, auth_id
function pickProfile(row, schoolRow) {
  if (!row) return null
  return {
    id: row.id,
    username: row.user_name || null,
    role: row.role || 'user',
    bio: row.bio || null,
    avatar_url: row.avatar_url || null,
    banner_url: row.banner_url || null,
    location: row.location || null,
    strand: row.strand || null,
    school_id: row.school_id || null,
    school_name: (schoolRow && schoolRow.school_name) || null,
    grade_level: row.grade_level || null,
    created_at: row.created_at || null,
    verified_at: row.verified_at || null,
    account_status: row.account_status || null,
  }
}

// Resolves a public.users bigint id from the URL. Returns the parsed
// integer, or null if the path param is missing/non-numeric/non-positive.
// Centralized so every route below uses the same validation.
function parseIdParam(raw) {
  const id = parseInt(raw)
  if (!id || Number.isNaN(id) || id <= 0) return null
  return id
}

// ---------------------------------------------------------------------------
// Profile image upload (avatar / banner) helpers
// ---------------------------------------------------------------------------
// These endpoints reuse the EXISTING Supabase Storage bucket (`olongnotes`)
// with a distinct path prefix per image type — `avatars/{userId}/...` and
// `banners/{userId}/...` — rather than creating a second bucket. The bucket
// is public and the CSP already whitelists `*.supabase.co` for imgSrc
// (server.js), so the resulting public URLs render directly in <img>.
//
// The allowed-MIME list here is intentionally separate from the notes
// uploader (routes/notes.js): profile images accept jpg/jpeg/png/webp only,
// while notes accepts PDF/Word/PPT plus jpg/png. This endpoint must NOT
// allow Office/PDF files into a user's avatar/banner column.

const PROFILE_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
])

// 5MB cap for avatar/banner images. These are small display images, not
// documents — 5MB gives plenty of headroom for a high-res headshot or
// cover while keeping the bucket lean. (The notes uploader uses 10MB for
// documents; 5MB is the right number here.)
const PROFILE_IMAGE_MAX_BYTES = 5 * 1024 * 1024

// Map a file extension to its true image MIME. Browsers can send a
// generic/octet-stream MIME even for valid images, so preferring the
// extension keeps the stored contentType correct and rejects disguised
// files. Mirrors the extension-first approach in routes/notes.js.
const IMAGE_EXT_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

// Inverse of IMAGE_EXT_MIME: canonical MIME -> stored file extension.
const IMAGE_MIME_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

const uploadProfileImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: PROFILE_IMAGE_MAX_BYTES },
  fileFilter: (req, file, cb) => {
    // Resolve the MIME from the extension ONLY, and only when the
    // extension is a known key. Never fall back to file.mimetype, so a
    // disguised .exe/.html cannot be stored by faking the client MIME.
    const parts = String(file.originalname || '').split('.')
    const ext = parts.length > 1 ? parts.pop().toLowerCase() : ''
    const mime = IMAGE_EXT_MIME[ext]
    if (mime && PROFILE_IMAGE_MIMES.has(mime)) {
      // Normalize the stored mimetype to our canonical value so the DB
      // row and the <img> always see a known type.
      file.mimetype = mime
      cb(null, true)
    } else {
      cb(new Error('File type not allowed'), false)
    }
  },
})

// Extracts the storage path from a Supabase public URL for the
// `olongnotes` bucket. Returns null if the URL doesn't match the
// expected format (so cleanup never touches a non-bucket URL).
function parseStoragePath(url) {
  const marker = '/storage/v1/object/public/olongnotes/'
  const idx = url.indexOf(marker)
  if (idx === -1) return null
  return url.slice(idx + marker.length) || null
}

// Deletes a previously-stored image from the bucket by parsing its public
// URL back to a storage path. Hard requirement on replace: when a user
// uploads a new avatar/banner, the old file must be removed so re-uploads
// don't accumulate orphaned files. Guards the "no previous file" case
// (null/empty URL) and is best-effort — a cleanup failure logs a warning
// and never fails the request that already succeeded.
async function removeStoredImage(publicUrl) {
  if (!publicUrl) return
  const filePath = parseStoragePath(publicUrl)
  if (!filePath) {
    console.warn('[users] Could not parse storage path from URL — old file not removed:', publicUrl)
    return
  }
  const { error } = await supabaseAdmin.storage
    .from('olongnotes')
    .remove([filePath])
  if (error) {
    console.error('[users] Storage remove error — old file may be orphaned:', error)
    console.error('Orphaned path:', filePath)
  }
}

// Shared handler for PATCH /api/users/me/avatar and PATCH /api/users/me/banner.
// Both follow the same flow:
//   1. Multer captures the single uploaded file (image MIME + <=5MB).
//   2. Validate a file was actually provided.
//   3. Upload to the existing `olongnotes` bucket under avatars/ or banners/.
//   4. Persist the public URL to the matching users column.
//   5. Delete the previous file from storage (parse old URL -> path).
//   6. Return the updated profile (same shape as GET /api/users/:id).
async function uploadProfileImageRoute(req, res, { folder, column }) {
  const file = req.file
  if (!file) {
    return res.status(400).json({ message: 'No image file was uploaded.' })
  }

  // Stored extension comes from the normalized MIME (set in fileFilter),
  // never from the client's filename.
  const ext = IMAGE_MIME_EXT[file.mimetype]
  if (!ext) {
    return res.status(400).json({ message: 'File type not allowed' })
  }
  const fileName = `${randomUUID()}.${ext}`
  const filePath = `${folder}/${req.user.id}/${fileName}`

  try {
    // 1. Upload to Supabase Storage with the service-role client. The
    // backend anon client has no user JWT, so storage RLS rejects it.
    const { error: storageError } = await supabaseAdmin.storage
      .from('olongnotes')
      .upload(filePath, file.buffer, {
        contentType: file.mimetype,
        upsert: false,
      })
    if (storageError) {
      console.error('[users] storage upload error:', storageError)
      return res.status(500).json({ message: 'Image upload failed. Please try again.' })
    }

    const { data: urlData } = supabaseAdmin.storage
      .from('olongnotes')
      .getPublicUrl(filePath)
    const publicUrl = urlData.publicUrl

    // 2. Read the current column value so we can clean up the old file
    //    AFTER the DB write succeeds (never delete before the new URL is
    //    persisted — if the DB write fails we keep the old file intact).
    const { data: existing, error: existingError } = await supabaseAdmin
      .from('users')
      .select(column)
      .eq('id', req.user.id)
      .maybeSingle()
    if (existingError) {
      console.error('[users] read existing column error:', existingError)
      // Not fatal — we can still proceed, we just can't clean up the old file.
    }
    const previousUrl = existing ? existing[column] : null

    // 3. Persist the new URL to the user's row (service role, scoped to
    //    the authenticated user's own id).
    const { data: updated, error: updateError } = await supabaseAdmin
      .from('users')
      .update({ [column]: publicUrl })
      .eq('id', req.user.id)
      .select(PROFILE_SELECT)
      .maybeSingle()
    if (updateError) {
      console.error('[users] update column error:', updateError)
      // Roll back the just-uploaded file so we don't orphan it.
      await supabaseAdmin.storage.from('olongnotes').remove([filePath]).catch(() => {})
      return res.status(500).json({ message: 'Could not save image. Please try again.' })
    }
    if (!updated) {
      await supabaseAdmin.storage.from('olongnotes').remove([filePath]).catch(() => {})
      return res.status(404).json({ message: 'User not found.' })
    }

    // 4. Delete the previous file (hard requirement to avoid orphans).
    await removeStoredImage(previousUrl)

    // 5. Shape the response exactly like GET /api/users/:id.
    let schoolRow = null
    if (updated.school_id) {
      const { data: sch, error: schError } = await supabaseAdmin
        .from('schools')
        .select('id, school_name')
        .eq('id', updated.school_id)
        .maybeSingle()
      if (!schError) schoolRow = sch
    }
    const { settings } = await fetchUserSettings(updated.id)
    const profile = shapeProfile(updated, schoolRow, settings, req.user, updated.id)

    return res.status(200).json({ user: profile })
  } catch (err) {
    console.error('[users] uploadProfileImageRoute exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
}

// ---------- PATCH /api/users/me/avatar ----------
//
// Auth required. Uploads a new profile picture for the authenticated user.
// Accepts a single image file (jpg/png/webp, <=5MB) as multipart/form-data
// under the field name `file`. Stores it in the existing `olongnotes`
// bucket under avatars/{userId}/, writes avatar_url, and deletes the
// previous avatar file. Ownership is implicit — the endpoint is scoped to
// req.user.id, so a user can only ever update their own avatar.
router.patch('/me/avatar', auth, (req, res, next) => {
  uploadProfileImage.single('file')(req, res, (err) => {
    if (err) {
      // Tag so server.js' global error handler returns the profile-specific
      // wording (5MB / jpeg-png-webp) instead of the notes uploader's
      // defaults (10MB / PDF, Word, Excel, JPG, PNG).
      req._profileUpload = true
      return next(err)
    }
    next()
  })
}, (req, res) => {
  return uploadProfileImageRoute(req, res, { folder: 'avatars', column: 'avatar_url' })
})

// ---------- PATCH /api/users/me/banner ----------
//
// Auth required. Uploads a new cover/banner image for the authenticated
// user. Same multipart contract + validation as /me/avatar; stores under
// banners/{userId}/, writes banner_url, and deletes the previous banner file.
router.patch('/me/banner', auth, (req, res, next) => {
  uploadProfileImage.single('file')(req, res, (err) => {
    if (err) {
      // Tag so server.js' global error handler returns the profile-specific
      // wording (5MB / jpeg-png-webp) instead of the notes uploader's
      // defaults (10MB / PDF, Word, Excel, JPG, PNG).
      req._profileUpload = true
      return next(err)
    }
    next()
  })
}, (req, res) => {
  return uploadProfileImageRoute(req, res, { folder: 'banners', column: 'banner_url' })
})

// Tiny relative-time helper for the "Joined X ago" line. Avoids
// pulling in date-fns for one place; mirrors the helper in
// question-detail.js for consistency.
function joinedLabel(createdAt) {
  if (!createdAt) return null
  const t = new Date(createdAt).getTime()
  if (Number.isNaN(t)) return null
  const diffMs = Date.now() - t
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  if (days < 1) return 'Today'
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months} month${months === 1 ? '' : 's'} ago`
  const years = Math.floor(months / 12)
  return `${years} year${years === 1 ? '' : 's'} ago`
}

// Counts the user's PUBLISHED notes for the profile "uploads" hero stat.
// The profile Notes tab already filters status='published' (GET /:id/notes),
// so the counter must count the same set — counting every row regardless
// of status inflated the figure with pending/rejected drafts. Returns 0
// on error so a single failed count never breaks the stats endpoint.
async function countPublishedNotes(userId) {
  try {
    const { count, error } = await supabaseAdmin
      .from('notes')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('status', NOTE_STATUS_PUBLISHED)
      .is('archived_at', null)
    if (error) {
      console.error('[users] count(published notes) error:', error)
      return 0
    }
    return typeof count === 'number' ? count : 0
  } catch (err) {
    console.error('[users] count(published notes) exception:', err)
    return 0
  }
}

// Counts rows matching a filter. Returns 0 on error so a single
// failed count never breaks the stats endpoint.
async function safeCount(table, column, value, applyFilters) {
  try {
    let query = supabaseAdmin
      .from(table)
      .select('*', { count: 'exact', head: true })
      .eq(column, value)
    if (applyFilters) query = applyFilters(query)
    const { count, error } = await query
    if (error) {
      console.error(`[users] count(${table}) error:`, error)
      return 0
    }
    return typeof count === 'number' ? count : 0
  } catch (err) {
    console.error(`[users] count(${table}) exception:`, err)
    return 0
  }
}

// Sums a numeric column on filtered rows. Returns 0 on error or when
// no rows match. (PostgREST head+count doesn't SUM, so we have to
// select the column. Capped at 1000 rows for safety — if a user ever
// has more than 1000 notes the sum will be a partial; flagged in
// the route comment for future work.)
async function safeSum(table, sumColumn, filterColumn, filterValue, applyFilters, selectColumns) {
  try {
    let query = supabaseAdmin
      .from(table)
      .select(selectColumns || sumColumn)
      .eq(filterColumn, filterValue)
      .is('archived_at', null)
      .limit(1000)
    if (applyFilters) query = applyFilters(query)
    const { data, error } = await query
    if (error) {
      console.error(`[users] sum(${table}) error:`, error)
      return 0
    }
    let total = 0
    for (const row of data || []) {
      const v = row[sumColumn]
      if (typeof v === 'number') total += v
    }
    return total
  } catch (err) {
    console.error(`[users] sum(${table}) exception:`, err)
    return 0
  }
}

// ---------- GET /api/users/:id ----------
//
// Public. Returns the user's profile header (bio, location, school,
// avatar URL, joined date, etc.). 404 if the user doesn't exist.
//
// Reads via the anon client — users are publicly readable in this
// schema. We do NOT return email (Supabase Auth owns it; never
// expose public-side).
router.get('/:id', async (req, res) => {
  const userId = parseIdParam(req.params.id)
  if (!userId) {
    return res.status(400).json({ message: 'Invalid user id.' })
  }

  try {
    const [{ data: user, error }, settingsResult, viewer] = await Promise.all([
      supabaseAdmin.from('users').select(PROFILE_SELECT).eq('id', userId).maybeSingle(),
      fetchUserSettings(userId),
      getViewer(req),
    ])

    if (error) {
      console.error('[users] GET /:id error:', error)
      return res.status(500).json({ message: 'Could not fetch user.' })
    }
    if (!user) {
      return res.status(404).json({ message: 'User not found.' })
    }

    const settings = settingsResult.settings
    const joined = joinedLabel(user.created_at)

    // Private profile: other users get only the public basics (name,
    // avatar, joined date) and the is_private flag, so the page can
    // show a private state. Bio, location, school, grade, email and
    // the settings object stay hidden. Owner and admins see it all.
    if (!settingsResult.error && isHiddenFrom(viewer, userId, settings)) {
      return res.status(200).json({
        user: {
          id: user.id,
          username: user.user_name || null,
          role: user.role || 'user',
          avatar_url: user.avatar_url || null,
          joined_label: joined,
          is_private: true,
        },
      })
    }

    // One separate lookup for the school name. PostgREST embeds are
    // reliable but keep this isolated so a missing schools row doesn't
    // fail the whole request.
    let schoolRow = null
    if (user.school_id) {
      const { data: sch, error: schError } = await supabaseAdmin
        .from('schools')
        .select('id, school_name')
        .eq('id', user.school_id)
        .maybeSingle()
      if (!schError) schoolRow = sch
    }

    const profile = shapeProfile(user, schoolRow, settings, viewer, userId)
    return res.status(200).json({ user: profile })
  } catch (err) {
    console.error('[users] GET /:id exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- GET /api/users/:id/notes ----------
//
// Public. Notes published by this user, newest first.
//
// Query params (all optional):
//   limit      page size (default 50, max 100)
//   offset     page offset (default 0)
//
// Returns { notes: [...] }.
router.get('/:id/notes', async (req, res) => {
  const userId = parseIdParam(req.params.id)
  if (!userId) {
    return res.status(400).json({ message: 'Invalid user id.' })
  }

  const pageLimit = clampLimit(req.query.limit)
  const pageOffset = clampOffset(req.query.offset)

  try {
    const [{ settings, error: settingsError }, viewer] = await Promise.all([
      fetchUserSettings(userId),
      getViewer(req),
    ])
    if (!settingsError && isHiddenFrom(viewer, userId, settings)) {
      return res.status(200).json({
        notes: [],
        pagination: paginationMeta(0, pageLimit, pageOffset),
        hidden_by_privacy: true,
      })
    }

    const { data: rows, error, count } = await supabaseAdmin
      .from('notes')
      .select(NOTE_SELECT, { count: 'exact' })
      .eq('user_id', userId)
      .eq('status', NOTE_STATUS_PUBLISHED)
      .is('archived_at', null)
      .order('created_at', { ascending: false })
      .range(pageOffset, pageOffset + pageLimit - 1)

    if (error) {
      console.error('[users] GET /:id/notes error:', error)
      return res.status(500).json({ message: 'Could not fetch notes.' })
    }

    const privileged = isOwnerOrAdmin(viewer, userId)
    let notes = rows || []
    if (!settings.show_school_grade && !privileged) {
      notes = notes.map((n) => ({ ...n, grade_level: null, schools: null }))
    }
    const total = typeof count === 'number' ? count : notes.length
    return res.status(200).json({
      notes,
      pagination: paginationMeta(total, pageLimit, pageOffset),
      hidden_by_privacy: false,
    })
  } catch (err) {
    console.error('[users] GET /:id/notes exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- GET /api/users/:id/questions ----------
//
// Public. Questions asked by this user, newest first.
router.get('/:id/questions', async (req, res) => {
  const userId = parseIdParam(req.params.id)
  if (!userId) {
    return res.status(400).json({ message: 'Invalid user id.' })
  }

  const pageLimit = clampLimit(req.query.limit)
  const pageOffset = clampOffset(req.query.offset)

  try {
    const [{ settings, error: settingsError }, viewer] = await Promise.all([
      fetchUserSettings(userId),
      getViewer(req),
    ])
    const privileged = isOwnerOrAdmin(viewer, userId)
    const hiddenByPrivacy =
      (!settingsError && isHiddenFrom(viewer, userId, settings)) ||
      (!settingsError && !settings.show_activity && !privileged)
    if (hiddenByPrivacy) {
      return res.status(200).json({
        questions: [],
        pagination: paginationMeta(0, pageLimit, pageOffset),
        hidden_by_privacy: true,
      })
    }

    const { data: rows, error, count } = await supabaseAdmin
      .from('questions')
      .select(QUESTION_SELECT, { count: 'exact' })
      .eq('user_id', userId)
      .is('archived_at', null)
      .order('created_at', { ascending: false })
      .range(pageOffset, pageOffset + pageLimit - 1)

    if (error) {
      console.error('[users] GET /:id/questions error:', error)
      return res.status(500).json({ message: 'Could not fetch questions.' })
    }

    const ids = (rows || []).map((r) => r.id)
    if (ids.length) {
      // Guard both lookups: a failed query must be a 500, not silent zeros.
      const { data: ansRows, error: ansError } = await supabaseAdmin.from('answers').select('question_id').is('archived_at', null).in('question_id', ids)
      if (ansError) {
        console.error('[users] GET /:id/questions answers count error:', ansError)
        return res.status(500).json({ message: 'Could not fetch questions.' })
      }
      const counts = {}
      for (const r of ansRows || []) counts[r.question_id] = (counts[r.question_id] || 0) + 1
      const { data: acceptedRows, error: acceptedError } = await supabaseAdmin.from('answers').select('question_id').eq('is_accepted', true).is('archived_at', null).in('question_id', ids)
      if (acceptedError) {
        console.error('[users] GET /:id/questions accepted answers error:', acceptedError)
        return res.status(500).json({ message: 'Could not fetch questions.' })
      }
      const accepted = new Set((acceptedRows || []).map((r) => r.question_id))
      for (const r of rows || []) {
        r.answers_count = counts[r.id] || 0
        r.status = accepted.has(r.id) ? 'answered' : 'unanswered'
      }
    }

    // Grade privacy: visitors never see grade_level when the owner hides
    // school/grade (same rule as GET /:id/notes and shapeProfile).
    let questions = rows || []
    if (!settings.show_school_grade && !privileged) {
      questions = questions.map((q) => ({ ...q, grade_level: null }))
    }

    const total = typeof count === 'number' ? count : questions.length
    return res.status(200).json({
      questions,
      pagination: paginationMeta(total, pageLimit, pageOffset),
      hidden_by_privacy: false,
      show_activity: settings.show_activity,
    })
  } catch (err) {
    console.error('[users] GET /:id/questions exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- GET /api/users/:id/answers ----------
//
// Public. Answers this user wrote, newest first. Body is truncated
// at the server to 200 chars.
router.get('/:id/answers', async (req, res) => {
  const userId = parseIdParam(req.params.id)
  if (!userId) {
    return res.status(400).json({ message: 'Invalid user id.' })
  }

  const pageLimit = clampLimit(req.query.limit)
  const pageOffset = clampOffset(req.query.offset)

  try {
    const [{ settings, error: settingsError }, viewer] = await Promise.all([
      fetchUserSettings(userId),
      getViewer(req),
    ])
    const privileged = isOwnerOrAdmin(viewer, userId)
    const hiddenByPrivacy =
      (!settingsError && isHiddenFrom(viewer, userId, settings)) ||
      (!settingsError && !settings.show_activity && !privileged)
    if (hiddenByPrivacy) {
      return res.status(200).json({
        answers: [],
        pagination: paginationMeta(0, pageLimit, pageOffset),
        hidden_by_privacy: true,
      })
    }

    const { data: rows, error, count } = await supabaseAdmin
      .from('answers')
      .select(ANSWER_SELECT, { count: 'exact' })
      .eq('user_id', userId)
      .is('archived_at', null)
      .is('questions.archived_at', null)
      .order('created_at', { ascending: false })
      .range(pageOffset, pageOffset + pageLimit - 1)

    if (error) {
      console.error('[users] GET /:id/answers error:', error)
      return res.status(500).json({ message: 'Could not fetch answers.' })
    }

    // Map to an explicit public shape: never send the full answer body,
    // and strip questions.archived_at (selected only to power the filter).
    const truncated = (rows || []).map((r) => {
      const q = r.questions || null
      return {
        id: r.id,
        question_id: r.question_id,
        content_preview:
          typeof r.content === 'string' && r.content.length > 200
            ? r.content.slice(0, 200) + '…'
            : r.content,
        created_at: r.created_at,
        likes_count: r.likes_count,
        is_accepted: r.is_accepted,
        questions: q ? { id: q.id, title: q.title, subjects: q.subjects } : null,
      }
    })

    const total = typeof count === 'number' ? count : truncated.length
    return res.status(200).json({
      answers: truncated,
      pagination: paginationMeta(total, pageLimit, pageOffset),
      hidden_by_privacy: false,
      show_activity: settings.show_activity,
    })
  } catch (err) {
    console.error('[users] GET /:id/answers exception:', err)
    return res.status(500).json({ message: 'Could not fetch answers.' })
  }
})

// ---------- GET /api/users/:id/stats ----------
//
// Public. Hero stat counters for the profile page. All counts run
// in parallel via Promise.all; each helper never throws — a single
// failed count falls back to 0 so the page still renders even when
// a downstream table is unavailable.
//
// Counter meanings:
//   uploads      Published notes count.
//   downloads    Sum of notes.download_count for the user's notes.
//   likes_given  Likes this user has placed on notes, questions, or
//                answers. All three tables share the same join
//                shape (user_id + parent_id + created_at) but live
//                in separate tables — union via Promise.all.
//   bookmarks    Bookmarks this user has placed on notes.
//   answers      Total answers written.
//   questions    Total questions asked.
//   likes_received  Likes OTHERS have placed on this user's own
//                contributions — the sum of the denormalized
//                likes_count columns across the user's notes,
//                questions, and answers. Mirrors how `downloads`
//                sums notes.download_count (same safeSum pattern,
//                no live-join counting). This is the "what people
//                think of your contributions" number shown in the
//                profile hero "Likes" stat; likes_given stays
//                available as a secondary "how generous you've
//                been" figure.
router.get('/:id/stats', async (req, res) => {
  const userId = parseIdParam(req.params.id)
  if (!userId) {
    return res.status(400).json({ message: 'Invalid user id.' })
  }

  const zeroStats = {
    uploads: 0, downloads: 0, likes_given: 0, likes_received: 0,
    bookmarks: 0, answers: 0, questions: 0, accepted_answers: 0, answers_upvotes: 0,
  }

  try {
    // Private profile: other users get zeroed counters in the same shape.
    // Owner and admins still see the real numbers.
    const [{ settings, error: settingsError }, viewer] = await Promise.all([
      fetchUserSettings(userId),
      getViewer(req),
    ])
    if (!settingsError && isHiddenFrom(viewer, userId, settings)) {
      return res.status(200).json({ stats: zeroStats })
    }

    const publishedNotesFilter = (q) => q.eq('status', NOTE_STATUS_PUBLISHED)
    const answerCount = (extra) => {
      let q = supabaseAdmin
        .from('answers')
        .select('id, questions!inner(id)', { count: 'exact', head: true })
        .eq('user_id', userId)
        .is('archived_at', null)
        .is('questions.archived_at', null)
      if (extra) q = extra(q)
      return q.then(({ count, error }) => {
        if (error) { console.error('[users] answers count error:', error); return 0 }
        return typeof count === 'number' ? count : 0
      }).catch(() => 0)
    }
    const safeBookmarkCount = () => supabaseAdmin
      .from('bookmarks')
      .select('id, notes!inner(id)', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('notes.status', NOTE_STATUS_PUBLISHED)
      .is('notes.archived_at', null)
      .then(({ count, error }) => {
        if (error) { console.error('[users] bookmarks count error:', error); return 0 }
        return typeof count === 'number' ? count : 0
      })
      .catch(() => 0)
    // Likes given: service-role inner-join counts that skip archived or
    // unpublished parents (mirrors safeBookmarkCount). A raw user_id count
    // also counted likes on hidden notes/questions/answers.
    // Note: PostgREST nested embed filters (answers.questions.archived_at)
    // may be rejected on some versions; the answers.archived_at filter is
    // the minimum guarantee if the nested one is not accepted.
    const safeLikesGivenCount = (table, select, applyFilters) => {
      let q = supabaseAdmin
        .from(table)
        .select(select, { count: 'exact', head: true })
        .eq('user_id', userId)
      if (applyFilters) q = applyFilters(q)
      return q.then(({ count, error }) => {
        if (error) { console.error(`[users] ${table} count error:`, error); return 0 }
        return typeof count === 'number' ? count : 0
      }).catch(() => 0)
    }

    const [
      uploads,
      downloads,
      likesNotes,
      likesQuestions,
      likesAnswers,
      bookmarks,
      answers,
      acceptedAnswers,
      questions,
      receivedNoteLikes,
      receivedQuestionLikes,
      receivedAnswerLikes,
    ] = await Promise.all([
      countPublishedNotes(userId),
      safeSum('notes', 'download_count', 'user_id', userId, publishedNotesFilter),
      safeLikesGivenCount('likes', 'id, notes!inner(id)', (q) =>
        q.eq('notes.status', NOTE_STATUS_PUBLISHED).is('notes.archived_at', null)),
      safeLikesGivenCount('question_likes', 'id, questions!inner(id)', (q) =>
        q.is('questions.archived_at', null)),
      safeLikesGivenCount('answer_likes', 'id, answers!inner(id, questions!inner(id))', (q) =>
        q.is('answers.archived_at', null).is('answers.questions.archived_at', null)),
      safeBookmarkCount(),
      answerCount(),
      answerCount((q) => q.eq('is_accepted', true)),
      safeCount('questions', 'user_id', userId, (q) => q.is('archived_at', null)),
      // Received-likes aggregation — same denormalized-column sum
      // pattern as downloads, so likes_received never double-counts.
      // Notes count only published, non-archived rows; questions and
      // answers count only non-archived rows (and answers on live questions).
      safeSum('notes', 'likes_count', 'user_id', userId, publishedNotesFilter),
      safeSum('questions', 'likes_count', 'user_id', userId),
      safeSum('answers', 'likes_count', 'user_id', userId, (q) => q.is('questions.archived_at', null), 'likes_count, questions!inner(archived_at)'),
    ])

    return res.status(200).json({
      stats: {
        uploads,
        downloads,
        likes_given: likesNotes + likesQuestions + likesAnswers,
        likes_received: receivedNoteLikes + receivedQuestionLikes + receivedAnswerLikes,
        bookmarks,
        answers,
        questions,
        accepted_answers: acceptedAnswers,
        answers_upvotes: receivedAnswerLikes,
      },
    })
  } catch (err) {
    console.error('[users] GET /:id/stats exception:', err)
    return res.status(200).json({ stats: zeroStats })
  }
})

// ---------- GET /api/users/:id/activities ----------
//
// Public. Recent activity_log rows for this user, newest first. Same
// shape as GET /api/activities (so the frontend renders both surfaces
// with the same activity-item markup), but filtered to the profile
// owner — anyone can see another user's public activity.
//
// No ?type= filter in this cut. The profile page renders the list as
// is, one row per event; the front-end filter chips (heart, download,
// bookmark, etc.) are a Phase 6.3 add.
//
// Query params:
//   limit      page size (default 50, max 100)
//   offset     page offset (default 0)
//
// Returns { activities: [...], pagination: { total, limit, offset, has_more } }.
//
// Row shape mirrors /api/activities:
//   { id, type, note_id, title, subject_name, school_name, created_at }
// show_activity=false hides ALL profile activity from non-owners and
// non-admins: note activity here plus the questions and answers lists.
// Owner and admins always see their own data. Hidden replies return empty
// lists plus hidden_by_privacy: true so the UI can explain why.
router.get('/:id/activities', async (req, res) => {
  const userId = parseIdParam(req.params.id)
  if (!userId) {
    return res.status(400).json({ message: 'Invalid user id.' })
  }

  const pageLimit = clampLimit(req.query.limit)
  const pageOffset = clampOffset(req.query.offset)

  const [{ settings, error: settingsError }, viewer] = await Promise.all([
    fetchUserSettings(userId),
    getViewer(req),
  ])
  const privileged = isOwnerOrAdmin(viewer, userId)
  const hiddenByPrivacy =
    (!settingsError && isHiddenFrom(viewer, userId, settings)) ||
    (!settingsError && !settings.show_activity && !privileged)
  if (hiddenByPrivacy) {
    return res.status(200).json({
      activities: [],
      pagination: paginationMeta(0, pageLimit, pageOffset),
      hidden_by_privacy: true,
    })
  }

  try {
    // Fetch every note-targeted log row for this user, newest first. No
    // range/count here: the live-note check needs note metadata, so we
    // filter to visible rows FIRST and page in JS afterwards. Paging in
    // the DB made total/has_more include hidden rows, so pages came back
    // short or empty and "Load more" never ended. Mirrors
    // routes/activities.js GET /.
    const { data: logRows, error: logError } = await supabaseAdmin
      .from('activity_log')
      .select('id, activity_type, target_id, created_at')
      .eq('user_id', userId)
      .eq('target_type', 'note')
      .order('created_at', { ascending: false })

    if (logError) {
      console.error('[users] GET /:id/activities log error:', logError)
      return res.status(500).json({ message: 'Could not fetch activities.' })
    }

    const noteIds = Array.from(
      new Set((logRows || []).map((r) => r.target_id).filter((id) => id != null))
    )

    let notesById = {}
    if (noteIds.length > 0) {
      const { data: notesData, error: notesError } = await supabaseAdmin
        .from('notes')
        .select('id, title, subjects ( subject_name ), schools ( school_name ), archived_at, status')
        .in('id', noteIds)
      if (!notesError) {
        for (const n of notesData || []) notesById[n.id] = n
      }
    }

    // Keep only rows whose note is live: not archived AND published.
    const visible = (logRows || []).filter((row) => {
      const note = notesById[row.target_id]
      return note && !note.archived_at && note.status === NOTE_STATUS_PUBLISHED
    })

    const total = visible.length
    const rows = visible
      .slice(pageOffset, pageOffset + pageLimit)
      .map((row) => {
        const note = notesById[row.target_id] || null
        return {
          id: row.id,
          type: row.activity_type,
          note_id: row.target_id,
          title: note && note.title ? note.title : 'Untitled note',
          subject_name: note && note.subjects ? note.subjects.subject_name : null,
          school_name: note && note.schools ? note.schools.school_name : null,
          created_at: row.created_at,
        }
      })

    return res.status(200).json({
      activities: rows,
      pagination: paginationMeta(total, pageLimit, pageOffset),
      hidden_by_privacy: false,
      show_activity: settings.show_activity,
    })
  } catch (err) {
    console.error('[users] GET /:id/activities exception:', err)
    return res.status(500).json({ message: 'Could not fetch activities.' })
  }
})

// ---------- PATCH /api/users/:id ----------
//
// Auth required. Owner of the row OR an admin can edit.
//
// Body (all fields optional — at least one must be present):
//   username      string, ^[a-zA-Z0-9_]{3,20}$
//   bio           string, max 500 chars
//   location      string, max 120 chars
//   strand        string, max 80 chars
//   school_id     int (positive) or null
//   grade_level   string from ALLOWED_GRADE_LEVELS or null
//
// Email is intentionally NOT editable here. Supabase Auth owns the
// auth.users row; changing it requires the email-change flow which
// we don't expose in this cut. The frontend's Settings form omits
// the email field for the same reason.
router.patch('/:id', auth, async (req, res) => {
  const userId = parseIdParam(req.params.id)
  if (!userId) {
    return res.status(400).json({ message: 'Invalid user id.' })
  }

  // Authorization: only the row owner or an admin.
  if (req.user.id !== userId && req.user.role !== 'admin') {
    return res.status(403).json({ message: 'You can only edit your own profile.' })
  }

  const { username, bio, location, strand, school_id, grade_level } = req.body || {}

  const hasEdits = [username, bio, location, strand]
    .some((v) => v !== undefined && v !== null)
    || school_id !== undefined
    || grade_level !== undefined
  if (!hasEdits) {
    return res.status(400).json({ message: 'Nothing to update.' })
  }

  const patch = {}

  if (username !== undefined && username !== null) {
    const u = String(username).trim()
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(u)) {
      return res.status(400).json({
        message: 'Username must be 3-20 characters of letters, numbers, or underscores.',
      })
    }
    patch.user_name = u
  }
  if (bio !== undefined && bio !== null) {
    const b = String(bio).trim()
    if (b.length > 500) {
      return res.status(400).json({ message: 'Bio must be 500 characters or fewer.' })
    }
    patch.bio = b
  }
  if (location !== undefined && location !== null) {
    const l = String(location).trim()
    if (l.length > 120) {
      return res.status(400).json({ message: 'Location must be 120 characters or fewer.' })
    }
    patch.location = l
  }
  if (strand !== undefined && strand !== null) {
    const s = String(strand).trim()
    if (s.length > 80) {
      return res.status(400).json({ message: 'Strand must be 80 characters or fewer.' })
    }
    patch.strand = s
  }
  if (school_id !== undefined && school_id !== null) {
    const sid = parseInt(school_id)
    if (Number.isNaN(sid) || sid <= 0) {
      return res.status(400).json({ message: 'school_id must be a positive integer.' })
    }
    patch.school_id = sid
  } else if (school_id === null) {
    patch.school_id = null
  }
  if (grade_level !== undefined && grade_level !== null) {
    const g = String(grade_level).trim()
    if (!ALLOWED_GRADE_LEVELS.has(g)) {
      return res.status(400).json({
        message: `grade_level must be one of: ${[...ALLOWED_GRADE_LEVELS].join(', ')}.`,
      })
    }
    patch.grade_level = g
  } else if (grade_level === null) {
    patch.grade_level = null
  }

  try {
    // Service role with an explicit ownership filter: the backend anon
    // client has no user JWT, so RLS rejects the update.
    const { data: updated, error } = await supabaseAdmin
      .from('users')
      .update(patch)
      .eq('id', userId)
      .select(PROFILE_SELECT)
      .maybeSingle()

    if (error) {
      // 23505 = unique violation (most likely: another user already
      // claimed this username).
      if (error.code === '23505') {
        return res.status(409).json({ message: 'That username is already taken.' })
      }
      console.error('[users] PATCH /:id error:', error)
      return res.status(500).json({ message: 'Could not update profile.' })
    }
    if (!updated) {
      return res.status(404).json({ message: 'User not found.' })
    }

    // Fetch school name for the response shape (matches GET /:id).
    let schoolRow = null
    if (updated.school_id) {
      const { data: sch, error: schError } = await supabaseAdmin
        .from('schools')
        .select('id, school_name')
        .eq('id', updated.school_id)
        .maybeSingle()
      if (!schError) schoolRow = sch
    }

    const { settings } = await fetchUserSettings(updated.id)
    const profile = shapeProfile(updated, schoolRow, settings, req.user, updated.id)

    return res.status(200).json({ user: profile })
  } catch (err) {
    console.error('[users] PATCH /:id exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ===================== USER SETTINGS (Privacy / Notifications) =====================
// Auth-scoped settings for the signed-in user, backed by the boolean
// settings columns on the `users` row (one-time migration — see the SQL
// tip in the session summary). Reads/writes use the service-role client
// with an explicit .eq('id', req.user.id) filter so RLS column quirks
// never block the owner, and the write fails gracefully with a clear
// message if the migration hasn't been applied yet.

// ---------- GET /api/users/me/settings ----------
//
// Auth required. Returns the caller's settings object, always complete
// (missing columns degrade to defaults).
router.get('/me/settings', auth, async (req, res) => {
  const { settings, error } = await fetchUserSettings(req.user.id)
  if (error) {
    // 42703 = undefined_column — the migration columns don't exist yet.
    // Return defaults so the UI renders without errors.
    console.warn('[users] GET /me/settings (pre-migration?):', error.message)
  }
  return res.status(200).json({ settings })
})

// ---------- PATCH /api/users/me/settings ----------
//
// Auth required. Partially updates the caller's settings. Only boolean
// values are accepted; unknown keys are ignored.
router.patch('/me/settings', auth, async (req, res) => {
  const body = req.body || {}
  const patch = {}
  for (const key of SETTINGS_COLUMNS) {
    if (typeof body[key] === 'boolean') patch[key] = body[key]
  }
  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ message: 'Nothing to update.' })
  }

  try {
    const { data, error } = await supabaseAdmin
      .from('users')
      .update(patch)
      .eq('id', req.user.id)
      .select(SETTINGS_COLUMNS.join(', '))
      .maybeSingle()
    if (error) {
      if (error.code === '42703' || /column .* does not exist/i.test(error.message || '')) {
        return res.status(400).json({
          message: 'Settings storage is not set up yet in the database — run the settings migration SQL first.',
        })
      }
      console.error('[users] PATCH /me/settings error:', error)
      return res.status(500).json({ message: 'Could not save settings.' })
    }

    const settings = { ...DEFAULT_USER_SETTINGS }
    for (const key of SETTINGS_COLUMNS) {
      if (data && typeof data[key] === 'boolean') settings[key] = data[key]
    }
    return res.status(200).json({ settings })
  } catch (err) {
    console.error('[users] PATCH /me/settings exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- GET /api/users/me/export ----------
//
// Auth required. Returns everything the owner rightfully has: profile,
// published notes, questions, answers, bookmarks, folders, and recent
// activity. The frontend turns the JSON into a downloadable file. No
// extra DB columns required.
router.get('/me/export', auth, async (req, res) => {
  const uid = req.user.id

  try {
    const [profileRes, notesRes, questionsRes, answersRes, bookmarksRes, foldersRes, activityRes] =
      await Promise.all([
        supabaseAdmin.from('users').select(PROFILE_SELECT).eq('id', uid).maybeSingle(),
        supabaseAdmin.from('notes').select('id, title, annotation, subject_id, grade_level, file_type, file_size, download_count, view_count, likes_count, bookmarks_count, status, created_at, updated_at').eq('user_id', uid).is('archived_at', null).order('created_at', { ascending: false }),
        supabaseAdmin.from('questions').select('id, title, body, status, grade_level, created_at, likes_count, answers_count').eq('user_id', uid).is('archived_at', null).order('created_at', { ascending: false }),
        supabaseAdmin.from('answers').select('id, question_id, content, created_at, likes_count, is_accepted, questions!inner(archived_at)').eq('user_id', uid).is('archived_at', null).is('questions.archived_at', null).order('created_at', { ascending: false }),
        supabaseAdmin.from('bookmarks').select('id, note_id, created_at, notes!inner(archived_at, status)').eq('user_id', uid).eq('notes.status', NOTE_STATUS_PUBLISHED).is('notes.archived_at', null).order('created_at', { ascending: false }),
        supabaseAdmin.from('folders').select('id, folder_name, created_at').eq('user_id', uid).order('created_at', { ascending: false }),
        supabaseAdmin.from('activity_log').select('id, activity_type, target_type, target_id, created_at').eq('user_id', uid).eq('target_type', 'note').order('created_at', { ascending: false }).limit(500),
      ])

    const userRow = profileRes.data
    const profile = userRow ? pickProfile(userRow, null) : null
    if (profile) profile.email = userRow.email || null
    const { settings } = await fetchUserSettings(uid)

    return res.status(200).json({
      exported_at: new Date().toISOString(),
      profile,
      settings,
      notes: notesRes.data || [],
      questions: questionsRes.data || [],
      answers: (answersRes.data || []).map(({ questions, ...a }) => a),
      bookmarks: (bookmarksRes.data || []).map((b) => ({ id: b.id, note_id: b.note_id, created_at: b.created_at })),
      folders: foldersRes.data || [],
      activities: activityRes.data || [],
    })
  } catch (err) {
    console.error('[users] GET /me/export exception:', err)
    return res.status(500).json({ message: 'Could not export your data.' })
  }
})

// ===================== BOOKMARKS & FOLDERS (Phase 6.2) =====================
// Auth-scoped reads for the authenticated user's bookmarks and folders.
//
// Surface area (READ only — no POST/DELETE in this cut):
//   GET  /api/users/me/bookmarks   (auth)  Notes the signed-in user bookmarked.
//   GET  /api/users/me/folders     (auth)  The user's folders, each with a
//                                          note_count (aggregate, no N+1).
//   GET  /api/folders/:id          (auth)  Single folder + its notes — lives
//                                          in routes/folders.js.
//
// These use `supabaseAdmin` (service role) + an explicit `.eq('user_id',
// req.user.id)` filter, mirroring routes/activities.js. The backend's anon
// `supabase` client carries no JWT, so the RLS policies on these tables
// (which compare auth.uid() against the row's user_id) never match a
// backend PostgREST request — the anon client would silently return zero
// rows. With the service-role client RLS is bypassed entirely, so the
// manual user_id filter IS the only backstop here — every query must apply
// it. Do NOT leak the service-role key to the frontend.

// ---------- GET /api/users/me/bookmarks ----------
// Auth required. Notes the signed-in user bookmarked, excluding archived notes.
router.get('/me/bookmarks', auth, async (req, res) => {
  const limit = clampLimit(req.query.limit)
  const offset = clampOffset(req.query.offset)
  try {
    const { data: rows, error, count } = await supabaseAdmin
      .from('bookmarks')
      .select('id, created_at, notes!inner ( id, title, subject_id, grade_level, created_at, updated_at, file_type, annotation, subjects ( subject_name ), schools ( school_name ), archived_at, status )', { count: 'exact' })
      .eq('user_id', req.user.id)
      .eq('notes.status', NOTE_STATUS_PUBLISHED)
      .is('notes.archived_at', null)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)

    if (error) {
      console.error('[users] GET /me/bookmarks error:', error)
      return res.status(500).json({ message: 'Could not fetch bookmarks.' })
    }

    // Public note fields only: drop archived_at/status, which were
    // selected only to power the filter above.
    const bookmarks = (rows || []).map((row) => {
      const { archived_at, status, ...note } = row.notes || {}
      return {
        id: row.id,
        bookmarked_at: row.created_at,
        ...note,
      }
    })

    return res.status(200).json({
      bookmarks,
      pagination: paginationMeta(typeof count === 'number' ? count : bookmarks.length, limit, offset),
    })
  } catch (err) {
    console.error('[users] GET /me/bookmarks exception:', err)
    return res.status(500).json({ message: 'Could not fetch bookmarks.' })
  }
})

// ---------- GET /api/users/me/folders ----------
//
// Auth required. Returns the signed-in user's folders with a per-folder
// note_count. The count is computed with a single aggregate lookup over
// folder_items (grouped by folder_id) — never an N+1 loop per folder.
//
// Returns { folders: [{ id, folder_name, created_at, note_count }] }.
router.get('/me/folders', auth, async (req, res) => {
  const limit = clampLimit(req.query.limit)
  const offset = clampOffset(req.query.offset)
  try {
    // Step 1 — the user's folders (service role, so scope manually).
    const { data: folders, error: foldersError, count } = await supabaseAdmin
      .from('folders')
      .select('id, folder_name, created_at', { count: 'exact' })
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)

    if (foldersError) {
      console.error('[users] GET /me/folders error:', foldersError)
      return res.status(500).json({ message: 'Could not fetch folders.' })
    }

    const folderList = folders || []

    // Step 2 — compute note_count for every folder in ONE query (no N+1).
    // Only published, non-archived notes count.
    let countsByFolder = {}
    if (folderList.length > 0) {
      const folderIds = folderList.map((f) => f.id)
      const { data: items, error: itemsError } = await supabaseAdmin
        .from('folder_items')
        .select('folder_id, notes ( archived_at, status )')
        .in('folder_id', folderIds)

      if (itemsError) {
        console.error('[users] GET /me/folders counts error:', itemsError)
        return res.status(500).json({ message: 'Could not fetch folder counts.' })
      }

      for (const it of items || []) {
        if (
          it.folder_id != null &&
          it.notes &&
          !it.notes.archived_at &&
          it.notes.status === NOTE_STATUS_PUBLISHED
        ) {
          countsByFolder[it.folder_id] = (countsByFolder[it.folder_id] || 0) + 1
        }
      }
    }

    const foldersWithCounts = folderList.map((f) => ({
      id: f.id,
      folder_name: f.folder_name,
      created_at: f.created_at,
      note_count: countsByFolder[f.id] || 0,
    }))

    const total = typeof count === 'number' ? count : foldersWithCounts.length
    return res.status(200).json({
      folders: foldersWithCounts,
      pagination: paginationMeta(total, limit, offset),
    })
  } catch (err) {
    console.error('[users] GET /me/folders exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

module.exports = router
