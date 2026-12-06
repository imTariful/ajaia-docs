# Submission — Ajaia Docs

A collaborative rich-text document workspace (React + Express + SQLite) with real-time presence, threaded comments, version history, file import/export, and granular role-based sharing.

## Included

| Item | Location |
| --- | --- |
| Source code — frontend | `src/` (React 19 + TypeScript + Vite + Tailwind + Tiptap) |
| Source code — backend | `server/` (Express + TypeScript + better-sqlite3 + ws) |
| Shared schema | `shared/tiptapExtensions.ts` |
| Entry point | `server.ts`, `index.html` |
| Database migrations & seed | `server/db/migrations/`, `server/db/seed.ts` |
| Tests | `tests/backend/api.test.ts`, `tests/frontend/components.test.tsx` |
| Configuration | `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `.env.example`, `render.yaml` |
| Setup & run instructions | `README.md` |
| Architecture note | `ARCHITECTURE.md` |
| AI workflow note | `AI_WORKFLOW.md` |
| This file | `SUBMISSION.md` |

## Quick start

```bash
npm install
npm run dev
```

Then open http://localhost:3000. See `README.md` for full setup, demo accounts, configuration, and deployment details.

## Verification performed

- `npm test` — 13 tests passing (backend API/WebSocket integration + frontend components)
- `npm run lint` — `tsc --noEmit` clean
- `npm run build` — production build succeeds
