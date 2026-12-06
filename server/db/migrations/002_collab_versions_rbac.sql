-- 002_collab_versions_rbac.sql: Granular roles (commenter, can_export, can_invite), comments/suggestions, and version history

CREATE TABLE document_shares_new (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('viewer', 'commenter', 'editor')),
  can_export INTEGER NOT NULL DEFAULT 1 CHECK (can_export IN (0, 1)),
  can_invite INTEGER NOT NULL DEFAULT 0 CHECK (can_invite IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE (document_id, user_id)
);

INSERT INTO document_shares_new (id, document_id, user_id, permission, can_export, can_invite, created_at)
SELECT id, document_id, user_id, permission, 1, 0, created_at FROM document_shares;

DROP TABLE document_shares;
ALTER TABLE document_shares_new RENAME TO document_shares;

CREATE INDEX IF NOT EXISTS idx_document_shares_document_id ON document_shares(document_id);
CREATE INDEX IF NOT EXISTS idx_document_shares_user_id ON document_shares(user_id);

CREATE TABLE IF NOT EXISTS document_comments (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  parent_id TEXT,
  kind TEXT NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment', 'suggestion')),
  quote_text TEXT,
  suggested_text TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'accepted', 'rejected')),
  resolved_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
  FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY (parent_id) REFERENCES document_comments(id) ON DELETE CASCADE,
  FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_document_comments_document_id ON document_comments(document_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_document_comments_parent_id ON document_comments(parent_id);

CREATE TABLE IF NOT EXISTS document_versions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  title TEXT NOT NULL,
  content_json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT 'Saved revision',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
  UNIQUE (document_id, revision)
);

CREATE INDEX IF NOT EXISTS idx_document_versions_document_id ON document_versions(document_id, revision DESC);

-- Backfill initial version snapshots for existing documents
INSERT OR IGNORE INTO document_versions (id, document_id, revision, title, content_json, created_by, summary, created_at)
SELECT lower(hex(randomblob(16))), id, revision, title, content_json, owner_id, 'Initial revision', updated_at
FROM documents;
