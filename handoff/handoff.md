# Handoff — OlongNotes

Living handoff + architecture reference. Read this first when starting a
new session; update it before ending one. Keep the checkboxes current
(`[x]` done, `[~]` in progress, `[ ]` not started, `[!]` blocked).

> Baseline written 2026-12-17 from a full read of the repository on
> branch `main` at commit `6343731`. No application code was changed to
> write it. When this file and the code disagree, the code wins — fix
> this file.

---

## Current phase (started 2026-12-17)

### Goal

**No active development phase.** Nothing is half-written. Phase 5 admin
is complete, including the dashboard analytics overview (commit
`e5671b3`). This file records the architecture and the open gaps so the
next session can start any task without re-reading every file.

### Where things stand

**Auth & accounts**
- [x] Email/password register + login (`routes/auth.js`, rate-limited)
- [x] Session in HttpOnly cookie `olongnotes_session` (no tokens in JS)
- [x] `GET /api/auth/me`, `POST /api/auth/session` (for Google OAuth),
      `POST /api/auth/refresh`, `POST /api/auth/logout`,
      `POST /api/auth/change-password`, `POST /api/auth/signout-all`
- [x] Google OAuth via Supabase PKCE on the client
      (`public/js/auth-gateway.js`) → tokens stored server-side in cookie
- [x] Auto-provision `users` row on first login / first protected call
      (`ensureProfile`, default role `viewer`)
- [x] Suspended accounts blocked at the auth middleware (`403`)
- [x] `api.js` 401 handling: one shared cookie refresh, retry once,
      clear UI login only when the refresh is rejected
- [ ] Password reset / forgot-password flow (no route in this repo)
- [ ] 2FA, email change, account deletion (profile UI says "Coming soon")
- [x] Admin UI for changing roles / suspending users
      (`public/admin.html` Users tab; the `admin` role stays DB-only)

**Notes**
- [x] Multi-file upload (max 10 files, 10 MB each) → Supabase Storage
      bucket `olongnotes` under `notes/`; one row per file sharing a
      `group_id` (`POST /api/notes`, `routes/notes.js`)
- [x] Non-admin uploads land as `status: 'pending'`; admin uploads are
      auto-published (`published`)
- [x] Public feed with filters (`school_id`, `subject_id`, `grade_level`,
      `file_type`), pagination, private-profile hiding
- [x] Group read (`GET /api/notes/group/:groupId`), detail
      (`GET /api/notes/:id`, increments `view_count`, viewer flags),
      like/bookmark toggle, download URL + count, delete (owner/admin,
      cleans storage), report
- [x] Admin backfill route (`POST /api/admin/notes/backfill-inline`,
      moved from `/api/notes/admin/backfill-inline`)
- [x] Pending-note approval / rejection (`PATCH /api/admin/notes/:id/status`,
      Notes tab in `admin.html`)

**Q&A (community)**
- [x] Ask question (`POST /api/questions`, roles
      `limited`/`verified`/`admin`, +2 points, activity `question_asked`)
- [x] Feed with filters, tabs, server-side sort, pagination
- [x] Trending subjects, question detail with answers + tags
- [x] Like question / like answer toggles, answer (not on own question),
      accept answer (asker only, +10 points via RPC `accept_answer`)
- [x] Edit/delete question (owner/admin), delete answer (answer owner,
      question asker, or admin), report question / answer
- [x] Dedicated pages `question.html` (detail) and `answer.html`
      (answer composer)

**Profiles, collections, activity**
- [x] Profile read (private-profile gating, settings, per-user
      notes/questions/answers/stats/activities)
- [x] Profile update (username, bio, location, strand, school_id,
      grade_level; owner/admin)
- [x] Avatar + banner upload (`avatars/{userId}/`, `banners/{userId}/`,
      5 MB, JPG/PNG/WebP)
- [x] Privacy + notification settings (`/api/users/me/settings`),
      JSON export (`/api/users/me/export`)
- [x] Bookmarks list (`/api/users/me/bookmarks`), folders/collections
      CRUD (`/api/folders/*`, `/api/users/me/folders`)
- [x] Recent activities feed (`GET /api/activities`, note targets only)
- [ ] Notifications delivery, followers, and the other "Coming soon"
      settings toggles (columns exist, features do not)

**Catalog & public pages**
- [x] Schools, subjects (K-10 / senior high / college), programs,
      program categories, featured notes (`routes/catalog.js` at `/api`)
- [x] Public stats (`/api/stats`), public config (`/api/config`)
- [x] `subjects.html` → `subject-notes.html`, `schools.html` →
      `school-profile.html`, `notes.html` (all notes), `community.html`
      (Q&A feed), `document-viewer.html`, `profile.html`,
      `recent-activities.html`, `about.html`, `index.html`

**Admin (Phase 5)**
- [x] `routes/admin.js` — auth + adminOnly; stats, notes moderation
      (list / approve / reject / delete + storage cleanup), reports
      (list / resolve / dismiss), users (list / role / status),
      backfill-inline moved under `/api/admin`
- [x] `public/admin.html` + `public/js/admin.js` + `public/css/admin.css`
      — real dashboard (stats, Notes / Reports / Users tabs, admin gate)
- [x] Moderation queue for `reports` rows (with target hydration)
- [x] Note approval endpoint (`PATCH /api/admin/notes/:id/status`)
- [x] `reports` resolver columns (`resolved_by`, `resolved_at`) exist
      live and resolve/dismiss works; `handoff/phase5-admin-migration.sql`
      is an idempotent, transactional reference for environments that
      already have `public.reports` and `public.users`
- [x] Admin nav link added in `script.js` (`applyRole` → `syncAdminLinks`),
      shown only when the signed-in user's role is `admin`
- [x] `GET /api/admin/stats` upgraded to a moderation analytics overview:
      `?range=7|30|90` (default 30), users (active/suspended/by role),
      notes (all/oldest pending/engagement totals), reports
      (resolved/dismissed/all/oldest pending/by target), UTC daily
      `series`, `top_subjects`, and `top_notes`. Dashboard rebuilt with
      pure SVG/CSS charts, needs-attention cards, range switch, and
      contextual empty states; analytics computed in Node from paginated
      row fetches.

**Housekeeping / quality**
- [ ] Automated tests: none in the repo (no test script, no test
      folder). Verification is manual + `node --check` for syntax.
- [ ] README drift: it still describes roles `student`/`contributor`/
      `admin`, "JWT in localStorage" auth, and omits newer routes
      (`/api/stats`, `/api/config`, `/api/folders` details, `/me/*`)
- [ ] Stale backups in the served folder:
      `public/index.html.phase4-backup`, `public/js/script.js.phase4-backup`
- [ ] `contributors.html` still shows static/mock contributors (only
      `api.js`, `auth-drawer.js`, `script.js` load)
- [ ] A few nav links are `#` placeholders; older pages still carry
      footer year 2025
- [ ] CSS comment mojibake (cosmetic, e.g. `answer-page.css` header)

### Files involved

- `server.js` — Express 5 app entry, security headers, CORS, route
  mounts, `/health`, global error handler
- `supabase.js` — anon client (`supabase`) + service-role client
  (`supabaseAdmin`)
- `middleware/auth.js` — auth middleware + `ensureProfile`
- `middleware/session-cookie.js` — HttpOnly cookie read/write/token
  extraction
- `middleware/adminOnly.js` — strict `role === 'admin'` guard (applied
  by `routes/admin.js` to every `/api/admin` route)
- `routes/*.js` — one router per domain (see API reference below)
- `public/*.html`, `public/js/*.js`, `public/css/*.css` — static
  frontend, no build step
- `handoff/handoff.md` — this file

### Recent history (from `git log`, newest first)

- `e5671b3` Add admin dashboard analytics overview and charts
- `6343731` Share one cookie refresh between api.js and auth-gateway.js
- `24436f2` Renew an expired session once, then clear the UI login on a
  real 401
- `3412d67` Keep the Supabase session in memory so getSession() returns it
- `bf514a0` Add safe rich-text display and a working emoji picker
- `81f0a7f` Create questions and answers with the service-role client
- `e5b484b` Keep the Google sign-in verifier and remove the slow reload
- `2e3f87a` Stop returning the access token from POST /api/auth/login
- `46ad0ba` / `08e91c7` Move browser session to HttpOnly cookie
- `5fb0a22` Use PKCE for Google sign-in so tokens never travel in the URL
- `ff965db` Move inline scripts to files so CSP allows them
- `ff4ead5` Rate limits, Google profile fetch, signup rollback, XSS
  escaping, private profiles

Working tree at handoff time: `main`; untracked `.vscode/`; deleted
`.claude/settings.json` (not app code).

---

## Project at a glance

OlongNotes is a free notes repository + Q&A platform for students in
Olongapo City, Philippines.

