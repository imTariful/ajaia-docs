import type Database from 'better-sqlite3';
import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import type { RealtimeCollabHub } from '../realtime.js';
import type { AuthenticatedRequest, CommentItem, CommentStatus } from '../types.js';
import { resolveDocumentAccess } from './documents.js';

const VALID_STATUSES = new Set<CommentStatus>(['open', 'resolved']);

export function createCommentsRouter(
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

    const comments = db
      .prepare(
        `SELECT
           c.id, c.document_id, c.author_id, u.name AS author_name, u.email AS author_email,
           c.parent_id, c.quote_text, c.body, c.status,
           c.resolved_by, ru.name AS resolved_by_name, c.created_at, c.updated_at
         FROM document_comments c
         JOIN users u ON u.id = c.author_id
         LEFT JOIN users ru ON ru.id = c.resolved_by
         WHERE c.document_id = ?
         ORDER BY c.created_at ASC`
      )
      .all(resolved.data.document.id) as CommentItem[];

    res.json({ comments });
  });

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
    if (!resolved.data.capabilities.can_comment) {
      res.status(403).json({ error: 'Viewers cannot add comments' });
      return;
    }

    const rawBody = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    const parentId = typeof req.body?.parent_id === 'string' ? req.body.parent_id.trim() : null;
    const quoteText =
      typeof req.body?.quote_text === 'string' && req.body.quote_text.trim().length > 0
        ? req.body.quote_text.trim().slice(0, 500)
        : null;

    if (rawBody.length === 0 || rawBody.length > 2000) {
      res.status(400).json({ error: 'Comment text must be between 1 and 2000 characters' });
      return;
    }

    if (parentId) {
      const parent = db
        .prepare('SELECT id FROM document_comments WHERE id = ? AND document_id = ?')
        .get(parentId, resolved.data.document.id);
      if (!parent) {
        res.status(404).json({ error: 'Parent comment not found' });
        return;
      }
    }

    const id = uuidv4();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO document_comments
       (id, document_id, author_id, parent_id, kind, quote_text, suggested_text, body, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'comment', ?, NULL, ?, 'open', ?, ?)`
    ).run(
      id,
      resolved.data.document.id,
      req.user!.id,
      parentId,
      quoteText,
      rawBody,
      now,
      now
    );

    const created = db
      .prepare(
        `SELECT
           c.id, c.document_id, c.author_id, u.name AS author_name, u.email AS author_email,
           c.parent_id, c.quote_text, c.body, c.status,
           c.resolved_by, NULL AS resolved_by_name, c.created_at, c.updated_at
         FROM document_comments c
         JOIN users u ON u.id = c.author_id
         WHERE c.id = ?`
      )
      .get(id) as CommentItem;

    realtime?.broadcastToDocument(resolved.data.document.id, {
      type: 'comments:changed',
      documentId: resolved.data.document.id,
    });

    res.status(201).json({ comment: created });
  });

  router.patch('/:commentId', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden') {
      res.status(403).json({ error: 'You do not have access to this document' });
      return;
    }

    const commentId = String(req.params.commentId);
    const existing = db
      .prepare('SELECT id, author_id, status FROM document_comments WHERE id = ? AND document_id = ?')
      .get(commentId, resolved.data.document.id) as
      | { id: string; author_id: string; status: CommentStatus }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Comment not found' });
      return;
    }

    const nextStatus = req.body?.status as CommentStatus;
    if (!VALID_STATUSES.has(nextStatus)) {
      res.status(400).json({ error: 'Status must be "open" or "resolved"' });
      return;
    }

    const canResolveComment =
      resolved.data.capabilities.can_edit || existing.author_id === req.user!.id;
    if (!canResolveComment) {
      res.status(403).json({ error: 'You do not have permission to update this comment' });
      return;
    }

    const now = new Date().toISOString();
    const resolvedBy = nextStatus === 'open' ? null : req.user!.id;

    db.prepare(
      'UPDATE document_comments SET status = ?, resolved_by = ?, updated_at = ? WHERE id = ?'
    ).run(nextStatus, resolvedBy, now, existing.id);

    const updated = db
      .prepare(
        `SELECT
           c.id, c.document_id, c.author_id, u.name AS author_name, u.email AS author_email,
           c.parent_id, c.quote_text, c.body, c.status,
           c.resolved_by, ru.name AS resolved_by_name, c.created_at, c.updated_at
         FROM document_comments c
         JOIN users u ON u.id = c.author_id
         LEFT JOIN users ru ON ru.id = c.resolved_by
         WHERE c.id = ?`
      )
      .get(commentId) as CommentItem;

    realtime?.broadcastToDocument(resolved.data.document.id, {
      type: 'comments:changed',
      documentId: resolved.data.document.id,
    });

    res.json({ comment: updated });
  });

  router.delete('/:commentId', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden') {
      res.status(403).json({ error: 'You do not have access to this document' });
      return;
    }

    const commentId = String(req.params.commentId);
    const existing = db
      .prepare('SELECT id, author_id FROM document_comments WHERE id = ? AND document_id = ?')
      .get(commentId, resolved.data.document.id) as { id: string; author_id: string } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Comment not found' });
      return;
    }

    if (resolved.data.role !== 'owner' && existing.author_id !== req.user!.id) {
      res.status(403).json({ error: 'Only the document owner or comment author can delete this comment' });
      return;
    }

    db.prepare('DELETE FROM document_comments WHERE id = ?').run(commentId);

    realtime?.broadcastToDocument(resolved.data.document.id, {
      type: 'comments:changed',
      documentId: resolved.data.document.id,
    });

    res.json({ ok: true });
  });

  return router;
}
