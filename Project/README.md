# Feedback Intelligence Platform (EduPulse)

A web app where **faculty grade assignments with structured mistake tags**, and the system turns that grading data into:

- **Student personalized reports** (top recurring mistakes, score trend, class-average comparison)
- **Faculty class insights** (most common mistake tags, score distribution, and **auto-detected at-risk students**)

This is not just a gradebook — the “intelligence layer” is built on top of **mistake tags + aggregation**.

## Tech

- Node.js + Express
- MongoDB (Atlas or local)
- Static frontend (HTML/CSS/JS served by Express)

## Setup

1. Install dependencies

   - `npm install`

2. Configure environment variables

   Create/update `Project/.env`:

   - `PORT` (default `3000`)
   - `MONGO_URI` (required)
   - `DB_NAME` (default `test`)
   - `AUTH_SECRET` (required for production; signs tokens)
   - `TOKEN_TTL_SECONDS` (default `43200` / 12 hours)
   - `ENABLE_ADMIN` (`true` enables Data Studio APIs; keep `false` in production)

3. (Optional) Seed demo data into a clean DB

   - `SEED_RESET=true npm run seed`

   The script prints demo faculty/student credentials (passwords are stored **hashed** in MongoDB).

4. Run the server

   - `npm start`

Open `http://localhost:3000`.

## Scripts

- `npm start` â€” run server
- `npm run seed` â€” seed demo data (`SEED_RESET=true` wipes collections first)
- `npm run migrate:data` â€” migrate older naming to the current schema (best-effort)

## Roles + Access Control (RBAC)

- **Student-only**
  - `POST /api/submissions`
  - `GET /api/student/report`
  - `POST /api/evaluation-entries`
- **Faculty-only**
  - `GET /api/faculty/dashboard`
  - `POST /api/feedback`
  - `POST/PUT/DELETE /api/assignments`
  - `POST/PUT/DELETE /api/sections`
  - Analytics: `GET /api/analytics/*`
  - Admin Studio APIs: `GET/POST/PUT/DELETE /api/admin/*` (requires `ENABLE_ADMIN=true`)

The frontend stores the token in `localStorage` (`edupulse-session`) and sends `Authorization: Bearer <token>` automatically.

## Core Collections

- `faculties` â€” faculty accounts (bcrypt-hashed passwords)
- `students` â€” student accounts (bcrypt-hashed passwords)
- `sections` â€” course section + **mistake tag list** (per section)
- `assignments` â€” title, description, due date, max score, section linkage
- `submissions` â€” student work (text and/or uploaded file URL)
- `assignmentFeedback` â€” score + comment + **mistakeTags[]** (analytics source of truth)
- `courseEvaluations` / `evaluationEntries` â€” student-rating-faculty evaluation system

All documents have `createdAt` and `updatedAt`.

## File Uploads

Students can attach a file in the submission form.

- Frontend reads the file as base64 and posts it to `POST /api/submissions`
- Backend writes the file to `Project/uploads/` and stores `fileUrl` on the submission
- Faculty can open the uploaded file from the grading desk / queue

## API Response Format

Every API response uses:

- Success: `{ "success": true, "data": { ... } }`
- Error: `{ "success": false, "message": "..." }`

## Manual Test Checklist (Before Submit/Deploy)

1. Seed clean DB (optional but recommended)
   - `SEED_RESET=true npm run seed`

2. Student flow
   - Login as a student (`student.html`)
   - Submit an assignment with **text**, then with an **uploaded file**
   - Confirm submission shows up in the student submission history with an “Open uploaded file” link
   - Confirm student cannot call faculty endpoints (e.g., `GET /api/faculty/dashboard` should return `401/403`)

3. Faculty flow
   - Login as a faculty (`faculty.html`)
   - Verify **At-risk Students** panel populates after enough grading history exists
   - Grade a submission with mistake tags and confirm:
     - mistake-tag bar chart updates from real aggregation data
     - submission status becomes `reviewed`
     - faculty can open the uploaded file from **Submission Preview**

4. Admin Studio (development only)
   - Ensure `ENABLE_ADMIN=true` only for local/dev
   - Open `admin.html` after faculty login and confirm CRUD works for collections