| Layer | Tech |
|---|---|
| Backend | Node.js + Express 5, CommonJS, `@supabase/supabase-js` v2 |
| Database / Auth / Storage | Supabase (Postgres + Supabase Auth + Storage) |
| Frontend | Vanilla HTML/CSS/JS, static files from `public/`, no bundler |
| Security | `helmet` CSP, CORS allowlist, `express-rate-limit`, `multer` memory uploads, `express-validator` on auth routes |
| Deploy | Vercel (`vercel.json` sends every path to `server.js`) |

### Run locally

```bash
npm install
# create .env (not committed) — see keys below
npm run dev     # nodemon server.js   (or: npm start)
# → http://localhost:3000
```

`server.js` only calls `app.listen` when `NODE_ENV !== 'production'`
and always exports `app` (Vercel imports it). `app.set('trust proxy', 1)`
so rate limiters see the real client IP behind Vercel.

### Environment variables (`.env`, git-ignored)

| Key | Used by | Notes |
|---|---|---|
| `SUPABASE_URL` | `supabase.js`, `routes/config.js` | Public project URL |
| `SUPABASE_KEY` | `supabase.js` | Anon/public key (RLS enforced) |
| `SUPABASE_SERVICE_ROLE_KEY` | `supabase.js` | Bypasses RLS — never sent to browser |
| `ALLOWED_ORIGINS` | `server.js` | Comma-separated; defaults to `http://localhost:3000` |
| `PORT` | `server.js` | Optional, default `3000` |

`GET /api/config` exposes only `{ supabaseUrl, supabaseAnonKey }` to the
browser so `auth-gateway.js` can initialize the Supabase SDK.

---

## Architecture

### Request lifecycle

```
Browser (public/*.html + public/js/*.js)
  │  same-origin fetch('/api/...', { credentials: 'include' })
  │  via window.OlongNotes.api.{get,post,patch,delete,upload}
  ▼
Express 5 (server.js)
  ├─ helmet CSP            (script-src 'self' + cdn.jsdelivr.net fallback)
  ├─ cors                  (ALLOWED_ORIGINS allowlist)
  ├─ express.json / urlencoded
  ├─ express.static(public)  → HTML / CSS / JS / img
  ├─ /api/auth       → routes/auth.js
  ├─ /api/notes      → routes/notes.js
  ├─ /api/activities → routes/activities.js
  ├─ /api            → routes/catalog.js  (/schools, /subjects, /featured, ...)
  ├─ /api/questions  → routes/questions.js
  ├─ /api/answers    → routes/answers.js
  ├─ /api/users      → routes/users.js
  ├─ /api/folders    → routes/folders.js
  ├─ /api/admin      → routes/admin.js    (auth + adminOnly)
  ├─ /api/stats      → routes/stats.js
  ├─ /api/config     → routes/config.js
  ├─ GET /health     → { status: 'ok', project: 'OlongNotes' }
  └─ global error handler (last app.use) → JSON { message }
       │
       ▼
  route handler
    ├─ auth middleware (if protected):
    │    token = Bearer header first, else cookie access_token
    │    supabase.auth.getUser(token) → auth user
    │    users row by auth_id (auto-creates via ensureProfile)
    │    blocks account_status === 'suspended'
    │    req.user = { id (bigint), auth_id (uuid), role, username, school_id }
    ├─ supabase        (anon, RLS)      → public reads, a few RLS-reliant writes
    └─ supabaseAdmin   (service role)   → authenticated writes / private data
       │
       ▼
  Supabase Postgres + Storage bucket `olongnotes` + Supabase Auth
```

### Two Supabase clients — the rule that matters most

`supabase.js` creates two clients:

- `supabase` — anon key, RLS enforced. **It carries no user JWT on the
  backend.** Any RLS policy written as `auth.uid() = user_id` will not
  match a backend request through this client (it silently returns zero
  rows / rejects writes).
- `supabaseAdmin` — service-role key, bypasses RLS. Used for
  authenticated writes and anything that must read across users.
  **Ownership checks in route code are then the only backstop.**

Convention used by most routes (notes, folders, users, activities,
answers, questions POST): accept `auth` middleware → use
`supabaseAdmin` → verify ownership manually before touching a row
(404 when missing, 403 when not owner; admins bypass owner checks).

**Inconsistency to know about:** `routes/questions.js` `PATCH /:id` and
`DELETE /:id` still fetch/update/delete through the anon `supabase`
client and do their ownership check in code. They work only if the
matching RLS policies allow the operation. New code should not copy
this; see **Fragile areas #1**.

### Auth & session model

- **Password flow** (`routes/auth.js`): `POST /api/auth/register`
  (rate limit 5/hour/IP, strong-password rule, rollback of the Supabase
  auth user if the profile insert fails) and `POST /api/auth/login`
  (rate limit 10/15 min per IP+email). Both use a per-request
  `createAuthClient()` so the shared anon client is never signed in.
  Login sets the cookie and returns `{ user: { id, auth_id, username,
  role, school_id } }` — **no token in the body**.
- **Google flow** (`public/js/auth-gateway.js`): loads `/api/config`,
  initializes Supabase JS from local `public/js/supabase.min.js`, uses
  PKCE (`signInWithOAuth`), then posts the resulting session to
  `POST /api/auth/session`; the server verifies the access token with
  Supabase and writes the cookie. Page JS keeps the SDK session in
  memory only.
- **Cookie** (`middleware/session-cookie.js`): name
  `olongnotes_session`; value is base64url JSON
  `{ access_token, refresh_token }`; flags `HttpOnly; SameSite=Lax;
  Path=/; Max-Age=2592000` (30 days) and `Secure` when
  `req.secure || NODE_ENV === 'production'`.
- **Token lookup**: `getRequestToken(req)` checks
  `Authorization: Bearer <token>` first (legacy/API clients), then the
  cookie's `access_token`.
- **Refresh**: `POST /api/auth/refresh` reads the refresh token from
  the cookie, calls `createAuthClient().auth.refreshSession`, sets a
  new cookie; on failure clears the cookie and returns 401.
