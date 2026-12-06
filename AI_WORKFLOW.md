# AI Workflow Note

This document describes how AI-assisted tooling was used during development and how the resulting code was verified.

## Tools used

- **AI coding assistant**: an agentic coding tool (Devin) running in the project workspace with access to the filesystem, shell, and a browser preview.
- **Verification tooling**: Vitest + Supertest (backend API and WebSocket integration tests), React Testing Library (frontend component tests), `tsc --noEmit` (type checking), `vite build` (production bundling), and manual browser verification against the running dev server.

## Where AI assistance accelerated development

- **Schema, migrations, and shared types**: iterative SQLite migrations (`001_initial.sql`, `002_collab_versions_rbac.sql`), the shared client/server Tiptap extension schema (`shared/tiptapExtensions.ts`), and typed REST/WebSocket payloads.
- **File import/export pipelines**: the `.docx` `JSZip` + `JSDOM` XML normalizer (preserving tables, DrawingML/VML text boxes, and bordered paragraph boxes), sanitized Markdown import, and the server-side Markdown/PDF export serializer (`server/lib/exportDoc.ts`, built on `pdfkit`).
- **Realtime and review workflows**: the `RealtimeCollabHub` WebSocket server (`/ws/collab`), threaded comments (`server/routes/comments.ts`), and version snapshots/restores (`server/routes/versions.ts`).
- **Test coverage**: isolated file-backed SQLite integration tests (including in-memory `.docx` ZIP builders and live WebSocket upgrade tests) alongside jsdom React component tests.

## Engineering decisions made during development

1. **Runtime stack**: the backend is implemented in Express + TypeScript + `better-sqlite3` + `ws` rather than Python/FastAPI, since the target runtime provides Node.js only. This preserves equivalent REST/WebSocket contracts, relational migrations, and server-enforced security.
2. **Tiptap v3 extension configuration**: Tiptap v3's `StarterKit` already bundles Link and Underline, so those are configured inside `StarterKit.configure(...)` rather than registered as separate extensions (avoiding duplicate-extension warnings).
3. **DOCX fidelity**: default `mammoth` conversion drops DrawingML text boxes and duplicates `mc:AlternateContent` fallbacks, and naive HTML sanitization strips `<table>`/`<div>` wrappers. A `JSZip` + `JSDOM` XML pre-processor plus shared `TableKit`/`CalloutBox` extensions lets Word tables and boxes round-trip into editable Tiptap nodes and PDF/Markdown exports.
4. **WebSocket mounting**: `WebSocketServer({ noServer: true })` is attached only to `/ws/collab` upgrade events on the shared `http.Server`, reusing the same JWT verification and `resolveDocumentAccess` RBAC check as REST routes.
5. **Session bootstrap**: `GET /api/auth/session` returns `200 { user: null }` for unauthenticated clients so the SPA boots cleanly, while `/api/auth/me` stays strictly `401`.

## Verification

- `npm test` — Vitest suite: backend API/WebSocket integration tests and frontend React component tests (13 tests).
- `npm run lint` — strict TypeScript check (`tsc --noEmit`).
- `npm run build` — production Vite bundle.
- Manual verification — exercised the running app in a real browser (auth, editing, sharing, comments, versions, import/export).
