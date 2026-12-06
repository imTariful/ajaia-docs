# Architecture

## Overview

Ajaia Docs is a single-process full-stack app: one Node.js HTTP server serves the REST API, the built React frontend, and a WebSocket endpoint, with SQLite as the only datastore.

```
Browser (React SPA)
   │  HTTPS / WS
   ▼
server.ts ── Express app (server/app.ts)
   │            ├── /api/auth          auth.ts
   │            ├── /api/documents     documents.ts (+ shares/comments/versions routers)
   │            └── /health
   ├── Vite dev middleware (dev) or dist/ static files (prod)
   └── WebSocket /ws/collab ── RealtimeCollabHub (server/realtime.ts)
   ▼
SQLite (better-sqlite3)  +  filesystem uploads (UPLOAD_DIR)
```

**Stack choice:** Express + TypeScript + `better-sqlite3` + `ws` keeps the entire backend in one Node.js process alongside the Vite dev server, requires no external services, and lets client and server share one TypeScript codebase and one Tiptap schema (`shared/tiptapExtensions.ts`).

## Request lifecycle

1. `server.ts` creates the DB connection (`server/db/connection.ts`), runs migrations (`server/db/migrator.ts`), seeds demo data (`server/db/seed.ts`), builds the app via `createServerBundle` (`server/app.ts`), then attaches Vite middleware (dev) or `dist/` static serving (prod) and the WebSocket hub to one `http.Server`.
2. `requireAuth` (`server/middleware/auth.ts`) accepts a JWT from the `ajaia_session` HttpOnly cookie or an `Authorization: Bearer` header. Cookie-authenticated mutations must pass a CSRF check (matching Origin/Host or `X-Requested-With` header).
3. Document routes call `resolveDocumentAccess(db, documentId, userId)` (`server/routes/documents.ts`), which returns the document row plus a role-derived `DocumentCapabilities` object. Every handler enforces the relevant capability before touching data.

## Data model & persistence

Tables: `users`, `documents`, `document_shares`, `document_comments`, `document_versions`, `attachments` (see README for details). Key mechanics:

- **PRAGMAs**: WAL journal, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`. `SQLITE_BUSY` surfaces as a retryable `503`.
- **Migrations**: versioned `.sql` files applied transactionally and recorded in `_migrations`.
- **Optimistic concurrency**: every `PATCH /api/documents/:id` sends `base_revision`; the UPDATE is guarded by `WHERE id = ? AND revision = ?` inside a `db.transaction`, returning `409` on conflict.
- **Versioning**: each successful write inserts an immutable `document_versions` snapshot (`UNIQUE(document_id, revision)`). Restoring copies a snapshot forward into a new revision — history is never rewritten.

## Document content & sanitization

`documents.content_json` stores canonical Tiptap/ProseMirror JSON (`{ type: 'doc', ... }`), never raw HTML. On every write, `validateAndSanitizeTiptapDoc` (`server/lib/tiptap.ts`) enforces:

- payload ≤ 2 MB, nesting depth ≤ 40, bounded node/mark types
- link hrefs restricted to `http:`, `https:`, `mailto:`, anchors, and relative paths
- shared schema via `shared/tiptapExtensions.ts` (StarterKit + TableKit + `CalloutBox`)

Imports (`.txt`, `.md`, `.docx`) go through `server/lib/fileImport.ts`: extension + MIME + magic-byte/UTF-8 validation, then conversion to sanitized Tiptap JSON — `.docx` via `mammoth` with a `JSZip`/`JSDOM` pre-pass that preserves tables, DrawingML/VML text boxes, and bordered paragraph boxes.

Exports (`server/lib/exportDoc.ts`) serialize the same JSON to Markdown or PDF (`pdfkit`), gated by `can_export`.

## Realtime collaboration

`RealtimeCollabHub` (`server/realtime.ts`) uses `WebSocketServer({ noServer: true })` and handles `upgrade` events for `/ws/collab` only:

1. Authenticates via the session cookie or `?token=` query param, then runs `resolveDocumentAccess` — rejects with HTTP `401`/`403` before upgrade.
2. Sockets join a per-document room; clients report `activity` (`viewing`/`editing`/`commenting`, role-gated) and the hub rebroadcasts `presence:state`.
3. REST mutations broadcast `document:updated`, `comments:changed`, and `access:updated` to the room. Revoking a share calls `closeUserConnections`, which sends `access:revoked` and closes with code `4003`.

There is no CRDT: simultaneous unsynced edits are resolved by the revision check (`409` + reload prompt), not character-level merge.

## RBAC matrix

Capabilities are computed per request by `buildCapabilities(role, can_export, can_invite)`:

| Capability | Owner | Editor | Commenter | Viewer |
| --- | :-: | :-: | :-: | :-: |
| `can_edit` (content) | ✓ | ✓ | — | — |
| `can_rename`, `can_delete`, `can_manage_shares` | ✓ | — | — | — |
| `can_comment` | ✓ | ✓ | ✓ | — |
| `can_restore_versions`, attachments | ✓ | ✓ | — | — |
| `can_export` | ✓ | flag (default on) | flag | flag |
| `can_invite` | ✓ | flag (default off; cannot escalate or modify existing shares) | — | — |

## Frontend

- `src/App.tsx` — session bootstrap, History-API routing (`/` dashboard, `/documents/:id` editor), toast notifications.
- `src/components/DashboardView.tsx` — document list with search and scope filters.
- `src/components/EditorView.tsx` — Tiptap editor; 650 ms debounced autosave with `AbortController` cancellation of superseded requests and `editRevisionRef` tracking so "Saved" only displays when the latest local edit is persisted.
- `CommentsPanel`, `ShareModal`, `VersionHistoryPanel`, `ImportModal`, `AuthView` — feature panels.
- `src/lib/api.ts` — typed fetch client; `setUnauthorizedHandler` redirects to login on session expiry.

## Testing

`npm test` (Vitest) covers:

- `tests/backend/api.test.ts` — Supertest against a real Express app on a temporary file-backed SQLite DB, plus live `ws` WebSocket upgrade/presence tests.
- `tests/frontend/components.test.tsx` — React Testing Library component tests in jsdom.

`npm run lint` runs `tsc --noEmit`; `npm run build` produces the `dist/` bundle served in production.