- **Frontend 401 handling** (`public/js/api.js`): normal API 401 → one
  shared `POST /auth/refresh` (a single in-flight promise so parallel
  calls don't race refresh-token rotation) → retry the request once.
  Only if the refresh is rejected does it clear `olongnotes_signed_in`,
  `olongnotes_user`, leftover `sb-*-auth-token` keys and repaint the
  header as guest. 401s from `/auth/refresh|session|login|register|
  logout|signout-all|change-password` are exempt (they must not wipe
  the page login state).
- **Logout**: `POST /api/auth/logout` clears the cookie and calls
  `supabaseAdmin.auth.admin.signOut(token, 'local')` (this session
  only). `POST /api/auth/signout-all` uses scope `'global'`.
- **Change password**: verifies `current_password` by signing in with a
  throwaway client, then updates via `supabaseAdmin.auth.admin.
  updateUserById` (existing session stays valid).
- **Auto-provision**: `ensureProfile(authUserId, { email, fullName })`
  in `middleware/auth.js` creates a `users` row with role `viewer`,
  `account_status: 'active'`, and a unique username derived from the
  email/full name. Runs from the auth middleware and from login.
- **Frontend storage**: localStorage holds only
  `olongnotes_signed_in` (marker `'1'`), `olongnotes_user` (cached
  `{ id, auth_id, username, role, school_id }`), and the theme key
  `olongnotes-theme`. Legacy keys `olongnotes_token` /
  `olongnotes_supabase_session` are deleted on sight.

### Roles & permissions

Roles in `users.role`:

| Role | Meaning | Can upload notes / ask / answer |
|---|---|---|
| `viewer` | Default on register / first Google login | No (403) |
| `limited` | Contributor tier | Yes |
| `verified` | Contributor tier | Yes |
| `admin` | Staff | Yes + owner-bypass on edit/delete/report backfill |

- Contribution gate constant: `['limited', 'verified', 'admin']`
  (`ALLOWED_UPLOAD_ROLES` in `routes/questions.js`; the same inline
  array in `routes/notes.js`, and `stats.js` counts the same roles as
  "contributors").
- `middleware/adminOnly.js` (`req.user.role === 'admin'`, else 401/403)
  runs only after `auth`; `routes/admin.js` applies it to every route.
- `users.account_status === 'suspended'` is blocked by the auth
  middleware with 403.
- Any logged-in user can like, bookmark, report, create folders, edit
  their own profile/settings.

### Data model (as inferred from the route code)

The schema lives in the Supabase project. `handoff/phase5-admin-migration.sql`
is an optional, transactional, idempotent reference script for the
Phase 5 `reports` audit columns and status CHECK (it assumes
`public.reports` and `public.users` already exist). These are the
tables, RPCs and storage paths the code touches.

**Tables**

| Table | Key columns used by the code |
|---|---|
| `users` | `id` (bigint PK, used as FK everywhere), `auth_id` (uuid, → Supabase Auth), `user_name`, `email`, `role`, `account_status`, `school_id`, `bio`, `location`, `strand`, `grade_level`, `avatar_url`, `banner_url`, `points`, `created_at`; settings booleans: `is_private`, `show_email`, `show_school_grade`, `show_activity`, `allow_downloads`, `notify_answers`, `notify_accepted`, `notify_likes`, `notify_followers`, `notify_email`, `notify_digest` |
| `schools` | `id`, `school_name`, category/logo/metadata fields used by `catalog.js` |
| `subjects` | `id`, `subject_name`, `education_level` (`k10` / `senior_high` / `college`), `program_id`, `category_id`, embeds `shs_strands(strand_name, shs_tracks(track_name))` |
| `program_categories` | `id`, name/order fields (`GET /api/program-categories`) |
| `programs` | `id`, `category_id`, `parent_program_id` (null = top-level, else major), name |
| `shs_strands`, `shs_tracks` | referenced via embed from `subjects` |
| `notes` | `id`, `title`, `annotation`, `subject_id`, `school_id`, `grade_level`, `file_url`, `file_type` (MIME), `file_size`, `user_id`, `status` (`pending` / `published` / `rejected`), `group_id`, `download_count`, `view_count`, `likes_count`, `bookmarks_count`, `created_at`, `updated_at` |
| `likes` | `note_id`, `user_id` (toggle per note) |
| `bookmarks` | `note_id`, `user_id` (toggle per note) |
| `questions` | `id`, `user_id`, `subject_id` (nullable), `school_id`, `grade_level`, `title` (derived from first ~70 chars of body), `body`, `status` (`unanswered` / `answered`), `likes_count`, `answers_count`, `points`, `created_at`, `updated_at` |
| `question_tags` | `question_id`, `tag` |
| `answers` | `id`, `question_id`, `user_id`, `content`, `likes_count`, `is_accepted`, `created_at`, embeds `questions(id, title, subjects(subject_name))` |
| `question_likes`, `answer_likes` | toggle tables for likes |
| `activity_log` | `id`, `user_id`, `activity_type`, `target_type` (`note` by default; questions pass `'question'`), `target_id`, `description`, `created_at` |
| `reports` | `id`, `reporter_id`, `target_type` (`note`/`question`/`answer`), `target_id`, `reason`, `status` (`pending`/`resolved`/`dismissed`), `resolved_by` (FK users.id), `resolved_at`, `created_at`; read/resolved via `/api/admin/reports` |
| `folders` | `id`, `folder_name` (1–60 chars, not unique), `user_id`, `created_at` |
| `folder_items` | folder ↔ note join (`folder_id`, `note_id`), idempotent insert |

**RPC functions**

| RPC | Args | Purpose |
|---|---|---|
| `increment_view_count` | `{ note_id }` | atomic `notes.view_count += 1` |
| `increment_download_count` | `{ note_id }` | atomic `notes.download_count += 1` |
| `accept_answer` | (called from `POST /api/questions/:id/accept`) | marks answer accepted, updates question status, awards points (+10) |

**Supabase Storage**

- Bucket: `olongnotes` (public URLs via `getPublicUrl`).
- Note files: `notes/{uuid}.{ext}`, uploaded with
  `contentDisposition: 'inline'` so PDFs/Office/images render inside the
  `document-viewer.html` iframe rather than downloading.
- Avatars: `avatars/{userId}/...`; banners: `banners/{userId}/...`
  (old file removed after a successful new upload).

**Point rules**: +2 for asking a question, +10 for an accepted answer,
+1 per like on a question or answer (no self-like). `awardPoints` is a
fire-and-forget helper in `routes/questions.js`.

**Private profiles**: `users.is_private = true` hides the user's notes
from `GET /api/notes` and the profile lists (`/api/users/:id*`) for
everyone except the owner and admins. This is enforced in application
code (`privateUserIds` / `hiddenAuthorIds` in `routes/notes.js`,
similar gating in `routes/users.js`), not by RLS, because most reads go
through the anon client.

**Archive columns (Phase 6):** `notes`, `questions`, and `answers` each
have nullable `archived_at` (timestamptz) and `archived_by` (FK to
`users.id`). Base migration: `handoff/phase6-archive-migration.sql`
(applied by the user). Counter trigger migration:
`handoff/phase6-archive-counters-migration.sql` (applied by the user).
`questions.answers_count` is maintained by the trigger
`question_answers_count_trigger` (`AFTER INSERT OR DELETE OR UPDATE OF
archived_at ON public.answers`), which calls
`public.update_question_answers_count()` and counts non-archived
answers. Question tags grants:
`handoff/phase6-archive-purge-grants.sql` (applied by the user) grants
`SELECT, INSERT, DELETE` on `public.question_tags` to `service_role` so
tagged question creation can insert tags and permanent question purge
can remove them.

### API reference

All responses are JSON. Errors are `{ message: string }` with
400/401/403/404/500. "Auth" means `auth` middleware (cookie or Bearer).

**`/api/auth` — `routes/auth.js`**

| Method & path | Auth | Notes |
|---|---|---|
| `POST /register` | — | Rate limit 5/hr/IP; express-validator; creates auth user + `users` row, rolls back auth user on profile failure |
| `POST /login` | — | Rate limit 10/15 min per IP+email; sets cookie; returns `{ user }` (no token) |
| `POST /session` | — | Body `{ access_token, refresh_token }`; verifies access token, sets cookie |
| `POST /refresh` | cookie | Refreshes cookie session, returns no tokens |
| `GET /me` | Auth | Returns `{ user: { id, auth_id, username, role, school_id } }` |
| `POST /logout` | Auth | Clears cookie, revokes current session (`local`) |
| `POST /change-password` | Auth | Body `{ current_password, new_password }` |
| `POST /signout-all` | Auth | Clears cookie, revokes all sessions (`global`) |

**`/api/notes` — `routes/notes.js`**

| Method & path | Auth | Notes |
|---|---|---|
| `POST /` | Auth + contributor | multipart `file` (up to 10) + `title`, `subject_id?`, `school_id?`, `grade_level`, `annotation?`; 10 MB/file, extension-first MIME whitelist; returns `{ message, notes, note, group_id }`; non-admin → `pending` |
| `GET /` | public | Filters `school_id`, `subject_id`, `grade_level`, `file_type`; `limit` (default 20, max 100), `offset`; published only; returns `{ notes, pagination }` |
| `GET /group/:groupId` | public | Published notes sharing a `group_id`, oldest first; returns bare array |
| `GET /:id` | public (optional token) | Published note + `viewer_has_liked` / `viewer_has_bookmarked`; logs `note_viewed` and increments `view_count` |
| `POST /:id/like` | Auth | Toggle; updates `likes_count` |
| `POST /:id/bookmark` | Auth | Toggle; updates `bookmarks_count` |
| `GET /:id/download` | public | Increments `download_count`; returns `{ file_url }` |
| `DELETE /:id` | Auth (owner/admin) | Deletes note child rows (`likes`, `bookmarks`, `folder_items`), then the notes row + storage file; manual ownership check (403 for non-owner) |
| `POST /admin/backfill-inline` | — | MOVED to `POST /api/admin/notes/backfill-inline` (no callers remained) |
| `POST /:id/report` | Auth | Inserts a `reports` row |

**`/api/questions` — `routes/questions.js`**

| Method & path | Auth | Notes |
|---|---|---|
| `POST /` | Auth + contributor | Body `{ body, subject_id?, school_id?, grade_level?, education_level?, tags? }`; tags ≤ 10 × 50 chars; title derived; +2 points; activity `question_asked` |
| `GET /` | public | Filters `subject_id`, `school_id`, `grade_level` (bucket aliases via `GRADE_LEVEL_ALIASES`), `status`, `tag`, `tab` (`my_questions`), `user_id`, `sort` (`latest`/`oldest`/`most-liked`/`most-answers`), `limit` (default 20, max 100), `offset`; returns `{ questions, pagination }` |
| `GET /trending-subjects` | public | Subjects ranked from recent questions |
| `GET /:id` | public | Question + answers + tags + viewer flags; logs `question_viewed` |
| `POST /:id/like` | Auth | Toggle via exported `toggleQuestionInteraction` |
| `POST /:id/answer` | Auth + contributor | Blocks answering own question |
| `PATCH /:id` | Auth (owner/admin) | `title`, `body`, `subject_id`, `school_id`, `grade_level`; uses anon `supabase` |
| `DELETE /:id` | Auth (owner/admin) | Cascades answers/likes/tags; uses anon `supabase` |
| `POST /:id/report` | Auth | Inserts report |
| `POST /:id/accept` | Auth (asker) | RPC `accept_answer`, +10 points |

**`/api/answers` — `routes/answers.js`**

| Method & path | Auth | Notes |
|---|---|---|
| `POST /:id/like` | Auth | Toggle answer like (via `toggleQuestionInteraction`) |
| `POST /:id/report` | Auth | Reason must be one of: Inappropriate content, Copyrighted material, Incorrect information, Spam or misleading, Other |
| `DELETE /:id` | Auth | Allowed for answer owner, question asker, or admin |

**`/api/users` — `routes/users.js`**

| Method & path | Auth | Notes |
|---|---|---|
| `GET /:id` | public | Returns `{ user }`. Private profiles show only basics (`id`, `username`, `role`, `avatar_url`, `joined_label`, `is_private`) to non-owner/non-admin; otherwise `settings` is included and `email` / school / strand / grade are filtered by `show_email` / `show_school_grade` |
| `GET /:id/notes` | public | `{ notes }`, published, private gating; `limit` default 50 max 100 |
| `GET /:id/questions` | public | User's questions |
| `GET /:id/answers` | public | User's answers |
| `GET /:id/stats` | public | Aggregate profile stats |
| `GET /:id/activities` | public | Activity list `{ activities, pagination }` (private/`show_activity` gating) |
| `PATCH /:id` | Auth (owner/admin) | `username`, `bio`, `location`, `strand`, `school_id`, `grade_level`; `ALLOWED_GRADE_LEVELS` = Grade 7–12, College |
| `PATCH /me/avatar` | Auth | multipart image, 5 MB, JPG/PNG/WebP; replaces old file |
| `PATCH /me/banner` | Auth | same as avatar, banner path |
| `GET /me/settings` | Auth | Full settings object (defaults overlaid) |
| `PATCH /me/settings` | Auth | Boolean toggles among the settings columns |
| `GET /me/export` | Auth | JSON export of profile, notes, questions, answers, activity (500-row limit) |
| `GET /me/bookmarks` | Auth | Bookmarked notes, `limit` default 50 max 100 |
| `GET /me/folders` | Auth | User's folders with `note_count` |

**`/api/folders` — `routes/folders.js`** (all Auth; ownership checked
explicitly before any read/write; 404 missing / 403 not owner)

| Method & path | Notes |
|---|---|
| `POST /` | Body `{ folder_name }` (1–60 chars); returns `{ folder }` |
| `GET /:id` | `{ folder, notes }` |
| `POST /:id/items` | Body `{ note_id }`; idempotent |
| `DELETE /:id/items/:noteId` | Remove one note |
| `DELETE /:id` | Delete folder + items |

**`/api` — `routes/catalog.js`** (public, mounted at `/api`)

| Method & path | Notes |
|---|---|
| `GET /api/schools` | School directory |
| `GET /api/subjects` | Filters `education_level` (`k10`/`senior_high`/`college`), `program_id`, `category_id`, `id`, `letter`; optional `limit`/`offset` (max 100) |
| `GET /api/featured` | Top 4 groups (by `group_id`) from the top 50 notes by likes/downloads/created_at; `no-cache` |
| `GET /api/program-categories` | Program categories |
| `GET /api/programs` | Requires `category_id` or `parent_program_id`; else 400 |

**Other**

| Method & path | Auth | Notes |
|---|---|---|
| `GET /api/activities` | Auth (module-level `router.use(auth)`) | Current user's note activity; types `note_viewed`, `note_liked`, `note_bookmarked`, `note_uploaded`, `note_reported`, `note_deleted`; bare array unless `limit`/`offset` passed, then `{ activities, pagination }` |
| `POST /api/activities` | Auth | Log an activity |
| `GET /api/stats` | public | `{ notes, contributors, schools, questions }` (published notes, contributor roles, schools, all questions); `no-store` |
| `GET /api/config` | public | `{ supabaseUrl, supabaseAnonKey }` |

**`/api/admin` — `routes/admin.js`** (all routes: `auth` + `adminOnly`,
all queries through `supabaseAdmin`; list endpoints use
`limit`/`offset` with `{ ..., pagination: { total, limit, offset, has_more } }`)

| Method & path | Notes |
|---|---|
| `GET /stats` | `?range=7\|30\|90` (default `30`; invalid value -> 400 `{ message: 'Invalid range. Must be one of: 7, 30, 90.' }`); `{ range, generated_at, users: { total, admins, contributors, active, suspended, by_role: { viewer, limited, verified, admin } }, notes: { published, pending, rejected, all, oldest_pending_at, engagement: { views, downloads, likes, bookmarks } }, questions, answers, reports: { pending, resolved, dismissed, all, oldest_pending_at, by_target: { note, question, answer } }, schools, subjects, series: [{ date, users, notes, questions, answers, reports }], top_subjects: [{ subject_id, subject_name, count }], top_notes: [{ id, title, user_name, view_count, download_count, likes_count, bookmarks_count }] }`; no-cache, no-store |
| `GET /notes` | `?status=pending\|published\|rejected\|all` (default pending), `?q=` title search; returns `{ notes, pagination, counts }` |
| `PATCH /notes/:id/status` | Body `{ status: 'published' \| 'rejected' }` |
| `PATCH /notes/:id/archive` | Admin only | Soft-archives a note |
| `PATCH /questions/:id/archive` | Admin only | Soft-archives a question |
| `PATCH /answers/:id/archive` | Admin only | Soft-archives an answer |
| `GET /questions` | `?status=all\|unanswered\|answered`, `?q=`; `{ questions, pagination, counts }` |
| `GET /answers` | `?q=`; `{ answers, pagination, counts: { total } }` |
| `GET /archive` | `?type=all\|note\|question\|answer`, `?q=`; `{ items, pagination, counts }` |
| `POST /archive/:type/:id/restore` | Admin only | Restores archived item; answers need non-archived parent question |
| `DELETE /archive/:type/:id` | Admin only | Permanent purge; returns `storage_cleanup` for notes |
| `DELETE /notes/:id` | Auth (owner/admin) | Soft-archives the note (`archived_at`/`archived_by`); file remains for admin purge |
| `GET /reports` | `?status=pending\|resolved\|dismissed\|all`, `?target_type=note\|question\|answer`; hydrates reporter + target; `{ reports, pagination, counts }` |
| `PATCH /reports/:id` | Body `{ status: 'resolved' \| 'dismissed' }`; pending only; sets `resolved_by`, `resolved_at` |
| `GET /users` | `?q=` (user_name/email), `?role=`, `?status=`; safe columns only; `{ users, pagination, counts: { roles, statuses } }` |
| `PATCH /users/:id/status` | Body `{ status: 'active' \| 'suspended' }`; blocks self and admins |
| `PATCH /users/:id/role` | Body `{ role: 'viewer' \| 'limited' \| 'verified' }`; admin is DB-only; blocks self and admins |
| `POST /notes/backfill-inline` | Moved from `/api/notes/admin/backfill-inline`. Dry-run by default: a missing body, `{}`, and `{ dryRun: true }` do no writes; only an explicit boolean `{ dryRun: false }` re-uploads with inline disposition. Returns `{ summary, results }` |
| `GET /health` | public | `{ status: 'ok', project: 'OlongNotes' }` |

**Helper exports**

- `routes/activities.js` → `writeActivity(userId, activityType, targetId,
  description, targetType = 'note')`: fire-and-forget insert via
  `supabaseAdmin`; never throws. Used by notes, questions, answers.
- `routes/questions.js` → `toggleQuestionInteraction(req, res, { table,
  idField, denormColumn })`: shared toggle used by question likes and
  answer likes.
- `middleware/auth.js` → `ensureProfile(authUserId, { email, fullName })`.

### Frontend map

No framework, no build step. Every page is a standalone HTML file that
loads shared scripts plus its page script. **CSP forbids inline
scripts** — all behavior lives in `public/js/*.js`.

| Page | Title | Page script(s) | What it does |
|---|---|---|---|
| `index.html` | OlongNotes | `script.js` (+ theme-logo, api, supabase.min, auth-gateway, auth-drawer, file-type-icons, community-shared) | Landing: hero, stats, featured notes, subject/school entry points, upload modal, auth drawer |
| `community.html` | Browse | `browse-community.js` (+ community-shared, avatar, toolbar, rich-text) | Q&A hub: question feed `GET /api/questions`, filters/sort, ask modal `POST /api/questions`, like, trending subjects |
| `question.html` | Question | `question-detail.js` (+ avatar, rich-text) | Single question `?id=`, answers, edit/delete, accept, like, report |
| `answer.html` | Answer | `answer-page.js` (+ avatar, toolbar, rich-text) | Dedicated answer composer `?id=` |
| `notes.html` | All Notes | `notes.js` (+ file-type-icons) | Every published note sorted by popularity (the homepage "View All" destination) |
| `document-viewer.html` | Document Viewer | `document-viewer.js` | Single note `?id=`: renders PDF/Office/image in iframe, like/save/download/report |
| `subjects.html` | Subjects | `subjects.js` | Tiered catalog (K-10 / Senior High / College) → `subject-notes.html` |
| `subject-notes.html` | Subject Notes | `subject-notes.js` (+ file-type-icons) | Notes for one subject `?subject=<id>` |
| `schools.html` | Schools | `schools.js` | School directory from `GET /api/schools` |
| `school-profile.html` | School Profile | `school-profile.js` (+ file-type-icons) | Notes + info for one school `?id=<n>` |
| `profile.html` | Profile | `profile-page.js` (+ community-shared, file-type-icons) | Tabs Overview / My Notes / Bookmarks (owner) / Activity / Settings (owner); avatar/banner upload; collections modal (folders CRUD); privacy/notifications; password change, signout-all, JSON export; `?user=<id>&tab=<name>` |
| `recent-activities.html` | Recent Activities | `recent-activities.js` | Signed-in user's activity feed |
| `contributors.html` | Top Contributors | none (only api/auth-drawer/script) | Static mock leaderboard — not wired to data |
| `about.html` | About | `about-team.js` (+ theme-logo, api, supabase.min, auth-gateway, auth-drawer, file-type-icons, community-shared, script.js) | About page + team cards |
| `admin.html` | Admin | `admin.js` | Admin dashboard: analytics overview, Notes (approve/reject/archive), Reports (resolve/dismiss), Users (role/status), Q&A (questions/answers, archive), Archive (restore/purge); numbered pagination; gates non-admins |

**Shared frontend modules (`public/js/`)**

| File | Role |
|---|---|
| `api.js` | `window.OlongNotes.api.{get,post,patch,delete,upload}`, `apiFetch`, `ApiError`, 401 refresh/retry, `escapeHtml`, session marker helpers. Every page loads this first. |
| `auth-gateway.js` | Google OAuth via Supabase PKCE; posts session to `/api/auth/session`; `window.OlongNotes.googleAuth.{initGoogleAuth, signInWithGoogle, signOutGoogle}`; caches user via `/api/auth/me` |
| `auth-drawer.js` | Login / register drawer UI (email/password + Google button) |
| `script.js` | Global shell: theme toggle, mobile nav / side drawer, role chip + header repaint (`applyRole`), upload modal wiring, subject/school selects, logout |
| `avatar.js` | Avatar URL/fallback rendering helpers |
| `theme-logo.js` | Theme-aware logo swap (inline SVG / img) driven by `localStorage['olongnotes-theme']` |
| `toolbar.js` | Composer toolbar + emoji picker for textareas |
| `rich-text.js` | Safe plain-text display formatter: `**bold**`, `_italic_`, `- list`, `\(latex\)` → native MathML (escapes HTML; no raw HTML rendering) |
| `file-type-icons.js` | Per-MIME file icons used across note lists |
| `community-shared.js` | Community UI helpers (custom selects, shared question/note card markup helpers) |
| `supabase.min.js` | Local copy of `@supabase/supabase-js` browser bundle (loaded by index/about for Google auth) |

**localStorage keys**

| Key | Meaning |
|---|---|
| `olongnotes_signed_in` | Marker `'1'` — the real session is in the HttpOnly cookie |
| `olongnotes_user` | Cached `{ id, auth_id, username, role, school_id }` |
| `olongnotes-theme` | `light` / `dark` |
| `olongnotes_token`, `olongnotes_supabase_session` | Legacy; deleted by `api.js` |
| `sb-<hostname>-auth-token` | Supabase SDK key; deleted on sign-out |

**Frontend conventions**

- All API calls go through `window.OlongNotes.api.*` (relative `/api`,
  same-origin). Errors throw `ApiError { status, message, raw }`.
- Any user/DB text inserted into `innerHTML` must pass through
  `escapeHtml`.
- URL-driven pages read ids from query strings:
  `document-viewer.html?id=`, `question.html?id=`, `answer.html?id=`,
  `profile.html?user=<id>&tab=`, `subject-notes.html?subject=<id>`,
  `school-profile.html?id=<n>`.
- Profile page strips owner-only controls from the DOM when viewing
  someone else's profile.

### Design system

- Tokens in `public/css/style.css`: navy `#0F2A52`, goldenrod `#D4A24C`,
  accent blue `#2F6FED`, light + dark variants via CSS custom properties.
- `motion.css` holds shared transitions/animations; page stylesheets are
  scoped (`about.css`, `profile.css`, `browse-community.css`,
  `document-viewer.css`, `question-detail.css`, `answer-page.css`,
  `subjects.css`, `subject-notes.css`, `schools.css`,
  `school-profile.css`, `recent-activities.css`, `contributors-page.css`).
- Fonts: Poppins (display) + Inter (body) from Google Fonts.
- Note: some CSS comments contain mojibake (encoding damage in
  comments only; rules still parse).

---

## Open gaps & fragile areas

0. **Phase 5 admin backend and dashboard are in place.** See
   `/api/admin` in the API reference. Verified live on 2026-12-17 with
   a temporary admin; `reports.status` already accepts `resolved` /
   `dismissed`. Note: `routes/notes.js` upload + note report and
   `routes/answers.js` answer report were switched to `supabaseAdmin`
   because the anon client was blocked by RLS. The migration SQL is
   transactional and assumes `public.reports` / `public.users` already
   exist; do not run it on live without a backup.
1. **`questions.js` PATCH/DELETE rely on anon-client RLS.** They call
   `supabase.from('questions').update/delete(...)` after a manual
   ownership check. Since the backend anon client has no user JWT,
   these only work if the Supabase RLS policies allow anon
   update/delete (or the table has permissive policies). `POST` was
   moved to `supabaseAdmin` in commit `81f0a7f`; PATCH/DELETE were not.
   Verify before changing anything around question editing, and prefer
   `supabaseAdmin` + the existing ownership check for consistency.
2. **Pending notes approval (fixed in Phase 5):** admins publish or
   reject them from `admin.html` (`PATCH /api/admin/notes/:id/status`).
3. **`routes/admin.js` / `admin.html` (fixed in Phase 5).**
   `adminOnly.js` now guards every `/api/admin` route.
4. **Reports (fixed in Phase 5):** `/api/admin/reports` lists and
   resolves/dismisses them. Live schema already has `resolved_by` and
   `resolved_at`.
5. **Private-profile hiding is application-level.** New list/search
   endpoints that read notes or profile data through the anon client
   must apply the same gating (`is_private`, `show_email`,
   `show_school_grade`, `show_activity`) or they will leak.
6. **Rate limits are in-memory** (`express-rate-limit`, one store per
   server instance). On Vercel serverless they count per warm instance,
   not globally.
7. **Activity feed only covers note targets.** `writeActivity` defaults
   `targetType` to `'note'`, and `GET /api/activities` queries
   `target_type = 'note'`. Question/answer activity written with
   `'question'` does not appear there.
8. **Pagination shapes vary.** `GET /api/notes`, `/api/questions`,
   `/api/users/:id/activities` return `{ <items>, pagination }`;
   `GET /api/activities` returns a bare array unless `limit`/`offset`
   is passed; `GET /api/notes/group/:groupId` returns a bare array.
   Match the existing endpoint you are extending; don't assume one
   shape.
9. **Upload error wording lists a subset of types.** The notes error
   handler says "PDF, Word, Excel, JPG, PNG", while the actual multer
   whitelist in `routes/notes.js` is extension-first and also maps
   PowerPoint (`ppt` / `pptx`) — check `ALLOWED_MIMES` before changing
   text or adding types.
10. **Profile upload errors share the global handler** via the
    `req._profileUpload = true` tag (5 MB, JPG/PNG/WebP branch). Any
    new multer uploader should tag itself the same way or add a branch.
11. **Backup files in `public/`** (`index.html.phase4-backup`,
    `js/script.js.phase4-backup`) are served as static files. Not
    loaded by any page; safe to delete when convenient (ask first).
12. **No automated tests or lint config.** Use `node --check <file>`
    for syntax and verify behavior manually (see below).
13. **Server-side writes are often non-atomic** (no SQL transactions
    available through supabase-js): multi-step uploads, tag inserts,
    accepts and folder ops rely on ordering + cleanup/rollback blocks.
    Keep the cleanup patterns when editing those routes.
14. **No admin preview for pending/rejected notes.** The admin Notes
    tab shows their titles as plain text (only published titles link
    to `document-viewer.html`, which returns 404 for non-published
    notes). An admin preview route would be a new feature.
15. **Polymorphic reports are not deleted when a note is deleted.**
    `reports.target_id` is not a foreign key, so the report row stays
    and the Reports tab labels the target as missing. This is
    intentional for now.
16. **Note delete removes child rows first (fixed).** Both
    `DELETE /api/admin/notes/:id` and `DELETE /api/notes/:id` delete the
    `likes`, `bookmarks`, and `folder_items` rows for the note before
    deleting the `notes` row, then the storage file. The cleanup is not
    transactional (no SQL transaction): if a later step fails, earlier
    child rows are already removed but the note row and file remain,
    and retrying the delete is safe. Polymorphic `reports` rows are
    still left in place (see item 15); `activity_log` is not touched.
17. **Admin count cards are global by design.** The notes / reports /
    users status, role, and account-status cards are total counts and
    are not filtered by the active search or target-type filter.
18. **`parseStoragePath` is duplicated** in `routes/notes.js` and
    `routes/admin.js`; keep the two copies in sync (dedupe later).
19. **Admin dashboard analytics are computed in Node** from paginated
    Supabase row fetches (1,000-row pages, 100,000-row safety cap that
    returns 500). Engagement, top subjects, top notes, and daily series
    are aggregated in `routes/admin.js`. If the tables grow, move this
    aggregation into a Postgres RPC and have `/api/admin/stats` call it.
20. **`questions.answers_count` trigger migration.** The trigger function
    `public.update_question_answers_count()` now must be replaced by
    `handoff/phase6-archive-counters-migration.sql` (user must apply)
    so archived answers do not count. Until then, APIs recompute visible
    counts in application code.
21. **Admin list filtering moved to DB queries.** `/api/admin/questions`,
    `/api/admin/answers`, and `/api/admin/archive` now use PostgREST
    `.or()` and exact counts; archive `type=all` still merges three
    tables in JS.
22. **Polymorphic reports remain after purge.** Purging archived content
    does not delete related `reports` rows; the Reports tab labels missing
    targets. This is intentional.

---

## Decision record

- **Session in an HttpOnly cookie, not localStorage.** Cookie
  `olongnotes_session` (base64url JSON of access + refresh token) is
  set by the server after password login or after Google PKCE flow
  posts the session to `/api/auth/session`. Page JS never sees the
  tokens. The frontend keeps only a signed-in marker and a cached user
  profile. Refresh happens server-side (`/api/auth/refresh`) with one
  shared in-flight promise in `api.js` so rotating refresh tokens can't
  race. A 401 clears the UI login only after the refresh is rejected.
- **Backend authenticated writes use `supabaseAdmin` with manual
  ownership checks** because the anon client carries no user JWT, so
  `auth.uid()` RLS policies don't match. Ownership checks are the only
  backstop — never skip them and never expose the service-role key.
- **Per-request auth clients** (`createAuthClient()` in
  `routes/auth.js`) for signIn / refresh so the shared anon client is
  never left holding another user's session.
- **Google OAuth uses PKCE** with the SDK served locally
  (`public/js/supabase.min.js`); `/api/config` publishes only URL +
  anon key.
- **Content Security Policy is strict**: `script-src 'self'` (+
  jsdelivr only as a stale-cache fallback). All scripts are external
  files; `frame-src` allows Supabase storage and `docs.google.com`
  (Office preview); `img-src` allows Supabase + Unsplash.
- **Uploads are validated by file extension first**, uploaded to
  memory, then to the public `olongnotes` bucket, one `notes` row per
  file sharing a generated `group_id`; on partial failure the uploaded
  objects are removed. Non-admin uploads require future approval
  (`pending`).
- **Role model is `viewer` → `limited` / `verified` → `admin`.** Only
  the three contributor roles can upload notes or post questions /
  answers. New accounts are always `viewer`. Non-admin roles
  (`viewer` / `limited` / `verified`) and account status
  (`active` / `suspended`) can be managed in the admin dashboard; the
  `admin` role itself remains DB-only and cannot be granted or removed
  through the API.
- **README is older than the code.** Treat git history and this file as
  more current for auth, roles and routes.

---

## Next steps (backlog — nothing is committed to)

Ordered by likely value; pick with the user before starting.

1. **Phase 5 — admin backend + dashboard (done).** Implemented in
   `8bfbf62`; review fixes committed on `main` (2026-12-17).
   - `routes/admin.js` with `auth` + `adminOnly`: pending notes queue
     (list / approve / reject / delete with storage cleanup), reports
     queue (list / resolve / dismiss), user management (list, change
     role, suspend / unsuspend), stats.
   - `public/admin.html` + `admin.js` + `admin.css` wired to those
     routes.
   - Backfill moved to `POST /api/admin/notes/backfill-inline`.
   - Remaining Phase 5 open gaps are listed under **Open gaps** items
     14-18.
2. **Move `questions.js` PATCH/DELETE onto `supabaseAdmin`** (or confirm
   the RLS policies that make them work today) and audit other routes
   for the same anon-write assumption.
3. **Finish private-profile gating** consistently across every
   user-content endpoint and test with a private account.
4. **Wire or hide static pages**: `contributors.html` (real
   leaderboard from `users.points` / contributions) and the remaining
   "Coming soon" profile settings (notifications/followers/2FA/email
   change/account deletion) — either implement or clearly disable.
5. **Update `README.md`** to match reality: role names, cookie session
   flow, `routes/admin.js` status, `/api/stats`, `/api/config`,
   `/api/folders`, `/api/users/me/*`, storage bucket layout.
6. **Housekeeping**: delete `*.phase4-backup` files, fix stray `#`
   nav links and 2025 footer years, fix CSS comment mojibake.
7. **Add verification tooling** if the project grows: a small smoke
   script (curl/Node) for `/health`, `/api/stats`, `/api/notes`,
   `/api/questions`, auth cookie round-trip, and `node --check` on
   changed files. No test framework exists yet.
8. **Optional product features** (none requested): password reset,
   email verification flow, notifications delivery for the existing
   `notify_*` columns, question/answer activity in the activity feed,
   group gallery for multi-image notes (route exists:
   `GET /api/notes/group/:groupId`).

---

## Verification (how to check work while there are no tests)

- Syntax: `node --check routes/<file>.js` (and any edited JS in
  `public/js/`, which is browser JS but still parses with
  `node --check`).
- Run: `npm run dev` → `http://localhost:3000`; `GET /health` should
  return `{ "status": "ok", "project": "OlongNotes" }`.
- Public smoke: `/api/stats`, `/api/config`, `/api/schools`,
  `/api/subjects?education_level=k10`, `/api/notes?limit=4`,
  `/api/questions?limit=4`, `/api/featured` with no cookie.
- Auth smoke (manual): register → login sets `olongnotes_session`
  cookie → `/api/auth/me` → refresh → logout clears cookie. Google
  sign-in needs a real browser and Supabase OAuth config.
- Never print `.env` values or service-role keys in logs, docs, or
  screenshots.

---

## Session log

### 2026-12-19 — Phase 6 browser verification, purge grants, title fix

- Browser-verified the Phase 6 admin flows on `http://localhost:3001`
  with the live Supabase database (in-page DOM events in the preview tab;
  pointer clicks did not reach the page in this environment):
  - Q&A search, counts, question archive modal, and list refresh.
  - Q&A numbered pagination: 20 rows per page; page 2 showed 13 rows for
    33 total questions.
  - Archive search, type counts, pagination (21 archived test questions),
    restore, and permanent delete.
  - Parent-archived answer restore block: Restore button disabled with
    title `Restore the parent question first.`; API returned 409
    `Cannot restore this answer until its question is restored.`
  - Counts updated correctly when archiving/restoring an accepted answer
    and its question, then returned to 11 questions, 7 unanswered,
    4 answered, 13 answers.
  - 390px width: no page overflow (`docScrollWidth` 380, `innerWidth`
    390); tables scroll inside `.admin-table-wrap`.
  - Dark mode: `data-theme="dark"` applied dark tokens to body, cards,
    tables, and pager.
  - Note restore/purge and answer purge in the Archive tab: created a
    disposable note (id 87, with a small PDF) and answer (id 33 on
    existing question 21). Note restore showed the modal and
    `Item restored.`; after re-archive, permanent delete showed
    `Note permanently deleted.`, the row left Archive, `/api/notes/87`
    returned 404, and the storage file was removed. Answer permanent
    delete showed `Answer permanently deleted.` and removed the row.
  - Cleanup: all test questions, note, answer, and storage file removed.
    Archive counts returned to 0; overall Q&A counts stayed 11 / 7 / 4 /
    13; the target question returned to `unanswered` with 0 answers.
- Added `handoff/phase6-archive-purge-grants.sql` (applied by the user):
  `GRANT SELECT, DELETE ON public.question_tags TO service_role;`.
  Fixed the permission error that blocked permanent question purge from
  the Archive tab (question tag links were deleted through
  `supabaseAdmin`).
- Follow-up: added `INSERT` to `handoff/phase6-archive-purge-grants.sql`
  (`GRANT SELECT, INSERT, DELETE ON public.question_tags TO service_role`)
  so tagged question creation can persist tags. Applied by the user and
  verified live: tagged `POST /api/questions` 201 with both tag rows
  persisted; archive 200; permanent purge 200 with question and tag rows
  removed; temp admin and probe question cleaned up (0 leftovers); DB
  back to 11 questions (7 unanswered / 4 answered). Counters also
  verified: 0 mismatches, archive/restore/delete adjust `answers_count`
  by 1.
- Fixed archived answer title summaries in `routes/admin.js`: replaced a
  broken character (`U+FFFD`) with the ellipsis `…` (`U+2026`).
- Counter migration applied by the user before browser verification;
  trigger confirmed as `question_answers_count_trigger AFTER INSERT OR
  DELETE OR UPDATE OF archived_at ON public.answers`.
- `node --check routes/admin.js` passed after the title fix.
- Not checked: note restore/purge through pointer clicks in a normal
  browser session (used in-page DOM events); browser verification used
  the existing dev server on port 3001.
- Changes left uncommitted for the user to push: `routes/admin.js`,
  `handoff/phase6-archive-purge-grants.sql`, and this handoff file.

### 2026-12-18 — Archive, dedicated Q&A dashboard, numbered pagination

- Added migration `handoff/phase6-archive-migration.sql` (idempotent,
  transactional): nullable `archived_at`/`archived_by` on `notes`,
  `questions`, `answers` plus partial indexes. Counts for visible
  (non-archived) answers are computed in application code; DB triggers
  keep raw counters.
- New admin endpoints: `PATCH /api/admin/notes|questions|answers/:id/archive`,
  `GET /api/admin/archive`, `POST /api/admin/archive/:type/:id/restore`,
  `DELETE /api/admin/archive/:type/:id`, `GET /api/admin/questions`,
  `GET /api/admin/answers`. Removed hard-delete `DELETE /api/admin/notes/:id`.
- All owner/admin deletes in `routes/notes.js`, `routes/questions.js`,
  `routes/answers.js` are now soft-archive. Archived rows excluded from
  every public query (notes, questions, answers, users, stats, catalog,
  folders, activities).
- Reports hydration labels archived targets; Resolve/Dismiss unchanged.
- Frontend: new `#qanda` and `#archive` tabs, numbered pager helper on
  Notes, Reports, Users, Q&A, Archive. Notes delete action renamed Archive.
- Verified: `node --check` on all changed JS, `git diff --check`.
  Not checked: live browser/API flows (need admin session and DB migration applied).


### 2026-12-18 — Admin dashboard custom-select and confirmation-modal UX

- Replaced the three filter `<select>` wrappers in `public/admin.html`
  (`#reportType`, `#userRole`, `#userStatus`) with `<div class="admin-field">`
  + `<span class="admin-field__label" id="...Label">` + `<select ... aria-labelledby>`,
  and added `community-shared.js` to the script load order after `api.js`.
- Integrated `ON.shared.initCustomSelect` for the three filters after the admin
  access check passes, with the required ARIA/keyboard patch (unique panel ids,
  `aria-controls`/`aria-labelledby`, native select `tabindex="-1"` + `aria-hidden`,
  Tab closes panel and returns focus to trigger). Exposed `cselectTrigger`,
  `cselectPanel`, and `cselectClose` on the wrapper in `community-shared.js`.
- Added programmatic `.refreshCselect()` calls after every direct `.value`
  assignment on the three selects.
- Replaced the inline role `<select>` + Apply control in the Users table with a
  "Change role" button and a dedicated role modal built from
  `<template id="adminRoleTemplate">` (Viewer/Limited/Verified radio cards).
  Every user row (including admin/self) renders a role pill; the "Change role"
  button is only rendered for non-admin rows. The radio group has an `sr-only`
  `<legend>New role</legend>`.
- Built a dedicated admin confirmation modal (`#adminModal`, root outside
  `#adminApp`, z-index 3000, panel `tabindex="-1"`) with focus trap (in a radio
  group only the checked radio — or the first if none is checked — is a Tab
  stop), focusin guard, Escape/backdrop cancel, focus restore (trigger, else
  active tab, else active panel), body scroll lock, pending state (focus moves
  to the panel so the trap survives disabled buttons), and in-modal error
  region with retry. Wired Approve, Reject, Delete, Resolve, Dismiss, Activate,
  Suspend, and role change to it. Removed both `window.confirm` calls; all
  dynamic modal copy uses `textContent`.
- Added admin-scoped CSS for the custom-select trigger match and the modal
  (z-index 3000, danger/warning tones, 480px stacking, reduced-motion, dark-mode
  error treatment).
- Verified: `node --check` on `admin.js` and `community-shared.js`, plus
  `git diff --check`, all pass. Browser verification used a temporary
  Playwright/Chrome script with route-intercepted `/api/**` fixtures (not added
  to the repo): 596 assertions passed on two consecutive clean runs, covering
  guest/non-admin/admin gate cases; custom-select ARIA, keyboard, Tab-close,
  Escape, click-outside, and reset refresh; role modal cards, initial focus,
  focus trap/restore, pending lock, error/retry, and PATCH body; suspend/activate;
  note approve/reject/delete (including delete error/retry and
  `storage_cleanup` warning); report resolve/dismiss and target-type filter;
  1280px, 1024px, and 390px layouts (admin app fits the viewport and the table
  scrolls inside `.admin-table-wrap` at 390px); dark mode tokens;
  reduced-motion CSS; and an audit showing 0 CSP violations, 0 native dialogs,
  0 page errors, and only the expected 401/500 resource errors.
- Not checked: live Supabase-backed admin mutations (the browser run used
  mocked API routes).

### 2026-12-17 — Phase 5 admin dashboard analytics overview

- Extended `GET /api/admin/stats` with `?range=7|30|90` (default `30`;
  invalid values return 400 with the required message), no-cache/no-store
  headers, and analytics fields: `range`, `generated_at`,
  `users.active`/`suspended`/`by_role`, `notes.all`/`oldest_pending_at`/
  `engagement`, `reports.resolved`/`dismissed`/`all`/`oldest_pending_at`/
  `by_target`, UTC daily `series`, `top_subjects`, and `top_notes`.
  Analytics are computed in Node from paginated Supabase row fetches
  (1,000-row pages, 100,000-row safety cap returning 500 if reached);
  engagement sums published-note `view_count`, `download_count`,
  `likes_count`, and `bookmarks_count`.
- Rebuilt the admin dashboard in `public/admin.html`, `public/js/admin.js`,
  and `public/css/admin.css`: needs-attention cards, primary KPI strip
  with inline SVG icons, range switch, activity trend line chart,
  notes-by-status donut, users-by-role/top-subjects/reports-by-target
  bars, and top-notes table, plus contextual empty states for Notes,
  Reports, and Users. Charts are pure SVG/CSS; no external chart
  library or CDN. Rapid range clicks use `state.dashboardReqId` and
  `state.dashboardRange` so older responses cannot overwrite newer ones;
  the current dashboard stays rendered during a range refresh with
  `aria-busy` on `#dashboardStats`. Long bar labels truncate at 17
  characters with the full name in `<title>`; at 1024px the Top notes
  card spans the full grid width.
- Verified: `node --check routes/admin.js public/js/admin.js` and
  `git diff --check` passed; API checks passed on port 3999 with a
  disposable admin; browser checks passed for guest (401 gate),
  non-admin (no `/api/admin/*` request, "Admins only"), admin (all
  sections, no CSP/JS console errors), range buttons, attention-card
  navigation, contextual empty states, top-note links, and 390px layout.
  Remaining browser checks completed in this session: 1024px layout,
  dark mode via tokens, and all four tabs rendered from live data.
- Cleanup: disposable UI users `p5ui.admin@example.com` and
  `p5ui.viewer@example.com` removed; no disposable test records left.
  Changes committed as `e5671b3` on `main`.

### 2026-12-17 — Phase 5 review fixes

- Fixed the review findings:
  - Backfill dry-run default: a missing body, `{}`, and `{ dryRun: true }`
    are dry-runs; only an explicit boolean `{ dryRun: false }` writes.
  - Report resolve/dismiss update is atomic (`.eq('status', 'pending')`);
    a second or parallel request returns 400 and does not change
    `resolved_by` / `resolved_at`.
  - `routes/notes.js` upload catch now deletes already-inserted note
    rows before removing uploaded storage objects.
  - Admin list loaders use a request token (`reqId`) so rapid
    filter/search changes always apply the newest response and no
    request is dropped while another is loading.
  - `countRows` throws on error and report target hydration errors
    return 500 instead of zero / "deleted" placeholders.
  - Admin action handlers stay on the current page, fall back one page
    when it becomes empty, and block double submit per action.
  - Pending/rejected note titles are plain text; published titles
    still link to `document-viewer.html`.
  - Note delete returns `storage_cleanup: false` with a warning message
    when storage removal fails; the success message is unchanged on
    success.
  - Backfill list error no longer includes the raw DB error; `parseId`
    is strict (`^\d+$`, safe integer); removed unused `adminChecked`.
  - `handoff/phase5-admin-migration.sql` is now transactional, checks
    existing status values first, and only drops status-only CHECKs.
  - Handoff drift fixed (`adminOnly` usage, `notes.status` values,
    roles, backlog, backfill docs, open gaps 14-18).
  - Note delete child cleanup: both `DELETE /api/admin/notes/:id` and
    `DELETE /api/notes/:id` remove `likes`, `bookmarks`, and
    `folder_items` rows for the note before deleting the `notes` row
    and storage file (the FK `bookmarks_note_id_fkey` blocked deletes).
    The child list is duplicated in both route files with a keep-in-sync
    comment; cleanup is non-transactional, retrying is safe. The owner
    route now fetches/deletes with `supabaseAdmin` and `.maybeSingle()`,
    keeping the manual ownership check (403).
- Verified live with disposable admin/limited users on port 3999:
  - `node --check` on changed JS; `/health` returns 200.
  - Access: guest 401; signed-in non-admin 403 and the browser gate
    shows "Admins only" with only `/api/auth/me` among auth/admin
    calls; admin 200.
  - Backfill with no body, `{}`, and `{ dryRun: true }` all returned
    200 dry-run results (`would-update` / `skipped`). `{ dryRun: false }`
    was not run because it would re-upload every published note in the
    live project.
  - Reports: first resolve 200; second 400; fields unchanged.
    Two parallel PATCHes: exactly one 200 and one 400.
  - Notes: `/notes/12abc/status` -> 400; missing id -> 404; multi-file
    upload happy path -> 201 with 2 pending notes; admin delete of a
    disposable note removed the row and storage object and returned
    `storage_cleanup: true`.
  - Browser: pending titles render as spans, published titles as links;
    an action on page 2 stayed on page 2; deleting the last row on
    page 2 fell back to page 1; double-click on Approve, Resolve, and
    Suspend sent one request each; delayed-response race tests (Notes
    filters and Users role filter) ended with the newest request
    rendered; no CSP/JS console errors.
  - One accidental probe: a UI test clicked Delete on pre-existing
    pending note #3. The request returned 500 (FK
    `bookmarks_note_id_fkey`, code 23503); the note row and its storage
    file were verified unchanged.
  - Note-delete child cleanup (live, disposable data): admin delete of
    a note with likes, bookmarks, and folder_items returned 200
    `Note deleted successfully.` with `storage_cleanup: true`, and the
    note row, storage file, and all three child rows were gone; owner
    delete of a note with the same children returned 200 and removed
    row, file, and child rows; non-owner delete returned 403 with the
    note, file, and bookmark intact; a note with no child rows deleted
    normally; admin delete of the guarded note then cleaned it up.
    Pre-existing pending note #3 and its storage object were checked
    before and after and were unchanged.
  - All disposable users, notes, reports, activity rows, and storage
    files were removed (leftovers: 0).
