import type Database from 'better-sqlite3';
import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import { v4 as uuidv4 } from 'uuid';
import {
  safeExportFilename,
  tiptapJsonToMarkdown,
  tiptapJsonToPdfBuffer,
} from '../lib/exportDoc.js';
import {
  DEFAULT_MAX_UPLOAD_BYTES,
  FileValidationError,
  deleteStoredFile,
  parseImportedDocument,
  resolveSafeUploadPath,
  saveUploadedBuffer,
  validateAttachmentBuffer,
} from '../lib/fileImport.js';
import { DEFAULT_EMPTY_DOC, validateAndSanitizeTiptapDoc } from '../lib/tiptap.js';
import type { RealtimeCollabHub } from '../realtime.js';
import type {
  AttachmentItem,
  AuthenticatedRequest,
  DocumentCapabilities,
  DocumentDetail,
  DocumentRole,
  DocumentRow,
  DocumentSummary,
  SharePermission,
} from '../types.js';

export interface DocumentAccessResult {
  document: DocumentRow & { owner_name: string; owner_email: string; share_count: number };
  role: DocumentRole;
  can_export: boolean;
  can_invite: boolean;
  capabilities: DocumentCapabilities;
}

export function buildCapabilities(
  role: DocumentRole,
  canExport: boolean,
  canInvite: boolean
): DocumentCapabilities {
  const isOwner = role === 'owner';
  const isEditor = isOwner || role === 'editor';
  const isCommenter = isEditor || role === 'commenter';

  return {
    can_edit: isEditor,
    can_rename: isOwner,
    can_delete: isOwner,
    can_comment: isCommenter,
    can_restore_versions: isEditor,
    can_export: isOwner ? true : canExport,
    can_invite: isOwner ? true : role === 'editor' && canInvite,
    can_manage_shares: isOwner,
  };
}

export function resolveDocumentAccess(
  db: Database.Database,
  documentId: string,
  userId: string
): { status: 'ok'; data: DocumentAccessResult } | { status: 'not_found' } | { status: 'forbidden' } {
  const row = db
    .prepare(
      `SELECT
         d.id, d.title, d.content_json, d.owner_id, d.revision, d.created_at, d.updated_at,
         u.name AS owner_name, u.email AS owner_email,
         (SELECT COUNT(*) FROM document_shares ds2 WHERE ds2.document_id = d.id) AS share_count
       FROM documents d
       JOIN users u ON u.id = d.owner_id
       WHERE d.id = ?`
    )
    .get(documentId) as
    | (DocumentRow & { owner_name: string; owner_email: string; share_count: number })
    | undefined;

  if (!row) {
    return { status: 'not_found' };
  }

  if (row.owner_id === userId) {
    return {
      status: 'ok',
      data: {
        document: row,
        role: 'owner',
        can_export: true,
        can_invite: true,
        capabilities: buildCapabilities('owner', true, true),
      },
    };
  }

  const share = db
    .prepare(
      'SELECT permission, can_export, can_invite FROM document_shares WHERE document_id = ? AND user_id = ?'
    )
    .get(documentId, userId) as
    | { permission: SharePermission; can_export: number; can_invite: number }
    | undefined;

  if (!share) {
    return { status: 'forbidden' };
  }

  const canExport = Boolean(share.can_export);
  const canInvite = share.permission === 'editor' && Boolean(share.can_invite);

  return {
    status: 'ok',
    data: {
      document: row,
      role: share.permission,
      can_export: canExport,
      can_invite: canInvite,
      capabilities: buildCapabilities(share.permission, canExport, canInvite),
    },
  };
}

