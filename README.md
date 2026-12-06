# Ajaia Docs

A collaborative rich-text document workspace inspired by Google Docs. Create, edit, import, export, comment on, version, and share documents with granular role-based permissions — all in a single Node.js process backed by SQLite.

## Features

- **Accounts & sessions** — Registration and login with bcrypt-hashed passwords, signed JWTs in `HttpOnly` cookies (with `Authorization: Bearer` support for API clients), CSRF protection on cookie-authenticated mutations, and graceful session-expiry handling.
- **Document dashboard** — Sidebar views for *All*, *Mine*, *Shared with me*, and *Recent*; live title search; list/grid layouts; loading skeletons; empty states; and guarded deletion.
- **Rich-text editor** — Tiptap v3 with headings, bold/italic/underline, lists, links, tables, callout boxes, undo/redo, keyboard shortcuts, debounced autosave, and `base_revision` optimistic-concurrency checks (`409 Conflict` on stale saves).
- **Real-time collaboration** — Authenticated WebSocket rooms (`/ws/collab`) showing live collaborator avatars and `viewing` / `editing` / `commenting` activity, plus instant `document:updated`, `comments:changed`, and `access:revoked` (close code `4003`) broadcasts.
- **Threaded comments** — Optional quoted-text selection, replies, resolve/reopen, and delete — permission-gated by role.
- **Version history** — Automatic snapshots on create/import/edit/restore, named checkpoints, read-only previews, and non-destructive restore (history is copied forward into a new revision, never overwritten).
- **Import & export** — Import `.txt`, `.md`, and `.docx` (up to 5 MB, validated by extension, MIME type, and magic bytes) into sanitized Tiptap JSON; export to `.md` or `.pdf` subject to per-share `can_export` permission. Per-document file attachments are stored on disk.
- **Granular sharing** — Invite users by email as **Viewer**, **Commenter**, or **Editor**, with per-share `can_export` and `can_invite` flags. All permissions are enforced server-side.

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS v4 |
| Editor | Tiptap v3 (`StarterKit`, `TableKit`, custom `CalloutBox`) |
| Backend | Node.js, Express, TypeScript (`tsx`) |
| Realtime | `ws` WebSocket server on `/ws/collab` |
| Database | SQLite via `better-sqlite3` (WAL mode, SQL migrations) |
| Files | `multer`, `mammoth`, `jszip` + `jsdom`, `pdfkit`, `sanitize-html` |
| Auth | `bcryptjs`, `jsonwebtoken`, `cookie-parser` |
| Tests | Vitest, Supertest, React Testing Library |

The backend stores documents as canonical Tiptap/ProseMirror JSON — the same schema is shared between client and server via `shared/tiptapExtensions.ts`.

## Database schema

SQLite file: `data/ajaia_docs.db` (configurable via `DATABASE_PATH`). Migrations live in `server/db/migrations/` and are tracked in `_migrations`.

| Table | Purpose |
| --- | --- |
| `users` | Accounts (UUID id, unique case-insensitive email, bcrypt hash) |
| `documents` | Title, `content_json`, owner, `revision`, timestamps |
| `document_shares` | Per-user `permission` (`viewer`/`commenter`/`editor`) + `can_export`/`can_invite` flags |
| `document_comments` | Threaded comments (`parent_id` self-FK), quote text, open/resolved status |
| `document_versions` | Immutable per-revision snapshots (`UNIQUE(document_id, revision)`) |
| `attachments` | Uploaded files with UUID `storage_key` on disk |

PRAGMAs: `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`.

## Quick start

Requires Node.js 20+.

```bash
npm install
npm run dev        # migrations + seed run automatically; serves app on :3000
```

Optional manual steps:

```bash
npm run db:migrate  # apply pending migrations
npm run db:seed     # seed demo accounts (idempotent)
```

Open http://localhost:3000.

### Demo accounts

Seeded automatically when the database is empty (password for all: `Password123!`):

| Email | Intended role |
| --- | --- |
| `alice@ajaia.dev` | Document owner |
| `marcus@ajaia.dev` | Editor collaborator |
| `elena@ajaia.dev` | Commenter / viewer RBAC tests |

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Dev server: Express + Vite middleware + WebSockets on port 3000 |
| `npm run build` | Production build to `dist/` |
| `npm run start` | Serve production build (`NODE_ENV=production`) |
| `npm test` | Vitest: backend API/WebSocket integration + frontend component tests |
| `npm run lint` | TypeScript check (`tsc --noEmit`) |
| `npm run db:migrate` / `db:seed` | Database migration / seeding CLIs |