- Not verified: partial upload failure cleanup (code-reviewed only);
  migration SQL was not run (no disposable Postgres); the UI warning
  for a storage-cleanup failure (code-reviewed only); the note-delete
  child-cleanup failure path and partial-cleanup state (code-reviewed
  only).

### 2026-12-17 — Phase 5 admin dashboard + live verification

- Rebuilt `public/admin.html` + `public/js/admin.js` + `public/css/admin.css`
  to the full dashboard spec: admin gate via `GET /auth/me` (failure or
  non-admin → "Admins only" notice, no admin requests fired); tabs
  Dashboard / Notes / Reports / Users stored in `location.hash`; KPI
  cards plus "needs attention" chips for pending notes/reports; notes
  queue with status count cards, search, table, Approve / Reject /
  Delete, Prev/Next paging; reports queue with status count cards,
  target-type filter, hydrated target links, Resolve / Dismiss for
  pending only; users table with role count cards, search/filters,
  role select + Apply, Activate / Suspend (confirm), self and admin rows
  locked; flash banner, loading/empty states, event delegation only,
  all dynamic text escaped.
- `public/js/script.js`: `syncAdminLinks(isAdmin)` creates one Admin link
  in `.navbar__links` and one in `.side-drawer__nav` (hidden by default)
  and `applyRole` shows them only when the cached signed-in user has
  role `admin`.
