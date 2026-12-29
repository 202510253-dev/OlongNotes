const express = require('express')
const router = express.Router()
const { supabase, supabaseAdmin } = require('../supabase')
const { body, validationResult } = require('express-validator')
const auth = require('../middleware/auth')
const { getRequestToken } = require('../middleware/session-cookie')
const multer = require('multer')
const { randomUUID } = require('crypto')
const { writeActivity } = require('./activities')

// Status constants — single source of truth
const STATUS = {
  PENDING: 'pending',
  PUBLISHED: 'published',
  REJECTED: 'rejected'
}

const VALID_GRADE_LEVELS = ['Grade 7', 'Grade 8', 'Grade 9', 'Grade 10', 'Grade 11', 'Grade 12', 'College']

// Child tables that reference notes via note_id and must be cleared before
// deleting a notes row (or the FK blocks the delete). Keep this list in sync
// with the copy in routes/admin.js. Polymorphic reports and activity_log are
// intentionally left alone.
const NOTE_CHILD_TABLES = ['likes', 'bookmarks', 'folder_items']

// Deletes child rows that reference a note. Non-transactional: if a later
// step fails, earlier child rows are already gone but the note row and file
// remain, and retrying the delete is safe.
async function deleteNoteChildren(noteId, logLabel) {
  for (const table of NOTE_CHILD_TABLES) {
    const { error } = await supabaseAdmin.from(table).delete().eq('note_id', noteId)
    if (error) {
      console.error(`[${logLabel}] note-child cleanup (${table}) failed:`, error)
      return false
    }
  }
  return true
}

// Extracts the storage path from a Supabase public URL
// Returns null if the URL doesn't match the expected format
function parseStoragePath(url) {
  const marker = '/storage/v1/object/public/olongnotes/'
  const idx = url.indexOf(marker)
  if (idx === -1) return null
  return url.slice(idx + marker.length) || null
}

// Counts the rows in a join table (likes / bookmarks) for a given note.
// Returns 0 if the count is unavailable. Used by toggleInteraction to
// emit the new count AFTER the INSERT/DELETE — see that function for
// why we read it multiple times.
async function readCount(table, noteId) {
  const { count } = await supabaseAdmin
    .from(table)
    .select('*', { count: 'exact', head: true })
    .eq('note_id', noteId)
  return typeof count === 'number' ? count : 0
}

// Reads the denormalized counter on `notes` (likes_count or
// bookmarks_count). Used as a last-resort fallback when the direct
// count read is suspicious (e.g. 0 after an INSERT).
async function readDenorm(noteId, column) {
  const { data: row } = await supabaseAdmin
    .from('notes')
    .select(column)
    .eq('id', noteId)
    .single()
  const v = row && row[column]
  return typeof v === 'number' ? v : null
}

