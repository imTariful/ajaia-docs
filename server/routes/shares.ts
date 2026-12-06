import type Database from 'better-sqlite3';
import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import type { RealtimeCollabHub } from '../realtime.js';
import type { AuthenticatedRequest, ShareItem, SharePermission } from '../types.js';
import { resolveDocumentAccess } from './documents.js';

const VALID_PERMISSIONS = new Set<SharePermission>(['viewer', 'commenter', 'editor']);

interface RawShareRow {
  id: string;
  document_id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  permission: SharePermission;
  can_export: number;
  can_invite: number;
  created_at: string;
}

function toShareItem(row: RawShareRow): ShareItem {
  return {
    id: row.id,
    document_id: row.document_id,
    user_id: row.user_id,
    user_name: row.user_name,
    user_email: row.user_email,
    permission: row.permission,
    can_export: Boolean(row.can_export),
    can_invite: row.permission === 'editor' && Boolean(row.can_invite),
    created_at: row.created_at,
  };
}

export function createSharesRouter(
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
    if (resolved.status === 'forbidden' || !resolved.data.capabilities.can_invite) {
      res.status(403).json({ error: 'You do not have permission to view or invite collaborators' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT ds.id, ds.document_id, ds.user_id, u.name AS user_name, u.email AS user_email,
                ds.permission, ds.can_export, ds.can_invite, ds.created_at
         FROM document_shares ds
         JOIN users u ON u.id = ds.user_id
         WHERE ds.document_id = ?
         ORDER BY ds.created_at ASC`
      )
      .all(resolved.data.document.id) as RawShareRow[];

    res.json({
      owner: {
        id: resolved.data.document.owner_id,
        name: resolved.data.document.owner_name,
        email: resolved.data.document.owner_email,
      },
      can_manage_shares: resolved.data.capabilities.can_manage_shares,
      shares: rows.map(toShareItem),
    });
  });

  router.post('/', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden' || !resolved.data.capabilities.can_invite) {
      res.status(403).json({ error: 'You do not have permission to share this document' });
      return;
    }

    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const permission = req.body?.permission as SharePermission;
    const requestedCanExport =
      typeof req.body?.can_export === 'boolean' ? req.body.can_export : true;
    const requestedCanInvite =
      typeof req.body?.can_invite === 'boolean' ? req.body.can_invite : false;

    if (!email) {
      res.status(400).json({ error: 'Collaborator email is required' });
      return;
    }
    if (!VALID_PERMISSIONS.has(permission)) {
      res.status(400).json({ error: 'Permission must be "viewer", "commenter", or "editor"' });
      return;
    }

    if (requestedCanInvite && resolved.data.role !== 'owner') {
      res.status(403).json({ error: 'Only the document owner can delegate invite permissions' });
      return;
    }

    const effectiveCanInvite =
      resolved.data.role === 'owner' && permission === 'editor' && requestedCanInvite;

    const targetUser = db
      .prepare('SELECT id, name, email FROM users WHERE email = ?')
      .get(email) as { id: string; name: string; email: string } | undefined;

    if (!targetUser) {
      res.status(404).json({ error: 'No registered user found with that email address' });
      return;
    }

    if (targetUser.id === resolved.data.document.owner_id) {
      res.status(400).json({ error: 'This user is already the owner of this document' });
      return;
    }

    const existingShare = db
      .prepare('SELECT id FROM document_shares WHERE document_id = ? AND user_id = ?')
      .get(resolved.data.document.id, targetUser.id) as { id: string } | undefined;

    if (existingShare) {
      res.status(409).json({ error: 'This user already has access to the document' });
      return;
    }

    const shareId = uuidv4();
    const createdAt = new Date().toISOString();

    db.prepare(
      `INSERT INTO document_shares (id, document_id, user_id, permission, can_export, can_invite, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      shareId,
      resolved.data.document.id,
      targetUser.id,
      permission,
      requestedCanExport ? 1 : 0,
      effectiveCanInvite ? 1 : 0,
      createdAt
    );

    const share: ShareItem = {
      id: shareId,
      document_id: resolved.data.document.id,
      user_id: targetUser.id,
      user_name: targetUser.name,
      user_email: targetUser.email,
      permission,
      can_export: requestedCanExport,
      can_invite: effectiveCanInvite,
      created_at: createdAt,
    };

    res.status(201).json({ share });
  });

  router.patch('/:shareId', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden' || !resolved.data.capabilities.can_manage_shares) {
      res.status(403).json({ error: 'Only the document owner can update collaborator permissions' });
      return;
    }

    const shareId = String(req.params.shareId);
    const existing = db
      .prepare(
        'SELECT id, user_id, permission, can_export, can_invite FROM document_shares WHERE id = ? AND document_id = ?'
      )
      .get(shareId, resolved.data.document.id) as
      | {
          id: string;
          user_id: string;
          permission: SharePermission;
          can_export: number;
          can_invite: number;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Collaborator share not found' });
      return;
    }

    const permission =
      req.body?.permission !== undefined
        ? (req.body.permission as SharePermission)
        : existing.permission;

    if (!VALID_PERMISSIONS.has(permission)) {
      res.status(400).json({ error: 'Permission must be "viewer", "commenter", or "editor"' });
      return;
    }

    const canExport =
      typeof req.body?.can_export === 'boolean'
        ? req.body.can_export
        : Boolean(existing.can_export);

    const requestedCanInvite =
      typeof req.body?.can_invite === 'boolean'
        ? req.body.can_invite
        : Boolean(existing.can_invite);

    const effectiveCanInvite = permission === 'editor' && requestedCanInvite;

    db.prepare(
      `UPDATE document_shares
       SET permission = ?, can_export = ?, can_invite = ?
       WHERE id = ? AND document_id = ?`
    ).run(
      permission,
      canExport ? 1 : 0,
      effectiveCanInvite ? 1 : 0,
      shareId,
      resolved.data.document.id
    );

    const updated = db
      .prepare(
        `SELECT ds.id, ds.document_id, ds.user_id, u.name AS user_name, u.email AS user_email,
                ds.permission, ds.can_export, ds.can_invite, ds.created_at
         FROM document_shares ds
         JOIN users u ON u.id = ds.user_id
         WHERE ds.id = ?`
      )
      .get(shareId) as RawShareRow;

    realtime?.broadcastToDocument(resolved.data.document.id, {
      type: 'access:updated',
      documentId: resolved.data.document.id,
      userId: existing.user_id,
    });

    res.json({ share: toShareItem(updated) });
  });

  router.delete('/:shareId', (req: AuthenticatedRequest, res) => {
    const resolved = resolveDocumentAccess(db, String(req.params.id), req.user!.id);
    if (resolved.status === 'not_found') {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    if (resolved.status === 'forbidden' || !resolved.data.capabilities.can_manage_shares) {
      res.status(403).json({ error: 'Only the document owner can revoke access' });
      return;
    }

    const shareId = String(req.params.shareId);
    const existing = db
      .prepare('SELECT id, user_id FROM document_shares WHERE id = ? AND document_id = ?')
      .get(shareId, resolved.data.document.id) as { id: string; user_id: string } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Collaborator share not found' });
      return;
    }

    db.prepare('DELETE FROM document_shares WHERE id = ? AND document_id = ?').run(
      shareId,
      resolved.data.document.id
    );

    realtime?.closeUserConnections(resolved.data.document.id, existing.user_id);

    res.json({ ok: true });
  });

  return router;
}