function toSummary(access: DocumentAccessResult): DocumentSummary {
  const { document: row, role, can_export, can_invite } = access;
  return {
    id: row.id,
    title: row.title,
    owner_id: row.owner_id,
    owner_name: row.owner_name,
    owner_email: row.owner_email,
    access_role: role,
    can_export,
    can_invite,
    share_count: Number(row.share_count || 0),
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function toDetail(access: DocumentAccessResult): DocumentDetail {
  return {
    ...toSummary(access),
    content_json: JSON.parse(access.document.content_json) as Record<string, unknown>,
    capabilities: access.capabilities,
  };
}

export function createDocumentsRouter(
  db: Database.Database,
  uploadDir: string,
  maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES,
  realtime?: RealtimeCollabHub
): Router {
  const router = Router();

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxUploadBytes,
      files: 1,
    },
  });

  // List accessible documents (scope: all | owned | shared | recent, q: search)
  router.get('/', (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const scope = typeof req.query.scope === 'string' ? req.query.scope : 'all';
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    let whereClause = '(d.owner_id = ? OR ds.user_id = ?)';
    const params: Array<string | number> = [userId, userId];

    if (scope === 'owned') {
      whereClause = 'd.owner_id = ?';
      params.splice(0, params.length, userId);
    } else if (scope === 'shared') {
      whereClause = 'd.owner_id != ? AND ds.user_id = ?';
      params.splice(0, params.length, userId, userId);
    }

    if (search.length > 0) {
      whereClause += ' AND d.title LIKE ?';
      params.push(`%${search}%`);
    }

    const limitClause = scope === 'recent' ? 'LIMIT 12' : '';

    const rows = db
      .prepare(
        `SELECT
           d.id, d.title, d.owner_id, d.revision, d.created_at, d.updated_at,
           u.name AS owner_name, u.email AS owner_email,
           CASE
             WHEN d.owner_id = ? THEN 'owner'
             ELSE ds.permission
           END AS access_role,
           CASE
             WHEN d.owner_id = ? THEN 1
             ELSE COALESCE(ds.can_export, 1)
           END AS can_export,
           CASE
             WHEN d.owner_id = ? THEN 1
             WHEN ds.permission = 'editor' THEN COALESCE(ds.can_invite, 0)
             ELSE 0
           END AS can_invite,
           (SELECT COUNT(*) FROM document_shares ds2 WHERE ds2.document_id = d.id) AS share_count
         FROM documents d
         JOIN users u ON u.id = d.owner_id
         LEFT JOIN document_shares ds ON ds.document_id = d.id AND ds.user_id = ?
         WHERE ${whereClause}
         ORDER BY d.updated_at DESC
         ${limitClause}`
      )
      .all(userId, userId, userId, userId, ...params) as Array<
      Omit<DocumentSummary, 'share_count' | 'can_export' | 'can_invite'> & {
        share_count: number;
        can_export: number;
        can_invite: number;
      }
    >;

    res.json({
      documents: rows.map((row) => ({
        ...row,
        can_export: Boolean(row.can_export),
        can_invite: Boolean(row.can_invite),
        share_count: Number(row.share_count || 0),
      })),
    });
  });

  // Create new document
  router.post('/', (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const title = rawTitle.length > 0 ? rawTitle.slice(0, 160) : 'Untitled Document';

    let contentJson = DEFAULT_EMPTY_DOC;
    if (req.body?.content_json !== undefined) {
      try {
        contentJson = validateAndSanitizeTiptapDoc(req.body.content_json);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid document content' });
        return;
      }
    }

    const id = uuidv4();
    const now = new Date().toISOString();
    const serialized = JSON.stringify(contentJson);

    const createTx = db.transaction(() => {
      db.prepare(
        'INSERT INTO documents (id, title, content_json, owner_id, revision, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)'
      ).run(id, title, serialized, userId, now, now);

      db.prepare(
        `INSERT INTO document_versions (id, document_id, revision, title, content_json, created_by, summary, created_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?)`
      ).run(uuidv4(), id, title, serialized, userId, 'Initial version', now);
    });
    createTx();

    const resolved = resolveDocumentAccess(db, id, userId);
    if (resolved.status !== 'ok') {
      res.status(500).json({ error: 'Failed to load created document' });
      return;
    }

    res.status(201).json({ document: toDetail(resolved.data) });
  });

  // Import document (.txt, .md, .docx)
  router.post('/import', upload.single('file'), async (req: AuthenticatedRequest, res, next) => {
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Please select a file to import (.txt, .md, or .docx)' });
        return;
      }

      const parsed = await parseImportedDocument(
        file.originalname,
        file.mimetype,
        file.buffer,
        maxUploadBytes
      );

      const userId = req.user!.id;
      const docId = uuidv4();
      const attachmentId = uuidv4();
      const now = new Date().toISOString();
      const storageKey = saveUploadedBuffer(uploadDir, parsed.ext, file.buffer);
      const serialized = JSON.stringify(parsed.contentJson);

      try {
        const persistImport = db.transaction(() => {
          db.prepare(
            'INSERT INTO documents (id, title, content_json, owner_id, revision, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)'
          ).run(docId, parsed.title, serialized, userId, now, now);

          db.prepare(
            `INSERT INTO document_versions (id, document_id, revision, title, content_json, created_by, summary, created_at)
             VALUES (?, ?, 1, ?, ?, ?, ?, ?)`
          ).run(
            uuidv4(),
            docId,
            parsed.title,
            serialized,
            userId,
            `Imported from ${file.originalname.slice(0, 80)}`,
            now
          );

          db.prepare(
            `INSERT INTO attachments (id, document_id, original_filename, storage_key, content_type, file_size, uploaded_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            attachmentId,
            docId,
            file.originalname.slice(0, 255),
            storageKey,
            parsed.normalizedMime,
            file.size,
            userId,
            now
          );
        });
        persistImport();
      } catch (err) {
        deleteStoredFile(uploadDir, storageKey);
        throw err;
      }

      const resolved = resolveDocumentAccess(db, docId, userId);
      if (resolved.status !== 'ok') {
        res.status(500).json({ error: 'Failed to load imported document' });
        return;
      }

      res.status(201).json({
        document: toDetail(resolved.data),
        warnings: parsed.warnings,
      });
    } catch (err) {
      if (err instanceof FileValidationError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  // Get single document
  router.get('/:id', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden') {
      res.status(403).json({ error: 'You do not have access to this document' });
      return;
    }

    res.json({ document: toDetail(resolved.data) });
  });

  // Export document to PDF or Markdown
  router.get('/:id/export', async (req: AuthenticatedRequest, res, next) => {
    try {
      const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
      if (resolved.status === 'not_found') {
        res.status(404).json({ error: 'Document not found' });
        return;
      }
      if (resolved.status === 'forbidden') {
        res.status(403).json({ error: 'You do not have access to this document' });
        return;
      }
      if (!resolved.data.capabilities.can_export) {
        res.status(403).json({ error: 'Exporting is disabled for your access level on this document' });
        return;
      }

      const rawFormat = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'md';
      if (rawFormat !== 'md' && rawFormat !== 'pdf') {
        res.status(400).json({ error: 'Export format must be "pdf" or "md"' });
        return;
      }

      const doc = resolved.data.document;
      const contentJson = JSON.parse(doc.content_json) as Record<string, unknown>;
      const filename = safeExportFilename(doc.title, rawFormat);

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

      if (rawFormat === 'md') {
        const markdown = tiptapJsonToMarkdown(doc.title, contentJson);
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.send(markdown);
        return;
      }

      const pdfBuffer = await tiptapJsonToPdfBuffer(doc.title, contentJson);
      res.setHeader('Content-Type', 'application/pdf');
      res.send(pdfBuffer);
    } catch (err) {
      next(err);
    }
  });

  // Update document title and/or content with revision-based optimistic concurrency check
  router.patch('/:id', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden') {
      res.status(403).json({ error: 'You do not have access to this document' });
      return;
    }

    const { document: existing, role, capabilities } = resolved.data;
    if (!capabilities.can_edit) {
      res.status(403).json({ error: 'Your access level does not allow editing this document' });
      return;
    }

    const hasTitleField = req.body?.title !== undefined;
    const hasContentField = req.body?.content_json !== undefined;
    if (!hasTitleField && !hasContentField) {
      res.status(400).json({ error: 'Provide title or content_json to update' });
      return;
    }

    let nextTitle = existing.title;
    if (hasTitleField) {
      if (typeof req.body.title !== 'string') {
        res.status(400).json({ error: 'Document title must be a string' });
        return;
      }
      const trimmedTitle = req.body.title.trim();
      if (trimmedTitle.length === 0 || trimmedTitle.length > 160) {
        res.status(400).json({ error: 'Document title must be between 1 and 160 characters' });
        return;
      }
      if (trimmedTitle !== existing.title && !capabilities.can_rename) {
        res.status(403).json({ error: 'Only the document owner can rename this document' });
        return;
      }
      nextTitle = trimmedTitle;
    }

    let nextContentString = existing.content_json;
    if (hasContentField) {
      try {
        const sanitized = validateAndSanitizeTiptapDoc(req.body.content_json);
        nextContentString = JSON.stringify(sanitized);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid document content' });
        return;
      }
    }

    const requestedRevision =
      typeof req.body?.base_revision === 'number' && Number.isInteger(req.body.base_revision)
        ? req.body.base_revision
        : typeof req.body?.base_version === 'number' && Number.isInteger(req.body.base_version)
          ? req.body.base_version
          : null;

    if (requestedRevision !== null && requestedRevision < existing.revision) {
      res.status(409).json({
        error: 'This document was modified elsewhere. Reload to view the latest revision.',
        latest_revision: existing.revision,
      });
      return;
    }

    const now = new Date().toISOString();
    const nextRevision = existing.revision + 1;
    const summary =
      hasTitleField && !hasContentField && role === 'owner'
        ? 'Renamed document'
        : 'Edited document';

    const updateTx = db.transaction(() => {
      const result = db
        .prepare(
          `UPDATE documents
           SET title = ?, content_json = ?, revision = ?, updated_at = ?
           WHERE id = ? AND revision = ?`
        )
        .run(nextTitle, nextContentString, nextRevision, now, existing.id, existing.revision);

      if (result.changes > 0) {
        db.prepare(
          `INSERT OR IGNORE INTO document_versions (id, document_id, revision, title, content_json, created_by, summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(uuidv4(), existing.id, nextRevision, nextTitle, nextContentString, req.user!.id, summary, now);
      }

      return result;
    });

    const updateResult = updateTx();

    if (updateResult.changes === 0) {
      res.status(409).json({
        error: 'Document revision changed concurrently. Please reload and try again.',
      });
      return;
    }

    const updated = resolveDocumentAccess(db, existing.id, req.user!.id);
    if (updated.status !== 'ok') {
      res.status(500).json({ error: 'Failed to reload updated document' });
      return;
    }

    realtime?.broadcastToDocument(
      existing.id,
      {
        type: 'document:updated',
        documentId: existing.id,
        revision: nextRevision,
        title: nextTitle,
        updated_by: req.user!.name,
        updated_at: now,
      },
      req.user!.id
    );

    res.json({ document: toDetail(updated.data) });
  });

  // Delete document (owner only)
  router.delete('/:id', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden' || !resolved.data.capabilities.can_delete) {
      res.status(403).json({ error: 'Only the document owner can delete this document' });
      return;
    }

    const docId = resolved.data.document.id;
    const attachments = db
      .prepare('SELECT storage_key FROM attachments WHERE document_id = ?')
      .all(docId) as Array<{ storage_key: string }>;

    db.prepare('DELETE FROM documents WHERE id = ?').run(docId);

    for (const att of attachments) {
      deleteStoredFile(uploadDir, att.storage_key);
    }

    res.json({ ok: true });
  });

  // List attachments for a document
  router.get('/:id/attachments', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden') {
      res.status(403).json({ error: 'You do not have access to this document' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT a.id, a.document_id, a.original_filename, a.content_type, a.file_size, a.uploaded_by, u.name AS uploaded_by_name, a.created_at
         FROM attachments a
         JOIN users u ON u.id = a.uploaded_by
         WHERE a.document_id = ?
         ORDER BY a.created_at DESC`
      )
      .all(resolved.data.document.id) as AttachmentItem[];

    res.json({ attachments: rows });
  });

  // Upload an attachment to an existing document (owner or editor)
  router.post('/:id/attachments', upload.single('file'), (req: AuthenticatedRequest, res, next) => {
    try {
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
        res.status(403).json({ error: 'Only owners and editors can upload attachments' });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Please select a file to upload' });
        return;
      }

      const validated = validateAttachmentBuffer(
        file.originalname,
        file.mimetype,
        file.buffer,
        maxUploadBytes
      );

      const attachmentId = uuidv4();
      const now = new Date().toISOString();
      const storageKey = saveUploadedBuffer(uploadDir, validated.ext, file.buffer);

      try {
        db.prepare(
          `INSERT INTO attachments (id, document_id, original_filename, storage_key, content_type, file_size, uploaded_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          attachmentId,
          resolved.data.document.id,
          file.originalname.slice(0, 255),
          storageKey,
          validated.normalizedMime,
          file.size,
          req.user!.id,
          now
        );
      } catch (err) {
        deleteStoredFile(uploadDir, storageKey);
        throw err;
      }

      const created = db
        .prepare(
          `SELECT a.id, a.document_id, a.original_filename, a.content_type, a.file_size, a.uploaded_by, u.name AS uploaded_by_name, a.created_at
           FROM attachments a
           JOIN users u ON u.id = a.uploaded_by
           WHERE a.id = ?`
        )
        .get(attachmentId) as AttachmentItem;

      res.status(201).json({ attachment: created });
    } catch (err) {
      if (err instanceof FileValidationError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  // Download an attachment (authenticated user with document access & export permission)
  router.get('/:id/attachments/:attachmentId', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden') {
      res.status(403).json({ error: 'You do not have access to this document' });
      return;
    }
    if (!resolved.data.capabilities.can_export) {
      res.status(403).json({ error: 'Downloading attachments is disabled for your access level' });
      return;
    }

    const row = db
      .prepare(
        'SELECT id, original_filename, storage_key, content_type FROM attachments WHERE id = ? AND document_id = ?'
      )
      .get(String(req.params.attachmentId), resolved.data.document.id) as
      | { id: string; original_filename: string; storage_key: string; content_type: string }
      | undefined;

    if (!row) {
      res.status(404).json({ error: 'Attachment not found' });
      return;
    }

    const filePath = resolveSafeUploadPath(uploadDir, row.storage_key);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Attachment file is missing from storage' });
      return;
    }

    res.setHeader('Content-Type', row.content_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.download(filePath, row.original_filename);
  });

  return router;
}
