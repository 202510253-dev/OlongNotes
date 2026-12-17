// ===================== ADMIN =====================
// Phase 5 — admin backend. Mounted at /api/admin (server.js).
//
// Every route requires a signed-in user (auth) AND role === 'admin'
// (adminOnly). All reads/writes use supabaseAdmin (service role) so
// RLS can never hide or block moderation data.
//
// Surface area:
//   GET    /api/admin/stats
//   GET    /api/admin/notes?status=&q=&limit=&offset=
//   PATCH  /api/admin/notes/:id/status
//   DELETE /api/admin/notes/:id
//   GET    /api/admin/reports?status=&target_type=&limit=&offset=
//   PATCH  /api/admin/reports/:id
//   GET    /api/admin/users?q=&role=&status=&limit=&offset=
//   PATCH  /api/admin/users/:id/status
//   PATCH  /api/admin/users/:id/role
//   POST   /api/admin/notes/backfill-inline
//
// Errors are JSON { message } with 400 / 401 / 403 / 404 / 500.

const express = require('express')
const router = express.Router()
const { supabaseAdmin } = require('../supabase')
const auth = require('../middleware/auth')
const adminOnly = require('../middleware/adminOnly')
const { writeActivity } = require('./activities')

// ---------- Constants ----------
const NOTE_STATUSES = ['pending', 'published', 'rejected']
const NOTE_FILTER_STATUSES = [...NOTE_STATUSES, 'all']
const REPORT_STATUSES = ['pending', 'resolved', 'dismissed']
const REPORT_FILTER_STATUSES = [...REPORT_STATUSES, 'all']
const REPORT_TARGET_TYPES = ['note', 'question', 'answer']
const ROLES = ['viewer', 'limited', 'verified', 'admin']
const ASSIGNABLE_ROLES = ['viewer', 'limited', 'verified']
const ACCOUNT_STATUSES = ['active', 'suspended']
const CONTRIBUTOR_ROLES = ['limited', 'verified', 'admin']
const PAGE_LIMIT_DEFAULT = 20
const PAGE_LIMIT_MAX = 100
const ANSWER_PREVIEW_LENGTH = 140

// Child tables that reference notes via note_id and must be cleared before
// deleting a notes row (or the FK blocks the delete). Keep this list in sync
// with the copy in routes/notes.js. Polymorphic reports and activity_log are
// intentionally left alone.
const NOTE_CHILD_TABLES = ['likes', 'bookmarks', 'folder_items']

// Every admin route requires a signed-in admin.
router.use(auth, adminOnly)

// ---------- Helpers ----------

// Parses a positive integer path param. Returns null if missing/invalid.
// Strict: the whole string must be digits (rejects "12abc").
function parseId(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n <= 0) return null
  return n
}

// Parses limit/offset defensively: limit 1..100 (default 20), offset >= 0.
function parsePagination(query) {
  let limit = parseInt(query.limit, 10)
  if (!Number.isFinite(limit) || limit < 1) limit = PAGE_LIMIT_DEFAULT
  if (limit > PAGE_LIMIT_MAX) limit = PAGE_LIMIT_MAX
  let offset = parseInt(query.offset, 10)
  if (!Number.isFinite(offset) || offset < 0) offset = 0
  return { limit, offset }
}

// Trims and caps the search term at 50 characters.
function capQ(raw) {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, 50)
}

// Escapes LIKE wildcards (and the escape char) for an ilike pattern.
function escapeLike(term) {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
}

// Builds a "%term%" pattern for a plain .ilike(column, pattern) filter.
function likePattern(term) {
  return `%${escapeLike(term)}%`
}