- Bug fixes needed to make moderation verifiable end to end (all in the
  touched files, no unrelated refactor):
  - `routes/notes.js` upload: storage upload, `getPublicUrl` and note
    insert now use `supabaseAdmin` (anon client has no user JWT, storage
    RLS rejected uploads); `createdNotes` / `uploadedPaths` moved
    outside `try` so the catch cleanup no longer throws ReferenceError.
  - `routes/notes.js` note report insert and `routes/answers.js` answer
    report insert now use `supabaseAdmin` (anon insert was blocked by
    `reports` RLS with 500). Question report already used service role.
- Live verification (server on port 3000, temporary admin + limited
  user created through the Auth admin API, then removed): 56/56 checks
  passed — guest 401 / non-admin 403 / admin 200 on `/api/admin/stats`;
  backfill dryRun true on the new path and 404 on the old path; note
  upload → pending queue → publish → visible in public feed; second note
  → reject → absent from public feed → delete removes DB row and storage
  object; reports on note/question/answer listed with hydrated targets
  and reporter, resolved/dismissed, leave pending queue and counts
  change, non-pending update 400; suspend blocks `/auth/me` (403) and
  reactivate restores 200; role limited ↔ verified; `admin` role grant
  rejected (400); self and admin-target status/role changes rejected
  (400); invalid status 400, missing ids 404. All test data removed
  (leftover test users/notes/reports = 0).
