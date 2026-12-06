import type { Request } from 'express';

export type SharePermission = 'viewer' | 'commenter' | 'editor';
export type DocumentRole = 'owner' | SharePermission;

export interface SafeUser {
  id: string;
  name: string;
  email: string;
  created_at: string;
}

export interface UserRow extends SafeUser {
  password_hash: string;
}

export interface DocumentRow {
  id: string;
  title: string;
  content_json: string;
  owner_id: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface DocumentCapabilities {
  can_edit: boolean;
  can_rename: boolean;
  can_delete: boolean;
  can_comment: boolean;
  can_restore_versions: boolean;
  can_export: boolean;
  can_invite: boolean;
  can_manage_shares: boolean;
}

export interface DocumentSummary {
  id: string;
  title: string;
  owner_id: string;
  owner_name: string;
  owner_email: string;
  access_role: DocumentRole;
  can_export: boolean;
  can_invite: boolean;
  share_count: number;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface DocumentDetail extends DocumentSummary {
  content_json: Record<string, unknown>;
  capabilities: DocumentCapabilities;
}

export interface ShareItem {
  id: string;
  document_id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  permission: SharePermission;
  can_export: boolean;
  can_invite: boolean;
  created_at: string;
}

export interface AttachmentItem {
  id: string;
  document_id: string;
  original_filename: string;
  content_type: string;
  file_size: number;
  uploaded_by: string;
  uploaded_by_name?: string;
  created_at: string;
}

export type CommentStatus = 'open' | 'resolved';

export interface CommentItem {
  id: string;
  document_id: string;
  author_id: string;
  author_name: string;
  author_email: string;
  parent_id: string | null;
  quote_text: string | null;
  body: string;
  status: CommentStatus;
  resolved_by: string | null;
  resolved_by_name?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentVersionSummary {
  id: string;
  document_id: string;
  revision: number;
  title: string;
  created_by: string;
  created_by_name: string;
  summary: string;
  created_at: string;
}

export interface DocumentVersionDetail extends DocumentVersionSummary {
  content_json: Record<string, unknown>;
}

export interface AuthenticatedRequest extends Request {
  user?: SafeUser;
  authMethod?: 'cookie' | 'bearer';
}