// Shared toggle helper for likes and bookmarks
async function toggleInteraction(req, res, { table, idField, denormColumn }) {
  const noteId = parseInt(req.params.id)
  const userId = req.user.id

  try {
    // Backend writes use the service-role client (the anon client has no
    // user JWT, so RLS rejects bookmark/like inserts and deletes). Every
    // query is scoped by note_id and/or user_id.
    const { data: noteCheck } = await supabaseAdmin
      .from('notes')
      .select('id')
      .eq('id', noteId)
      .eq('status', STATUS.PUBLISHED)
      .is('archived_at', null)
      .maybeSingle()
    if (!noteCheck) {
      return res.status(404).json({ message: 'Note not found.' })
    }
    const { data: existing } = await supabaseAdmin
      .from(table)
      .select('id')
      .eq('note_id', noteId)
      .eq('user_id', userId)
      .maybeSingle()

    if (existing) {
      const { error: deleteError } = await supabaseAdmin
        .from(table)
        .delete()
        .eq('note_id', noteId)
        .eq('user_id', userId)

      if (deleteError) {
        console.error(`${table} delete error:`, deleteError)
        return res.status(500).json({ message: `Could not remove ${table.slice(0, -1)}.` })
      }
    } else {
      const { error: insertError } = await supabaseAdmin
        .from(table)
        .insert({ note_id: noteId, user_id: userId, created_at: new Date().toISOString() })

      if (insertError) {
        if (insertError.code !== '23505') {
          console.error(`${table} insert error:`, insertError)
          return res.status(500).json({ message: `Could not ${table.slice(0, -1)} note.` })
        }
      }

      // Record the like / bookmark in the activity log — only on the
      // "ON" transition (insert), not on the "OFF" transition (delete).
      // Activity_type follows the table name. `writeActivity` uses the
      // service-role client internally (RLS bypass) — the helper never
      // throws, so a log failure won't roll back the toggle.
      const activityType = table === 'likes' ? 'note_liked' : 'note_bookmarked'
      writeActivity(userId, activityType, noteId, null)
    }

    // Read the count AFTER the mutation. There's a small race window
    // between the INSERT/DELETE response and the COUNT query — both go
    // through the PostgREST connection pool, and depending on connection
    // reuse they may or may not see the just-written row. We re-read
    // up to 3 times with a tiny backoff. If all reads agree with the
    // pre-mutation state, we trust them; if any read differs, we trust
    // the most-recent non-zero read. The denormalized column on `notes`
    // is the ultimate source of truth — we fall back to it if the
    // direct count is suspicious (e.g. 0 immediately after an INSERT).
    const preCount = await readCount(table, noteId)
    let count = await readCount(table, noteId)
    for (let attempt = 1; attempt <= 3 && count === preCount; attempt++) {
      await new Promise((r) => setTimeout(r, 25 * attempt))
      count = await readCount(table, noteId)
    }
    // If direct count is 0 after an INSERT (trigger failed silently),
    // fall back to the denormalized column. This is rare but observed.
    if (count === 0 && !existing) {
      const denorm = await readDenorm(noteId, denormColumn)
      if (typeof denorm === 'number') count = denorm
    }

    return res.status(existing ? 200 : 201).json({
      message: existing ? `${idField} removed.` : `Note ${idField}.`,
      [idField]: !existing,
      [denormColumn]: count
    })

  } catch (err) {
    console.error(`${table} toggle error:`, err)
    return res.status(500).json({ message: 'Server error.' })
  }
}

// Maps a file extension to its true MIME type. Browsers don't always
// send a correct/consistent MIME for Office files (some send
// application/octet-stream or application/zip for .docx), so we use the
// extension as the source of truth for Word files. This keeps the row's
// file_type correct and lets the document viewer pick the right renderer.
const EXTENSION_MIME = {
    'pdf': 'application/pdf',
    'doc': 'application/msword',
    'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'dotx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
    'docm': 'application/vnd.ms-word.document.macroEnabled.12',
    'xls': 'application/vnd.ms-excel',
    'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'ppt': 'application/vnd.ms-powerpoint',
    'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'jpg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    'png': 'image/png'
}

// All MIME types we accept for upload.
const ALLOWED_MIMES = [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
    'application/vnd.ms-word.document.macroEnabled.12',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/jpeg',
    'image/png'
]

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 }, // Strictly 10MB hard limit
    fileFilter: (req, file, cb) => {
        // Trust the file extension only. The browser-provided mimetype can
        // lie (e.g. a.exe sent with application/pdf), so an unknown or
        // missing extension is always rejected.
        const name = String(file.originalname || '')
        const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : ''
        const mime = Object.prototype.hasOwnProperty.call(EXTENSION_MIME, ext) ? EXTENSION_MIME[ext] : null
        if (mime && ALLOWED_MIMES.includes(mime)) {
            // Normalize the stored mimetype to our canonical value so the
            // DB row (and the document viewer) always sees a known type.
            file.mimetype = mime
            cb(null, true)
        } else {
            cb(new Error('File type not allowed'), false)
        }
    }
})