- Schema result: `reports.resolved_by` / `resolved_at` exist and the
  live `reports.status` CHECK already accepts `resolved` and `dismissed`
  (PATCH resolve/dismiss returned 200), so
  `handoff/phase5-admin-migration.sql` was NOT needed on this project;
  keep it for fresh environments. Still true: `users.points` column is
  missing live (GET /api/admin/users falls back to `points: 0`).
- Browser check (local preview, Chromium): admin session renders all
  four tabs from live data with no CSP/JS errors; guest `/admin.html`
  calls only `/api/auth/me` (401) and shows the gate; at 390px the page
  has no horizontal overflow and tables scroll inside their wrapper;
  admin nav link visible for admin and hidden for guest.
- Not verified in a browser: clicking Approve / Reject / Delete /
  Resolve / Dismiss / role-Apply through the UI (covered by the API
  checks only), and the non-admin dashboard gate with a signed-in
  non-admin cookie.

### 2026-12-17 — Phase 5 admin backend + dashboard

- Implemented `routes/admin.js`: stats, notes moderation (list / status /
  delete with storage cleanup), reports (list + hydrated targets /
  resolve+dismiss), users (list / role / status with self+admin guards).
  All routes use `auth` + `adminOnly` and `supabaseAdmin`.
- Moved backfill-inline to `POST /api/admin/notes/backfill-inline` and
  removed it from `routes/notes.js` (no frontend callers existed).