// Builds a quoted "%term%" value for a PostgREST .or() filter. Quotes
// protect commas/parentheses in the search text; double quotes and
// control characters are removed first.
function orLikeValue(term) {
  const cleaned = term.replace(/["',()]/g, ' ').replace(/\s+/g, ' ').trim()
  return `"%${escapeLike(cleaned)}%"`
}

// Runs a head-only exact count query. Throws on error so the caller's
// try/catch returns 500 instead of a false zero.
async function countRows(table, applyFilters) {
  let query = supabaseAdmin.from(table).select('id', { count: 'exact', head: true })
  if (applyFilters) query = applyFilters(query)
  const { count, error } = await query
  if (error) {
    console.error(`[admin] count ${table} failed:`, error)
    throw error
  }
  return typeof count === 'number' ? count : 0
}

function pagination(total, limit, offset) {
  return {
    total,
    limit,
    offset,
    has_more: offset + limit < total,
  }
}

// Extracts the storage path from a Supabase public URL for the
// `olongnotes` bucket. Same logic as routes/notes.js.
function parseStoragePath(url) {
  if (!url) return null
  const marker = '/storage/v1/object/public/olongnotes/'
  const idx = url.indexOf(marker)
  if (idx === -1) return null
  return url.slice(idx + marker.length) || null
}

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

// ---------- GET /api/admin/stats ----------
// Optional ?range=7|30|90 (default 30). Returns the Phase 5 global counts
// unchanged plus the analytics block for the dashboard: UTC daily series,
// engagement sums, report targets, top subjects and top notes.
// Aggregation happens in Node over paginated reads (1000-row pages). If data
// volume grows, move it to a Postgres RPC (see handoff, open gaps).
const STATS_RANGES = ['7', '30', '90']
const STATS_PAGE_SIZE = 1000
const STATS_ROW_CAP = 100000 // per table; hitting it fails the request (500)
const DAY_MS = 24 * 60 * 60 * 1000

function numOrZero(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function embeddedValue(embed, key) {
  const row = Array.isArray(embed) ? embed[0] : embed
  const value = row && row[key]
  return typeof value === 'string' && value.trim() ? value : null
}

// Reads created_at values at/after startIso in 1,000-row pages. Throws on a
// query error or when the safety cap is reached so the route returns 500
// instead of a silently truncated series.
async function fetchCreatedSince(table, startIso) {
  const rows = []
  let from = 0
  for (;;) {
    const { data, error } = await supabaseAdmin
      .from(table)
      .select('created_at')
      .gte('created_at', startIso)
      .order('created_at', { ascending: true })
      .range(from, from + STATS_PAGE_SIZE - 1)
    if (error) {
      console.error(`[admin] stats series (${table}) failed:`, error)
      throw error
    }
    const page = Array.isArray(data) ? data : []
    for (const row of page) rows.push(row)
    if (page.length < STATS_PAGE_SIZE) return rows
    if (rows.length >= STATS_ROW_CAP) {
      console.error(`[admin] stats series (${table}) hit the ${STATS_ROW_CAP}-row cap`)
      throw new Error(`Stats series row cap reached for ${table}`)
    }
    from += STATS_PAGE_SIZE
  }
}

// Reads published-note metric columns + subject label in 1,000-row pages.
async function fetchPublishedNoteMetrics() {
  const rows = []
  let from = 0
  for (;;) {
    const { data, error } = await supabaseAdmin
      .from('notes')
      .select('subject_id, view_count, download_count, likes_count, bookmarks_count, subjects ( subject_name )')
      .eq('status', 'published')
      .order('id', { ascending: true })
      .range(from, from + STATS_PAGE_SIZE - 1)
    if (error) {
      console.error('[admin] stats published notes failed:', error)
      throw error
    }
    const page = Array.isArray(data) ? data : []
    for (const row of page) rows.push(row)
    if (page.length < STATS_PAGE_SIZE) return rows
    if (rows.length >= STATS_ROW_CAP) {
      console.error(`[admin] stats published notes hit the ${STATS_ROW_CAP}-row cap`)
      throw new Error('Stats published notes row cap reached')
    }
    from += STATS_PAGE_SIZE
  }
}

async function oldestPendingAt(table) {
  const { data, error } = await supabaseAdmin
    .from(table)
    .select('created_at')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(1)
  if (error) {
    console.error(`[admin] stats oldest pending (${table}) failed:`, error)
    throw error
  }
  const row = Array.isArray(data) ? data[0] : null
  return row && typeof row.created_at === 'string' ? row.created_at : null
}

router.get('/stats', async (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
  res.setHeader('Pragma', 'no-cache')

  const rawRange = req.query.range
  let range = 30
  if (rawRange !== undefined) {
    if (typeof rawRange !== 'string' || !STATS_RANGES.includes(rawRange)) {
      return res.status(400).json({ message: 'Invalid range. Must be one of: 7, 30, 90.' })
    }
    range = Number(rawRange)
  }

  try {
    const now = new Date()
    const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    const startMs = todayStart - (range - 1) * DAY_MS
    const startIso = new Date(startMs).toISOString()

    const [
      usersTotal,
      usersAdmins,
      usersContributors,
      usersActive,
      usersSuspended,
      roleViewer,
      roleLimited,
      roleVerified,
      roleAdmin,
      notesPublished,
      notesPending,
      notesRejected,
      questions,
      answers,
      reportsPending,
      reportsResolved,
      reportsDismissed,
      reportsByNote,
      reportsByQuestion,
      reportsByAnswer,
      schools,
      subjects,
      notesOldestPending,
      reportsOldestPending,
      publishedNotes,
      usersRows,
      notesRows,
      questionsRows,
      answersRows,
      reportsRows,
      topNoteRows,
    ] = await Promise.all([
      countRows('users'),
      countRows('users', (q) => q.eq('role', 'admin')),
      countRows('users', (q) => q.in('role', CONTRIBUTOR_ROLES)),
      countRows('users', (q) => q.eq('account_status', 'active')),
      countRows('users', (q) => q.eq('account_status', 'suspended')),
      countRows('users', (q) => q.eq('role', 'viewer')),
      countRows('users', (q) => q.eq('role', 'limited')),
      countRows('users', (q) => q.eq('role', 'verified')),
      countRows('users', (q) => q.eq('role', 'admin')),
      countRows('notes', (q) => q.eq('status', 'published')),
      countRows('notes', (q) => q.eq('status', 'pending')),
      countRows('notes', (q) => q.eq('status', 'rejected')),
      countRows('questions'),
      countRows('answers'),
      countRows('reports', (q) => q.eq('status', 'pending')),
      countRows('reports', (q) => q.eq('status', 'resolved')),
      countRows('reports', (q) => q.eq('status', 'dismissed')),
      countRows('reports', (q) => q.eq('target_type', 'note')),
      countRows('reports', (q) => q.eq('target_type', 'question')),
      countRows('reports', (q) => q.eq('target_type', 'answer')),
      countRows('schools'),
      countRows('subjects'),
      oldestPendingAt('notes'),
      oldestPendingAt('reports'),
      fetchPublishedNoteMetrics(),
      fetchCreatedSince('users', startIso),
      fetchCreatedSince('notes', startIso),
      fetchCreatedSince('questions', startIso),
      fetchCreatedSince('answers', startIso),
      fetchCreatedSince('reports', startIso),
      supabaseAdmin
        .from('notes')
        .select('id, title, view_count, download_count, likes_count, bookmarks_count, users ( user_name )')
        .eq('status', 'published')
        .order('view_count', { ascending: false })
        .order('download_count', { ascending: false })
        .order('id', { ascending: false })
        .limit(5)
        .then(({ data, error }) => {
          if (error) {
            console.error('[admin] stats top notes failed:', error)
            throw error
          }
          return Array.isArray(data) ? data : []
        }),
    ])

    // ---- UTC daily series (zero-filled, oldest -> newest) ----
    const buckets = new Map()
    for (let i = 0; i < range; i++) {
      const key = new Date(startMs + i * DAY_MS).toISOString().slice(0, 10)
      buckets.set(key, { date: key, users: 0, notes: 0, questions: 0, answers: 0, reports: 0 })
    }
    const addToSeries = (rows, key) => {
      for (const row of rows) {
        if (!row || typeof row.created_at !== 'string') continue
        const d = new Date(row.created_at)
        if (Number.isNaN(d.getTime())) continue
        const bucket = buckets.get(d.toISOString().slice(0, 10))
        if (bucket) bucket[key] += 1
      }
    }
    addToSeries(usersRows, 'users')
    addToSeries(notesRows, 'notes')
    addToSeries(questionsRows, 'questions')
    addToSeries(answersRows, 'answers')
    addToSeries(reportsRows, 'reports')
    const series = Array.from(buckets.values())

    // ---- Engagement sums + subject aggregation over published notes ----
    const engagement = { views: 0, downloads: 0, likes: 0, bookmarks: 0 }
    const subjectCounts = new Map()
    for (const row of publishedNotes) {
      engagement.views += numOrZero(row.view_count)
      engagement.downloads += numOrZero(row.download_count)
      engagement.likes += numOrZero(row.likes_count)
      engagement.bookmarks += numOrZero(row.bookmarks_count)
      if (row.subject_id === null || row.subject_id === undefined) continue
      const key = String(row.subject_id)
      const existing = subjectCounts.get(key)
      if (existing) {
        existing.count += 1
      } else {
        subjectCounts.set(key, {
          subject_id: row.subject_id,
          subject_name: embeddedValue(row.subjects, 'subject_name') || 'Unknown subject',
          count: 1,
        })
      }
    }
    const topSubjects = Array.from(subjectCounts.values())
      .sort((a, b) => (b.count - a.count) || a.subject_name.localeCompare(b.subject_name))
      .slice(0, 5)

    const topNotes = topNoteRows.map((n) => ({
      id: n.id,
      title: typeof n.title === 'string' && n.title ? n.title : 'Untitled note',
      user_name: embeddedValue(n.users, 'user_name') || 'Unknown',
      views: numOrZero(n.view_count),
      downloads: numOrZero(n.download_count),
      likes: numOrZero(n.likes_count),
      bookmarks: numOrZero(n.bookmarks_count),
    }))

    return res.status(200).json({
      range,
      generated_at: new Date().toISOString(),
      users: {
        total: usersTotal,
        admins: usersAdmins,
        contributors: usersContributors,
        active: usersActive,
        suspended: usersSuspended,
        by_role: { viewer: roleViewer, limited: roleLimited, verified: roleVerified, admin: roleAdmin },
      },
      notes: {
        published: notesPublished,
        pending: notesPending,
        rejected: notesRejected,
        all: notesPublished + notesPending + notesRejected,
        oldest_pending_at: notesOldestPending,
        engagement,
      },
      questions,
      answers,
      reports: {
        pending: reportsPending,
        resolved: reportsResolved,
        dismissed: reportsDismissed,
        all: reportsPending + reportsResolved + reportsDismissed,
        oldest_pending_at: reportsOldestPending,
        by_target: { note: reportsByNote, question: reportsByQuestion, answer: reportsByAnswer },
      },
      schools,
      subjects,
      series,
      top_subjects: topSubjects,
      top_notes: topNotes,
    })
  } catch (err) {
    console.error('[admin] GET /stats error:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- GET /api/admin/notes ----------
// status: pending (default) | published | rejected | all
// q: searches title (ilike, capped at 50 chars)
router.get('/notes', async (req, res) => {
  const status = String(req.query.status || 'pending').toLowerCase()
  if (!NOTE_FILTER_STATUSES.includes(status)) {
    return res.status(400).json({ message: 'Invalid status. Must be one of: pending, published, rejected, all.' })
  }
  const q = capQ(req.query.q)
  const { limit, offset } = parsePagination(req.query)

  try {
    let query = supabaseAdmin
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
        status,
        download_count,
        view_count,
        likes_count,
        bookmarks_count,
        created_at,
        user_id,
        subject_id,
        school_id,
        users ( user_name ),
        schools ( school_name ),
        subjects ( subject_name )
      `, { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)

    if (status !== 'all') query = query.eq('status', status)
    if (q) query = query.ilike('title', likePattern(q))

    const [{ data: notes, error, count }, counts] = await Promise.all([
      query,
      Promise.all([
        countRows('notes', (c) => c.eq('status', 'pending')),
        countRows('notes', (c) => c.eq('status', 'published')),
        countRows('notes', (c) => c.eq('status', 'rejected')),
        countRows('notes'),
      ]),
    ])

    if (error) {
      console.error('[admin] GET /notes error:', error)
      return res.status(500).json({ message: 'Could not fetch notes.' })
    }

    const total = typeof count === 'number' ? count : (notes || []).length
    return res.status(200).json({
      notes: notes || [],
      pagination: pagination(total, limit, offset),
      counts: {
        pending: counts[0],
        published: counts[1],
        rejected: counts[2],
        all: counts[3],
      },
    })
  } catch (err) {
    console.error('[admin] GET /notes exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- PATCH /api/admin/notes/:id/status ----------
// body: { status: 'published' | 'rejected' }
router.patch('/notes/:id/status', async (req, res) => {
  const noteId = parseId(req.params.id)
  if (!noteId) return res.status(400).json({ message: 'Invalid note id.' })

  const status = req.body && req.body.status
  if (!['published', 'rejected'].includes(status)) {
    return res.status(400).json({ message: "Invalid status. Must be 'published' or 'rejected'." })
  }

  try {
    const { data: existing, error: fetchError } = await supabaseAdmin
      .from('notes')
      .select('id')
      .eq('id', noteId)
      .maybeSingle()

    if (fetchError) {
      console.error('[admin] PATCH /notes/:id/status fetch error:', fetchError)
      return res.status(500).json({ message: 'Server error.' })
    }
    if (!existing) return res.status(404).json({ message: 'Note not found.' })

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('notes')
      .update({ status })
      .eq('id', noteId)
      .select('id, status')
      .maybeSingle()

    if (updateError || !updated) {
      console.error('[admin] PATCH /notes/:id/status update error:', updateError)
      return res.status(500).json({ message: 'Could not update note status.' })
    }

    return res.status(200).json({
      message: status === 'published' ? 'Note published.' : 'Note rejected.',
      note: { id: updated.id, status: updated.status },
    })
  } catch (err) {
    console.error('[admin] PATCH /notes/:id/status exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- DELETE /api/admin/notes/:id ----------
// Deletes child rows (likes, bookmarks, folder_items), then the notes row,
// then the storage file. Same flow as the owner delete route in
// routes/notes.js (row first, then storage cleanup).
router.delete('/notes/:id', async (req, res) => {
  const noteId = parseId(req.params.id)
  if (!noteId) return res.status(400).json({ message: 'Invalid note id.' })

  try {
    const { data: note, error: fetchError } = await supabaseAdmin
      .from('notes')
      .select('id, file_url')
      .eq('id', noteId)
      .maybeSingle()

    if (fetchError) {
      console.error('[admin] DELETE /notes/:id fetch error:', fetchError)
      return res.status(500).json({ message: 'Server error.' })
    }
    if (!note) return res.status(404).json({ message: 'Note not found.' })

    const childrenCleared = await deleteNoteChildren(noteId, 'admin')
    if (!childrenCleared) {
      return res.status(500).json({ message: 'Could not delete note.' })
    }

    const { error: deleteError } = await supabaseAdmin
      .from('notes')
      .delete()
      .eq('id', noteId)

    if (deleteError) {
      console.error('[admin] DELETE /notes/:id delete error:', deleteError)
      return res.status(500).json({ message: 'Could not delete note.' })
    }

    let storageCleanup = true
    if (note.file_url) {
      const filePath = parseStoragePath(note.file_url)
      if (filePath) {
        const { error: storageError } = await supabaseAdmin.storage
          .from('olongnotes')
          .remove([filePath])
        if (storageError) {
          console.error('[admin] Storage delete error — file may be orphaned:', storageError)
          console.error('[admin] Orphaned path:', filePath)
          storageCleanup = false
        }
      } else {
        console.warn('[admin] Could not parse storage path from URL — file not deleted:', note.file_url)
        storageCleanup = false
      }
    }

    writeActivity(
      req.user.id,
      'note_deleted',
      noteId,
      `Note ${noteId} deleted by admin`
    )

    return res.status(200).json({
      message: storageCleanup
        ? 'Note deleted successfully.'
        : 'Note deleted, but the stored file could not be removed. Check the server log.',
      storage_cleanup: storageCleanup,
    })
  } catch (err) {
    console.error('[admin] DELETE /notes/:id exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- GET /api/admin/reports ----------
// status: pending (default) | resolved | dismissed | all
// target_type: note | question | answer (optional)
router.get('/reports', async (req, res) => {
  const status = String(req.query.status || 'pending').toLowerCase()
  if (!REPORT_FILTER_STATUSES.includes(status)) {
    return res.status(400).json({ message: 'Invalid status. Must be one of: pending, resolved, dismissed, all.' })
  }
  const targetType = req.query.target_type ? String(req.query.target_type).toLowerCase() : ''
  if (targetType && !REPORT_TARGET_TYPES.includes(targetType)) {
    return res.status(400).json({ message: 'Invalid target_type. Must be one of: note, question, answer.' })
  }
  const { limit, offset } = parsePagination(req.query)

  try {
    let query = supabaseAdmin
      .from('reports')
      .select('id, reporter_id, target_type, target_id, reason, status, resolved_by, resolved_at, created_at', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)

    if (status !== 'all') query = query.eq('status', status)
    if (targetType) query = query.eq('target_type', targetType)

    const [{ data: rows, error, count }, counts] = await Promise.all([
      query,
      Promise.all([
        countRows('reports', (c) => c.eq('status', 'pending')),
        countRows('reports', (c) => c.eq('status', 'resolved')),
        countRows('reports', (c) => c.eq('status', 'dismissed')),
        countRows('reports'),
      ]),
    ])

    if (error) {
      console.error('[admin] GET /reports error:', error)
      return res.status(500).json({ message: 'Could not fetch reports.' })
    }

    const reports = rows || []

    // Collect ids per target type for the hydration queries.
    const noteIds = new Set()
    const questionIds = new Set()
    const answerIds = new Set()
    const reporterIds = new Set()

    for (const r of reports) {
      if (r.reporter_id != null) reporterIds.add(r.reporter_id)
      if (r.target_id == null) continue
      if (r.target_type === 'note') noteIds.add(r.target_id)
      else if (r.target_type === 'question') questionIds.add(r.target_id)
      else if (r.target_type === 'answer') answerIds.add(r.target_id)
    }

    const [reportersRes, notesRes, questionsRes, answersRes] = await Promise.all([
      reporterIds.size
        ? supabaseAdmin.from('users').select('id, user_name').in('id', [...reporterIds])
        : Promise.resolve({ data: [], error: null }),
      noteIds.size
        ? supabaseAdmin.from('notes').select('id, title').in('id', [...noteIds])
        : Promise.resolve({ data: [], error: null }),
      questionIds.size
        ? supabaseAdmin.from('questions').select('id, title').in('id', [...questionIds])
        : Promise.resolve({ data: [], error: null }),
      answerIds.size
        ? supabaseAdmin.from('answers').select('id, question_id, content').in('id', [...answerIds])
        : Promise.resolve({ data: [], error: null }),
    ])

    for (const [label, result] of [
      ['reporters', reportersRes],
      ['notes', notesRes],
      ['questions', questionsRes],
      ['answers', answersRes],
    ]) {
      if (result.error) {
        console.error(`[admin] GET /reports hydration (${label}) error:`, result.error)
        return res.status(500).json({ message: 'Could not load report targets.' })
      }
    }

    const reportersById = {}
    for (const u of reportersRes.data || []) reportersById[u.id] = u

    const notesById = {}
    for (const n of notesRes.data || []) notesById[n.id] = n

    const questionsById = {}
    for (const q of questionsRes.data || []) questionsById[q.id] = q

    const answersById = {}
    for (const a of answersRes.data || []) answersById[a.id] = a

    const hydrated = reports.map((r) => {
      const reporter = reportersById[r.reporter_id] || null
      let target = null

      if (r.target_id != null) {
        if (r.target_type === 'note') {
          const note = notesById[r.target_id]
          if (note) target = { type: 'note', id: note.id, title: note.title || '' }
        } else if (r.target_type === 'question') {
          const question = questionsById[r.target_id]
          if (question) {
            target = { type: 'question', id: question.id, question_id: question.id, title: question.title || '' }
          }
        } else if (r.target_type === 'answer') {
          const answer = answersById[r.target_id]
          if (answer) {
            const content = typeof answer.content === 'string' ? answer.content : ''
            const preview = content.length > ANSWER_PREVIEW_LENGTH
              ? content.slice(0, ANSWER_PREVIEW_LENGTH) + '…'
              : content
            target = {
              type: 'answer',
              id: answer.id,
              question_id: answer.question_id,
              content_preview: preview,
            }
          }
        }
      }

      return {
        ...r,
        reporter: reporter ? { id: reporter.id, user_name: reporter.user_name } : null,
        target,
      }
    })

    const total = typeof count === 'number' ? count : reports.length
    return res.status(200).json({
      reports: hydrated,
      pagination: pagination(total, limit, offset),
      counts: {
        pending: counts[0],
        resolved: counts[1],
        dismissed: counts[2],
        all: counts[3],
      },
    })
  } catch (err) {
    console.error('[admin] GET /reports exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- PATCH /api/admin/reports/:id ----------
// body: { status: 'resolved' | 'dismissed' }
router.patch('/reports/:id', async (req, res) => {
  const reportId = parseId(req.params.id)
  if (!reportId) return res.status(400).json({ message: 'Invalid report id.' })

  const status = req.body && req.body.status
  if (!['resolved', 'dismissed'].includes(status)) {
    return res.status(400).json({ message: "Invalid status. Must be 'resolved' or 'dismissed'." })
  }

  try {
    const { data: existing, error: fetchError } = await supabaseAdmin
      .from('reports')
      .select('id, status')
      .eq('id', reportId)
      .maybeSingle()

    if (fetchError) {
      console.error('[admin] PATCH /reports/:id fetch error:', fetchError)
      return res.status(500).json({ message: 'Server error.' })
    }
    if (!existing) return res.status(404).json({ message: 'Report not found.' })
    if (existing.status !== 'pending') {
      return res.status(400).json({ message: 'Only pending reports can be resolved or dismissed.' })
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('reports')
      .update({
        status,
        resolved_by: req.user.id,
        resolved_at: new Date().toISOString(),
      })
      .eq('id', reportId)
      .eq('status', 'pending')
      .select('id, status, resolved_by, resolved_at')
      .maybeSingle()

    if (updateError) {
      console.error('[admin] PATCH /reports/:id update error:', updateError)
      // 23514 = CHECK constraint violation. The reports.status CHECK must
      // allow 'resolved' and 'dismissed' — see handoff/phase5-admin-migration.sql.
      if (updateError.code === '23514') {
        return res.status(400).json({
          message: "Could not update report status. The reports.status constraint must allow 'resolved' and 'dismissed' — run handoff/phase5-admin-migration.sql in Supabase.",
        })
      }
      return res.status(500).json({ message: 'Could not update report.' })
    }
    if (!updated) {
      return res.status(400).json({ message: 'Only pending reports can be resolved or dismissed.' })
    }

    return res.status(200).json({
      message: status === 'resolved' ? 'Report resolved.' : 'Report dismissed.',
      report: updated,
    })
  } catch (err) {
    console.error('[admin] PATCH /reports/:id exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- GET /api/admin/users ----------
// q: user_name or email (ilike, capped at 50 chars)
// role: viewer | limited | verified | admin (optional)
// status: active | suspended (optional)
router.get('/users', async (req, res) => {
  const q = capQ(req.query.q)
  const role = req.query.role ? String(req.query.role).toLowerCase() : ''
  if (role && !ROLES.includes(role)) {
    return res.status(400).json({ message: 'Invalid role. Must be one of: viewer, limited, verified, admin.' })
  }
  const status = req.query.status ? String(req.query.status).toLowerCase() : ''
  if (status && !ACCOUNT_STATUSES.includes(status)) {
    return res.status(400).json({ message: 'Invalid status. Must be one of: active, suspended.' })
  }
  const { limit, offset } = parsePagination(req.query)

  // The live users table may not have a `points` column yet (checked
  // 2026-12-17: it does not). Try the full safe projection first; on a
  // missing-column error retry without points and fill 0 so the shape
  // stays stable. Never selects credentials.
  const buildUsersQuery = (columns) => {
    let query = supabaseAdmin
      .from('users')
      .select(columns, { count: 'exact' })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1)
    if (q) {
      const value = orLikeValue(q)
      query = query.or(`user_name.ilike.${value},email.ilike.${value}`)
    }
    if (role) query = query.eq('role', role)
    if (status) query = query.eq('account_status', status)
    return query
  }

  try {
    const [initial, counts] = await Promise.all([
      buildUsersQuery('id, user_name, email, role, account_status, school_id, points, created_at, avatar_url'),
      Promise.all([
        countRows('users', (c) => c.eq('role', 'viewer')),
        countRows('users', (c) => c.eq('role', 'limited')),
        countRows('users', (c) => c.eq('role', 'verified')),
        countRows('users', (c) => c.eq('role', 'admin')),
        countRows('users', (c) => c.eq('account_status', 'active')),
        countRows('users', (c) => c.eq('account_status', 'suspended')),
      ]),
    ])
    let users = initial.data
    let error = initial.error
    let count = initial.count

    if (error && (error.code === '42703' || /points/i.test(error.message || ''))) {
      const retry = await buildUsersQuery('id, user_name, email, role, account_status, school_id, created_at, avatar_url')
      if (!retry.error) {
        users = (retry.data || []).map((u) => ({ ...u, points: 0 }))
        error = null
        count = retry.count
      }
    }

    if (error) {
      console.error('[admin] GET /users error:', error)
      return res.status(500).json({ message: 'Could not fetch users.' })
    }

    const total = typeof count === 'number' ? count : (users || []).length
    return res.status(200).json({
      users: users || [],
      pagination: pagination(total, limit, offset),
      counts: {
        roles: { viewer: counts[0], limited: counts[1], verified: counts[2], admin: counts[3] },
        statuses: { active: counts[4], suspended: counts[5] },
      },
    })
  } catch (err) {
    console.error('[admin] GET /users exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- PATCH /api/admin/users/:id/status ----------
// body: { status: 'active' | 'suspended' }
router.patch('/users/:id/status', async (req, res) => {
  const userId = parseId(req.params.id)
  if (!userId) return res.status(400).json({ message: 'Invalid user id.' })

  const status = req.body && req.body.status
  if (!ACCOUNT_STATUSES.includes(status)) {
    return res.status(400).json({ message: "Invalid status. Must be 'active' or 'suspended'." })
  }

  try {
    const { data: target, error: fetchError } = await supabaseAdmin
      .from('users')
      .select('id, user_name, role, account_status')
      .eq('id', userId)
      .maybeSingle()

    if (fetchError) {
      console.error('[admin] PATCH /users/:id/status fetch error:', fetchError)
      return res.status(500).json({ message: 'Server error.' })
    }
    if (!target) return res.status(404).json({ message: 'User not found.' })

    if (target.id === req.user.id) {
      return res.status(400).json({ message: 'You cannot change the status of your own account.' })
    }
    if (target.role === 'admin') {
      return res.status(400).json({ message: 'Admin accounts cannot be suspended here.' })
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('users')
      .update({ account_status: status })
      .eq('id', userId)
      .select('id, user_name, role, account_status')
      .maybeSingle()

    if (updateError || !updated) {
      console.error('[admin] PATCH /users/:id/status update error:', updateError)
      return res.status(500).json({ message: 'Could not update account status.' })
    }

    return res.status(200).json({
      message: status === 'suspended' ? 'Account suspended.' : 'Account reactivated.',
      user: updated,
    })
  } catch (err) {
    console.error('[admin] PATCH /users/:id/status exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- PATCH /api/admin/users/:id/role ----------
// body: { role: 'viewer' | 'limited' | 'verified' }
// Admin is DB-only: it cannot be granted or removed through the API.
router.patch('/users/:id/role', async (req, res) => {
  const userId = parseId(req.params.id)
  if (!userId) return res.status(400).json({ message: 'Invalid user id.' })

  const role = req.body && req.body.role
  if (!ASSIGNABLE_ROLES.includes(role)) {
    return res.status(400).json({ message: 'Invalid role. Must be one of: viewer, limited, verified.' })
  }

  try {
    const { data: target, error: fetchError } = await supabaseAdmin
      .from('users')
      .select('id, user_name, role, account_status')
      .eq('id', userId)
      .maybeSingle()

    if (fetchError) {
      console.error('[admin] PATCH /users/:id/role fetch error:', fetchError)
      return res.status(500).json({ message: 'Server error.' })
    }
    if (!target) return res.status(404).json({ message: 'User not found.' })

    if (target.id === req.user.id) {
      return res.status(400).json({ message: 'You cannot change the role of your own account.' })
    }
    if (target.role === 'admin') {
      return res.status(400).json({ message: 'Admin accounts cannot be changed here.' })
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('users')
      .update({ role })
      .eq('id', userId)
      .select('id, user_name, role, account_status')
      .maybeSingle()

    if (updateError || !updated) {
      console.error('[admin] PATCH /users/:id/role update error:', updateError)
      return res.status(500).json({ message: 'Could not update role.' })
    }

    return res.status(200).json({ message: 'Role updated.', user: updated })
  } catch (err) {
    console.error('[admin] PATCH /users/:id/role exception:', err)
    return res.status(500).json({ message: 'Server error.' })
  }
})

// ---------- POST /api/admin/notes/backfill-inline ----------
// Moved from POST /api/notes/admin/backfill-inline (same handler, same
// behavior). Re-uploads every published note's storage object with
// Content-Disposition: inline so document-viewer.html renders it in the
// iframe instead of auto-downloading. Idempotent.
// Body: { dryRun?: boolean }. Dry-run unless the body explicitly says
// { dryRun: false }: a missing body, `{}`, and { dryRun: true } do no
// writes; only an explicit boolean { dryRun: false } writes.
router.post('/notes/backfill-inline', async (req, res) => {
  const dryRun = !req.body || req.body.dryRun !== false

  const { data: notes, error } = await supabaseAdmin
    .from('notes')
    .select('id, file_url, file_type')
    .eq('status', 'published')
  if (error) {
    console.error('[admin] backfill-inline list error:', error)
    return res.status(500).json({ message: 'Failed to list notes.' })
  }

  const results = []
  for (const note of notes || []) {
    const path = parseStoragePath(note.file_url)
    if (!path) {
      results.push({ id: note.id, status: 'skipped', reason: 'no-storage-path' })
      continue
    }
    if (dryRun) {
      results.push({ id: note.id, path, status: 'would-update' })
      continue
    }
    const { data: blob, error: dlErr } = await supabaseAdmin.storage
      .from('olongnotes')
      .download(path)
    if (dlErr || !blob) {
      results.push({ id: note.id, path, status: 'failed', error: (dlErr && dlErr.message) || 'download-failed' })
      continue
    }
    const buf = Buffer.from(await blob.arrayBuffer())
    const { error: upErr } = await supabaseAdmin.storage
      .from('olongnotes')
      .update(path, buf, {
        contentType: note.file_type || 'application/octet-stream',
        contentDisposition: 'inline',
        upsert: true,
      })
    if (upErr) {
      results.push({ id: note.id, path, status: 'failed', error: upErr.message })
    } else {
      results.push({ id: note.id, path, status: 'updated' })
    }
  }

  const summary = {
    total: results.length,
    updated: results.filter((r) => r.status === 'updated').length,
    failed: results.filter((r) => r.status === 'failed').length,
    skipped: results.filter((r) => r.status === 'skipped').length,
    wouldUpdate: results.filter((r) => r.status === 'would-update').length,
    dryRun,
  }
  res.json({ summary, results })
})

module.exports = router
