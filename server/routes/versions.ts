import type Database from 'better-sqlite3';
import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import type { RealtimeCollabHub } from '../realtime.js';
import type {
  AuthenticatedRequest,
  DocumentVersionDetail,
  DocumentVersionSummary,
} from '../types.js';
import { resolveDocumentAccess } from './documents.js';

export function createVersionsRouter(
  db: Database.Database,
  realtime?: RealtimeCollabHub
): Router {
  const router = Router({ mergeParams: true });

  router.get('/', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden') {
      res.status(403).json({ error: 'You do not have access to this document' });
      return;
    }

    const versions = db
      .prepare(
        `SELECT v.id, v.document_id, v.revision, v.title, v.created_by, u.name AS created_by_name, v.summary, v.created_at
         FROM document_versions v
         JOIN users u ON u.id = v.created_by
         WHERE v.document_id = ?
         ORDER BY v.revision DESC`
      )
      .all(resolved.data.document.id) as DocumentVersionSummary[];

    res.json({ versions });
  });

  router.get('/:versionId', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden') {
      res.status(403).json({ error: 'You do not have access to this document' });
      return;
    }

    const row = db
      .prepare(
        `SELECT v.id, v.document_id, v.revision, v.title, v.content_json, v.created_by, u.name AS created_by_name, v.summary, v.created_at
         FROM document_versions v
         JOIN users u ON u.id = v.created_by
         WHERE v.id = ? AND v.document_id = ?`
      )
      .get(String(req.params.versionId), resolved.data.document.id) as
      | (Omit<DocumentVersionDetail, 'content_json'> & { content_json: string })
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Version not found' });
      return;
    }

    res.json({
      version: {
        ...row,
        content_json: JSON.parse(row.content_json) as Record<string, unknown>,
      },
    });
  });

  // Save a named version checkpoint on current revision
  router.post('/', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden') {
      res.status(403).json({ error: 'You do not have access to this document' });
      return;
    }
    if (!resolved.data.capabilities.can_edit) {
      res.status(403).json({ error: 'Only owners and editors can create version checkpoints' });
      return;
    }

    const rawSummary = typeof req.body?.summary === 'string' ? req.body.summary.trim() : '';
    const summary = rawSummary.length > 0 ? rawSummary.slice(0, 120) : 'Named checkpoint';
    const doc = resolved.data.document;
    const now = new Date().toISOString();

    const existing = db
      .prepare('SELECT id FROM document_versions WHERE document_id = ? AND revision = ?')
      .get(doc.id, doc.revision) as { id: string } | undefined;

    let versionId: string;
    if (existing) {
      versionId = existing.id;
      db.prepare('UPDATE document_versions SET summary = ? WHERE id = ?').run(summary, versionId);
    } else {
      versionId = uuidv4();
      db.prepare(
        `INSERT INTO document_versions (id, document_id, revision, title, content_json, created_by, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(versionId, doc.id, doc.revision, doc.title, doc.content_json, req.user!.id, summary, now);
    }

    const version = db
      .prepare(
        `SELECT v.id, v.document_id, v.revision, v.title, v.created_by, u.name AS created_by_name, v.summary, v.created_at
         FROM document_versions v
         JOIN users u ON u.id = v.created_by
         WHERE v.id = ?`
      )
      .get(versionId) as DocumentVersionSummary;

    res.status(201).json({ version });
  });

  // Restore a historical version as a new incremented revision (owner or editor)
  router.post('/:versionId/restore', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden') {
      res.status(403).json({ error: 'You do not have access to this document' });
      return;
    }
    if (!resolved.data.capabilities.can_restore_versions) {
      res.status(403).json({ error: 'Only owners and editors can restore document versions' });
      return;
    }

    const target = db
      .prepare('SELECT id, revision, title, content_json FROM document_versions WHERE id = ? AND document_id = ?')
      .get(String(req.params.versionId), resolved.data.document.id) as
      | { id: string; revision: number; title: string; content_json: string }
      | undefined;

    if (!target) {
      res.status(404).json({ error: 'Version not found' });
      return;
    }

    const doc = resolved.data.document;
    const nextRevision = doc.revision + 1;
    const nextTitle = resolved.data.role === 'owner' ? target.title : doc.title;
    const now = new Date().toISOString();

    const restoreTx = db.transaction(() => {
      db.prepare(
        'UPDATE documents SET title = ?, content_json = ?, revision = ?, updated_at = ? WHERE id = ?'
      ).run(nextTitle, target.content_json, nextRevision, now, doc.id);

      db.prepare(
        `INSERT INTO document_versions (id, document_id, revision, title, content_json, created_by, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        uuidv4(),
        doc.id,
        nextRevision,
        nextTitle,
        target.content_json,
        req.user!.id,
        `Restored from revision ${target.revision}`,
        now
      );
    });

    restoreTx();

    realtime?.broadcastToDocument(doc.id, {
      type: 'document:updated',
      documentId: doc.id,
      revision: nextRevision,
      title: nextTitle,
      updated_by: req.user!.name,
      updated_at: now,
    });

    res.json({
      ok: true,
      revision: nextRevision,
      title: nextTitle,
      content_json: JSON.parse(target.content_json) as Record<string, unknown>,
      updated_at: now,
    });
  });

  return router;
}