- Replaced `public/admin.html` placeholder with a real dashboard and
  added `public/js/admin.js` + `public/css/admin.css`.
- Live schema checked through PostgREST (service role, no secrets
  printed): `reports.resolved_by` and `reports.resolved_at` already
  exist; `notes.status` has rows `pending`; `users` has `role`,
  `account_status`, but **`users.points` does not exist live** — so
  `GET /api/admin/users` tries `points` and falls back to `points: 0`
  when the column is missing. (`awardPoints` in `routes/questions.js`
  and the profile points display share this gap; not changed here.) The `reports.status` CHECK constraint cannot be read
  through PostgREST, so `handoff/phase5-admin-migration.sql` was added
  (idempotent) — run it if resolving/dismissing a report returns a
  constraint error.
- Verified: `node --check` on changed JS; signed-out `/api/admin/stats`
  returns 401. Not checked: logged-in admin flows in a browser (need an
  admin session).

### 2026-12-17 — baseline (architecture handoff written)

- Full read of backend, middleware, routes, shared + page JS, HTML pages
  and CSS structure. No application code changed.
- Created this file as the architecture handoff / living handoff. State
  is clean: no active phase, no half-written work.
- Recorded: auth/session model, roles, data model, API reference,
  frontend page/script map, fragile areas, decision record, backlog.
- Next: wait for the user to choose a task (Phase 5 admin is the
  largest gap).

---

## How to update this file at the end of a session

1. Add a new dated entry at the top of **Session log** (newest first):
   what changed, files touched, what was verified, what was not checked,
   backup/commit reference if any.
2. Update the **Current phase** checkboxes and list the active goal.
3. If a decision changed (auth storage, role gate, a new client pattern),
   edit **Decision record** instead of only logging it.
4. If a new route/table/column/page was added, update **API reference**,
   **Data model**, or **Frontend map**.
5. Move resolved items out of **Open gaps & fragile areas**.
6. Keep this file free of secrets (no keys, tokens, passwords).