## Configuration

Copy `.env.example` to `.env`. All variables have sensible local defaults.

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port (API + frontend + WebSockets) |
| `JWT_SECRET` | ephemeral in dev | **Required in production** — strong 32+ char secret |
| `CORS_ORIGINS` | localhost origins | Comma-separated allowed origins |
| `APP_URL` | — | Public app URL (added to allowed CORS origins) |
| `DATABASE_PATH` | `./data/ajaia_docs.db` | SQLite file path |
| `UPLOAD_DIR` | `./data/uploads` | Storage for uploads/imports |
| `MAX_UPLOAD_BYTES` | `5242880` | Max upload size (5 MB) |

## API overview

All `/api/documents*` routes require authentication and resolve per-request capabilities (`resolveDocumentAccess` in `server/routes/documents.ts`).

| Route | Description |
| --- | --- |
| `POST /api/auth/register`, `/login`, `/logout` | Account management |
| `GET /api/documents?scope=&q=` | List accessible documents |
| `POST /api/documents`, `POST /api/documents/import` | Create / import (`.txt`, `.md`, `.docx`) |
| `GET/PATCH/DELETE /api/documents/:id` | Read, update (revision-checked), delete |
| `GET /api/documents/:id/export?format=md\|pdf` | Export (requires `can_export`) |
| `GET/POST /api/documents/:id/attachments` | List / upload attachments |
| `GET/POST/PATCH/DELETE .../shares` | Collaborator management |
| `GET/POST/PATCH/DELETE .../comments` | Threaded comments |
| `GET/POST .../versions`, `POST .../versions/:vid/restore` | Version history & restore |
| `WS /ws/collab?documentId=` | Realtime presence & change events |

Health check: `GET /health` (also `/api/health`).

## Role permissions

| Capability | Owner | Editor | Commenter | Viewer |
| --- | :-: | :-: | :-: | :-: |
| Read | ✓ | ✓ | ✓ | ✓ |
| Edit content | ✓ | ✓ | — | — |
| Rename / delete | ✓ | — | — | — |
| Comment | ✓ | ✓ | ✓ | — |
| Restore versions | ✓ | ✓ | — | — |
| Upload attachments | ✓ | ✓ | — | — |
| Export / download | ✓ | `can_export` | `can_export` | `can_export` |
| Invite collaborators | ✓ | `can_invite` | — | — |
| Manage shares | ✓ | — | — | — |

## Deployment

### Option A — Single service (Render)

`render.yaml` defines a Render web service with a 1 GB persistent disk mounted at `/var/data` (`DATABASE_PATH=/var/data/ajaia_docs.db`, `UPLOAD_DIR=/var/data/uploads`). Set `CORS_ORIGINS` to your production origin; `JWT_SECRET` is auto-generated. Health check: `/health`.

For other hosts: build with `npm run build`, run `npm run start`, and mount a persistent volume at the `DATABASE_PATH`/`UPLOAD_DIR` locations.

### Option B — Split: Vercel frontend + Node backend

Vercel hosts only the static frontend; the Express API, SQLite database, uploads, and WebSocket server must run on a Node host (e.g. Render, Fly.io, Railway, or a VPS).

1. Deploy the backend (Option A) and note its URL, e.g. `https://ajaia-docs-api.onrender.com`.
2. On the backend, set `CORS_ORIGINS=https://your-app.vercel.app` and `APP_URL=https://your-app.vercel.app`.
3. On Vercel, set the env var `VITE_API_URL=https://ajaia-docs-api.onrender.com` and deploy — `vercel.json` serves the SPA and the client calls the backend directly for REST and WebSockets.

For local split testing, run the backend on port 3000 and the Vite dev server separately with `VITE_API_URL=http://localhost:3000`.

## Known limitations

- **No character-level merging** — concurrent edits are guarded by revision checks (`409 Conflict`) rather than CRDT/OT. Last-writer-wins after reload.
- **Single-node SQLite** — fine for one instance; horizontal scaling would need a shared database, a pub/sub broker for WebSockets, and object storage for uploads.