const requireContributor = (req, res, next) => {
  if (!['limited', 'verified', 'admin'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Only contributors can upload notes.' })
  }
  next()
}

// POST /api/notes - verified or limited only
// Supports single-file uploads (PDF/Word/PPT/image) AND multi-image
// uploads. Each uploaded file becomes its own note row; all files sent
// in one request share a single `group_id` so a gallery can be grouped.
router.post('/', auth, requireContributor, (req, res, next) => {
  upload.array('file', 10)(req, res, (err) => { if (err) return next(err); next() })
}, async (req, res) => {

  const files = req.files || []
  if (!files.length) {
    return res.status(400).json({ message: 'No file uploaded.' })
  }

  const title = String(req.body.title || '').trim()
  const annotation = String(req.body.annotation || '').trim()
  const { subject_id, school_id, grade_level } = req.body

  if (!title) {
    return res.status(400).json({ message: 'Title is required.' })
  }
  if (!VALID_GRADE_LEVELS.includes(grade_level)) {
    return res.status(400).json({ message: 'A valid grade level is required.' })
  }

  // subject_id is optional. For K-10 / SHS tiers it must map to a real
  // subjects.id. For College uploads there may be no row in `subjects`
  // for the selected program/major (programs live in a separate table),
  // so we allow null rather than send a program ID that violates the
  // FK constraint `notes_subject_id_fkey` (which caused 500s).
  //
  // Strengthening: if a subject_id IS provided, it must be a positive
  // integer. A non-numeric value would make PostgREST guess the column
  // type and could throw — reject it explicitly.
  let parsedSubjectId = null
  if (subject_id !== undefined && subject_id !== null && subject_id !== '') {
    parsedSubjectId = parseInt(subject_id, 10)
    if (Number.isNaN(parsedSubjectId) || parsedSubjectId <= 0) {
      return res.status(400).json({ message: 'Invalid subject_id. It must be a positive integer or omitted for College tier.' })
    }
  }

  let parsedSchoolId = null
  if (school_id !== undefined && school_id !== null && school_id !== '') {
    parsedSchoolId = Number(school_id)
    if (!Number.isInteger(parsedSchoolId) || parsedSchoolId <= 0) {
      return res.status(400).json({ message: 'Invalid school_id. It must be a positive integer or omitted.' })
    }
  }

  if (parsedSubjectId) {
    const { data: subjectRow, error: subjectError } = await supabaseAdmin
      .from('subjects').select('id').eq('id', parsedSubjectId).maybeSingle()
    if (!subjectError && !subjectRow) {
      return res.status(400).json({ message: 'Selected subject was not found.' })
    }
  }
  if (parsedSchoolId) {
    const { data: schoolRow, error: schoolError } = await supabaseAdmin
      .from('schools').select('id').eq('id', parsedSchoolId).maybeSingle()
    if (!schoolError && !schoolRow) {
      return res.status(400).json({ message: 'Selected school was not found.' })
    }
  }

  // All files in this request share one group_id so grouped uploads can
  // be stitched back together (e.g. a multi-page image set). Single
  // uploads still get a group_id (harmless) so the schema stays uniform.
  const groupId = randomUUID()

  // Declared outside try so the catch cleanup can still reach them.
  const createdNotes = []
  const uploadedPaths = []

  try {
    // Upload each file to Supabase Storage and insert a note row per file.
    // If anything fails partway, we clean up the files already uploaded
    // and the DB rows already inserted so no orphans remain.
    for (const file of files) {
      const fileExt = file.originalname.split('.').pop()
      const fileName = `${randomUUID()}.${fileExt}`
      const filePath = `notes/${fileName}`

      // Auth'd backend writes use the service-role client: the anon
      // client carries no user JWT, so storage RLS rejects the upload.
      const { error: storageError } = await supabaseAdmin.storage
        .from('olongnotes')
        .upload(filePath, file.buffer, {
          contentType: file.mimetype,
          // Force Content-Disposition: inline on the public URL so the
          // browser renders PDFs/PPTs/images inside the document-viewer
          // iframe instead of auto-downloading them. Without this,
          // Supabase Storage defaults to "attachment", which triggers
          // a save-as dialog as soon as the iframe loads. This is the
          // same fix that was originally planned in the step-8 UI
          // fixes commit (3978990) but got lost between sessions.
          contentDisposition: 'inline',
          upsert: false
        })

      if (storageError) {
        console.error('Storage upload error:', storageError)
        throw new Error('File upload failed. Please try again.')
      }
      uploadedPaths.push(filePath)

      const { data: urlData } = supabaseAdmin.storage
        .from('olongnotes')
        .getPublicUrl(filePath)
      const fileUrl = urlData.publicUrl

      const { data: note, error: dbError } = await supabaseAdmin
        .from('notes')
        .insert({
          title,
          subject_id: parsedSubjectId,
          school_id: parsedSchoolId,
          grade_level,
          annotation: annotation || null,
          file_url: fileUrl,
          file_type: file.mimetype,
          file_size: file.size,
          user_id: req.user.id,
          status: req.user.role === 'admin' ? STATUS.PUBLISHED : STATUS.PENDING,
          group_id: groupId,
          download_count: 0,
          view_count: 0,
          created_at: new Date().toISOString()
        })
        .select()
        .single()

      if (dbError) {
        console.error('DB insert error:', dbError)
        throw new Error('Could not save note. Please try again.')
      }

      createdNotes.push(note)
    }

    // Record the upload in the activity log for the first created note.
    // Fire-and-forget — the helper never throws, so a log failure won't
    // roll back the upload.
    if (createdNotes[0]) {
      writeActivity(req.user.id, 'note_uploaded', createdNotes[0].id, `Note ${createdNotes[0].id} uploaded by user ${req.user.id}`)
    }

    const isPublished = createdNotes[0] && createdNotes[0].status === STATUS.PUBLISHED
    const label = createdNotes.length > 1 ? `${createdNotes.length} notes` : 'Note'
    return res.status(201).json({
      message: isPublished
        ? `${label} uploaded successfully.`
        : `${label} uploaded successfully. ${createdNotes.length > 1 ? 'They will appear' : 'It will appear'} after admin review.`,
      notes: createdNotes,
      note: createdNotes[0],
      group_id: groupId
    })

  } catch (err) {
    console.error('Upload error:', err)
    // Roll back any note rows already inserted, then remove the files
    // already uploaded to storage so no orphaned rows or files remain.
    if (createdNotes.length) {
      const { error: cleanupError } = await supabaseAdmin
        .from('notes')
        .delete()
        .in('id', createdNotes.map((n) => n.id))
      if (cleanupError) {
        console.error('Upload cleanup error: could not delete created note rows:', cleanupError)
      }
    }
    if (uploadedPaths.length) {
      await supabaseAdmin.storage.from('olongnotes').remove(uploadedPaths).catch(() => {})
    }
    return res.status(500).json({ message: err.message || 'Server error. Please try again.' })
  }
})

// ---------- Private-profile filter ----------
// A user with users.is_private = true hides their notes from people who
// are not the owner or an admin. Same rule routes/users.js applies to the
// profile lists. The flag is not part of the public users projection, so
// the ids are read with the service-role client.
async function privateUserIds() {
  try {
    const { data, error } = await supabaseAdmin
      .from('users')
      .select('id')
      .eq('is_private', true)
    if (error) {
      // Pre-migration database (no is_private column) → nobody is private.
      if (error.code !== '42703' && !/is_private/i.test(error.message || '')) {
        console.error('[notes] private user lookup failed:', error)
      }
      return []
    }
    return (data || []).map((row) => row.id).filter((id) => id != null)
  } catch (err) {
    console.error('[notes] private user lookup exception:', err)
    return []
  }
}

// Returns the caller's users row ({ id, role }) for a valid Bearer token,
// or null. Optional: the feed stays public.
async function optionalViewer(req) {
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

// Author ids whose notes the viewer must not see. Admins get an empty list;
// a private owner keeps their own notes.
async function hiddenAuthorIds(req) {
  const ids = await privateUserIds()
  if (!ids.length) return []
  const viewer = await optionalViewer(req)
  if (viewer && viewer.role === 'admin') return []
  return viewer ? ids.filter((id) => id !== viewer.id) : ids
}

// Category buckets — exact grade_level strings written by the upload form.
const CATEGORY_GRADE_LEVELS = {
  highschool: ['Grade 7', 'Grade 8', 'Grade 9', 'Grade 10'],
  shs: ['Grade 11', 'Grade 12'],
  college: ['College'],
}

// GET /api/notes - public, no auth required
//
// Query params (all optional, combine freely):
//   limit         page size (default 20, max 100)
//   offset        page offset (default 0)
//   school_id     school ID (used by catalog pages)
//   subject_id    subject ID (used by catalog pages)
//   grade_level   exact-grade filter
//   file_type     exact-MIME filter
//   category      school-level bucket: 'highschool' | 'shs' | 'college'.
//                 Any other non-empty value returns 400. Omitted means no
//                 bucket filter (null / other grade_level rows still show).
//   sort          server-side order across the whole result set:
//                 'most-viewed' | 'most-likes' | 'most-downloads'.
//                 Omitted or unknown keeps the legacy newest-first order.
router.get('/', async (req, res) => {
  const { grade_level, file_type, school_id, subject_id, category, sort } = req.query

  // Pagination — default 20 per page, max 100
  const pageLimit = Math.min(parseInt(req.query.limit) || 20, 100)
  const pageOffset = parseInt(req.query.offset) || 0

  // Validate category before touching the database.
  const categoryKey = typeof category === 'string' ? category.trim() : ''
  if (categoryKey && !Object.prototype.hasOwnProperty.call(CATEGORY_GRADE_LEVELS, categoryKey)) {
    return res.status(400).json({
      message: 'category must be one of: highschool, shs, college.'
    })
  }

  try {
    let query = supabase
      .from('notes')
      .select(`
        id,
        title,
        annotation,
        file_url,
        file_type,
        file_size,
        grade_level,
        group_id,
        download_count,
        view_count,
        likes_count,
        bookmarks_count,
        created_at,
        status,
        users!user_id ( user_name ),
        schools ( school_name ),
        subjects ( subject_name )
      `, { count: 'exact' })
      .eq('status', STATUS.PUBLISHED)
      .is('archived_at', null)

    // Server-side sort. Always add deterministic tie-breakers (created_at,
    // then id) so offset pagination cannot duplicate or skip rows on ties.
    // No sort / unknown sort keeps the legacy newest-first order so other
    // callers (school-profile.js, subject-notes.js) are unchanged.
    const sortKey = typeof sort === 'string' ? sort.trim() : ''
    if (sortKey === 'most-viewed') {
      query = query
        .order('view_count', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
    } else if (sortKey === 'most-likes') {
      query = query
        .order('likes_count', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
    } else if (sortKey === 'most-downloads') {
      query = query
        .order('download_count', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
    } else {
      query = query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
    }

    // ID-based filters. (Legacy ?school=/?subject= NAME params were
    // removed — the modern callers send school_id/subject_id, and
    // subject-notes.html reads ?subject=<id> itself then sends
    // subject_id= to this endpoint.)
    if (school_id) query = query.eq('school_id', parseInt(school_id))

    if (grade_level) query = query.eq('grade_level', grade_level)

    if (subject_id) query = query.eq('subject_id', parseInt(subject_id))

    if (file_type) query = query.eq('file_type', file_type)

    // Category bucket: only the exact grade_level strings for the bucket.
    // NULL / other grade_level rows appear only when no category is set.
    if (categoryKey) query = query.in('grade_level', CATEGORY_GRADE_LEVELS[categoryKey])

    // Private profiles: keep their notes out of the public feed. The
    // owner and admins still get them (see hiddenAuthorIds).
    const hiddenIds = await hiddenAuthorIds(req)
    if (hiddenIds.length > 0) {
      query = query.not('user_id', 'in', `(${hiddenIds.join(',')})`)
    }

    // Apply the range once, after all ordering and filters.
    query = query.range(pageOffset, pageOffset + pageLimit - 1)

    const { data: notes, error, count } = await query

    if (error) {
      console.error('Fetch notes error:', error)
      return res.status(500).json({ message: 'Could not fetch notes.' })
    }

    return res.status(200).json({
      notes,
      pagination: {
        total: count,
        limit: pageLimit,
        offset: pageOffset,
        has_more: (pageOffset + pageLimit) < count
      }
    })

  } catch (err) {
    console.error('GET /api/notes error:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// GET /api/notes/group/:groupId - public
// Returns every published note that shares the given group_id (a
// multi-image upload). Ordered by created_at ascending so the gallery
// shows the images in the order they were uploaded. Empty array when
// the group doesn't exist or has no published notes yet.
router.get('/group/:groupId', async (req, res) => {
    const { groupId } = req.params

    try {
        const { data, error } = await supabase
            .from('notes')
            .select(`
        id,
        title,
        annotation,
        file_url,
        file_type,
        file_size,
        grade_level,
        group_id,
        download_count,
        view_count,
        likes_count,
        bookmarks_count,
        created_at,
        status,
        users!user_id ( user_name ),
        schools ( school_name ),
        subjects ( subject_name )
      `)
            .eq('group_id', groupId)
            .eq('status', STATUS.PUBLISHED)
            .is('archived_at', null)
            .order('created_at', { ascending: true })

        if (error) {
            console.error('GET /api/notes/group/:groupId error:', error)
            return res.status(500).json({ message: 'Could not fetch group.' })
        }

        return res.status(200).json(data || [])
    } catch (err) {
        console.error('GET /api/notes/group/:groupId error:', err)
        return res.status(500).json({ message: 'Server error.' })
    }
})

// GET /api/notes/:id - public, increments view_count
//
// If a valid auth token is present, the response also carries
// `viewer_has_liked` and `viewer_has_bookmarked` so the viewer UI can
// pre-set the like/bookmark buttons on page load (otherwise they'd
// always show the inactive state, which is misleading when the user
// has already liked the note). The route stays public — the auth
// token is parsed opportunistically, never required.
router.get('/:id', async (req, res) => {
    const { id } = req.params

    try {
        const { data: note, error } = await supabase
            .from('notes')
            .select(`
        id,
        title,
        annotation,
        file_url,
        file_type,
        file_size,
        grade_level,
        group_id,
        download_count,
        view_count,
        likes_count,
        bookmarks_count,
        created_at,
        status,
        users!user_id ( user_name ),
        schools ( school_name ),
        subjects ( subject_name )
      `)
            .eq('id', parseInt(id))
            .eq('status', STATUS.PUBLISHED)
            .is('archived_at', null)
            .single()

        if (error || !note) {
            return res.status(404).json({ message: 'Note not found.' })
        }

        // Opportunistically resolve the viewer's user id from the JWT
        // if present. Never rejects — unauthenticated viewers see the
        // note without the per-user flags.
        let viewerUserId = null
        const token = getRequestToken(req)
        if (token) {
          const { data: { user: authUser } } = await supabase.auth.getUser(token)
          if (authUser) {
            const { data: profile } = await supabase
              .from('users')
              .select('id')
              .eq('auth_id', authUser.id)
              .single()
            if (profile) viewerUserId = profile.id
          }
        }

        // Run the two "has the viewer done X" lookups in parallel.
        if (viewerUserId) {
          const [{ data: liked }, { data: bookmarked }] = await Promise.all([
            supabase.from('likes').select('id').eq('note_id', note.id).eq('user_id', viewerUserId).maybeSingle(),
            supabase.from('bookmarks').select('id').eq('note_id', note.id).eq('user_id', viewerUserId).maybeSingle(),
          ])
          note.viewer_has_liked = Boolean(liked)
          note.viewer_has_bookmarked = Boolean(bookmarked)
        } else {
          note.viewer_has_liked = false
          note.viewer_has_bookmarked = false
        }

        // Record the view in the activity log — only for authenticated
        // viewers. Anonymous viewers don't pollute the log. Fire-and-forget;
        // never blocks the response.
        if (viewerUserId) {
          writeActivity(viewerUserId, 'note_viewed', note.id, null)
        }

        // Increment view_count — atomic, no race condition
        await supabase.rpc('increment_view_count', { note_id: parseInt(id) })

        return res.status(200).json(note)

    } catch (err) {
        console.error('GET /api/notes/:id error:', err)
        return res.status(500).json({ message: 'Server error.' })
    }
})

// POST /api/notes/:id/like - auth required, toggle
router.post('/:id/like', auth, async (req, res) => {
  return toggleInteraction(req, res, {
    table: 'likes',
    idField: 'liked',
    denormColumn: 'likes_count'
  })
})

// POST /api/notes/:id/bookmark - auth required, toggle
router.post('/:id/bookmark', auth, async (req, res) => {
  return toggleInteraction(req, res, {
    table: 'bookmarks',
    idField: 'bookmarked',
    denormColumn: 'bookmarks_count'
  })
})

// GET /api/notes/:id/download - public, increments download_count
// Respects the owner's privacy settings: private profiles are treated as
// not found for non-owners/non-admins; allow_downloads=false returns 403
// for non-owners/non-admins. No file URL and no count increment happen
// until access succeeds.
router.get('/:id/download', async (req, res) => {
    const noteId = parseInt(req.params.id)
    if (!noteId || Number.isNaN(noteId) || noteId <= 0) {
        return res.status(404).json({ message: 'Note not found.' })
    }

    try {
        const { data: note, error } = await supabaseAdmin
            .from('notes')
            .select('id, file_url, download_count, status, user_id')
            .eq('id', noteId)
            .eq('status', STATUS.PUBLISHED)
            .is('archived_at', null)
            .maybeSingle()

        if (error || !note) {
            return res.status(404).json({ message: 'Note not found.' })
        }

        const viewer = await optionalViewer(req)
        const privileged = Boolean(
          viewer && (viewer.id === note.user_id || viewer.role === 'admin')
        )

        let ownerSettings = { allow_downloads: true, is_private: false }
        if (note.user_id) {
            const { data: settingsRow, error: settingsError } = await supabaseAdmin
                .from('users')
                .select('allow_downloads, is_private')
                .eq('id', note.user_id)
                .maybeSingle()
            if (settingsError) {
                if (settingsError.code !== '42703' && !/does not exist/i.test(settingsError.message || '')) {
                    console.error('[notes] download settings lookup error:', settingsError)
                }
            } else if (settingsRow) {
                ownerSettings = {
                    allow_downloads: settingsRow.allow_downloads !== false,
                    is_private: settingsRow.is_private === true,
                }
            }
        }

        if (ownerSettings.is_private && !privileged) {
            return res.status(404).json({ message: 'Note not found.' })
        }
        if (!ownerSettings.allow_downloads && !privileged) {
            return res.status(403).json({ message: 'Downloads are disabled for this note.' })
        }

        // Increment download count only after access succeeds.
        await supabase.rpc('increment_download_count', { note_id: noteId })

        return res.status(200).json({ file_url: note.file_url })

    } catch (err) {
        console.error('Download error:', err)
        return res.status(500).json({ message: 'Server error.' })
    }
})

// DELETE /api/notes/:id — owner or admin only. Soft-archives the note
// (sets archived_at/archived_by) instead of destroying it. The note and
// its file remain recoverable from the admin Archive tab.
router.delete('/:id', auth, async (req, res) => {
  const noteId = parseInt(req.params.id)

  try {
    const { data: note, error: fetchError } = await supabaseAdmin
      .from('notes')
      .select('id, user_id, archived_at')
      .eq('id', noteId)
      .maybeSingle()

    if (fetchError) {
      console.error('[notes] DELETE /:id fetch error:', fetchError)
      return res.status(500).json({ message: 'Server error.' })
    }
    if (!note || note.archived_at) {
      return res.status(404).json({ message: 'Note not found.' })
    }

    if (note.user_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'You can only delete your own notes.' })
    }

    const { error: updateError } = await supabaseAdmin
      .from('notes')
      .update({ archived_at: new Date().toISOString(), archived_by: req.user.id })
      .eq('id', noteId)
      .is('archived_at', null)

    if (updateError) {
      console.error('[notes] DELETE /:id archive error:', updateError)
      return res.status(500).json({ message: 'Could not archive note.' })
    }

    writeActivity(
      req.user.id,
      'note_deleted',
      noteId,
      `Note ${noteId} archived by ${req.user.role === 'admin' ? 'admin' : 'owner'}`
    )

    return res.status(200).json({ message: 'Note archived.' })

  } catch (err) {
    console.error('Archive error:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// POST /api/notes/:id/report and auth required
router.post('/:id/report', auth, async (req, res) => {
  const noteId = parseInt(req.params.id)
  const reason = req.body?.reason

  if (!reason) {
    return res.status(400).json({ message: 'A reason is required to report a note.' })
  }

  try {
    const { data: noteExists, error: noteCheckError } = await supabase
      .from('notes')
      .select('id')
      .eq('id', noteId)
      .eq('status', STATUS.PUBLISHED)
      .is('archived_at', null)
      .maybeSingle()
    if (noteCheckError || !noteExists) {
      return res.status(404).json({ message: 'Note not found.' })
    }

    const { data: report, error } = await supabaseAdmin
      .from('reports')
      .insert({
        reporter_id: req.user.id,
        target_type: 'note',
        target_id: noteId,
        reason,
        status: STATUS.PENDING,
        created_at: new Date().toISOString()
      })
      .select()
      .single()

    if (error) {
      console.error('Report insert error:', error)
      return res.status(500).json({ message: 'Could not submit report.' })
    }

    // Record the report in the activity log. Fire-and-forget — the
    // user has already been told the report was submitted, so a log
    // failure shouldn't surface a second error.
    writeActivity(req.user.id, 'note_reported', noteId, reason)

    return res.status(201).json({
      message: 'Report submitted. Our team will review it.',
      report_id: report.id
    })

  } catch (err) {
    console.error('Report error:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

module.exports = router



