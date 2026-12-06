import type Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';

export interface SeedResult {
  seeded: boolean;
  users: Array<{ id: string; name: string; email: string }>;
}

export function seedDatabase(db: Database.Database): SeedResult {
  const countRow = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
  if (countRow.count > 0) {
    return { seeded: false, users: [] };
  }

  const passwordHash = bcrypt.hashSync('Password123!', 10);
  const now = Date.now();
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();

  const alice = { id: uuidv4(), name: 'Alice Chen', email: 'alice@ajaia.dev' };
  const marcus = { id: uuidv4(), name: 'Marcus Vance', email: 'marcus@ajaia.dev' };
  const elena = { id: uuidv4(), name: 'Elena Rostova', email: 'elena@ajaia.dev' };

  const insertUser = db.prepare(
    'INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)'
  );
  const insertDoc = db.prepare(
    'INSERT INTO documents (id, title, content_json, owner_id, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insertShare = db.prepare(
    'INSERT INTO document_shares (id, document_id, user_id, permission, can_export, can_invite, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insertVersion = db.prepare(
    'INSERT INTO document_versions (id, document_id, revision, title, content_json, created_by, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insertComment = db.prepare(
    'INSERT INTO document_comments (id, document_id, author_id, parent_id, kind, quote_text, suggested_text, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );

  const roadmapContent = {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1 },
        content: [{ type: 'text', text: 'Q4 Product Roadmap — Ajaia Workspace' }],
      },
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'This document outlines our priorities for the collaborative editor release, focusing on ',
          },
          { type: 'text', marks: [{ type: 'bold' }], text: 'document reliability' },
          { type: 'text', text: ', ' },
          { type: 'text', marks: [{ type: 'italic' }], text: 'permission clarity' },
          { type: 'text', text: ', and fast file imports.' },
        ],
      },
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: 'Core Milestones' }],
      },
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: 'Rich-text persistence via structured ProseMirror JSON',
                  },
                ],
              },
            ],
          },
          {
            type: 'listItem',
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: 'Role-based document sharing (Owner, Editor, Viewer)',
                  },
                ],
              },
            ],
          },
          {
            type: 'listItem',
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: 'Validated .txt, .md, and .docx document import pipeline',
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  const architectureContent = {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1 },
        content: [{ type: 'text', text: 'Engineering Architecture Notes' }],
      },
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'Our persistence layer stores Tiptap JSON directly in SQLite so formatting fidelity survives every refresh without lossy HTML round-trips.',
          },
        ],
      },
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: 'Authorization Rules' }],
      },
      {
        type: 'orderedList',
        content: [
          {
            type: 'listItem',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Owners control renaming, deletion, and collaborator access.' }],
              },
            ],
          },
          {
            type: 'listItem',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Editors can update document content but cannot rename or delete.' }],
              },
            ],
          },
          {
            type: 'listItem',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Viewers have strictly read-only access enforced by the API.' }],
              },
            ],
          },
        ],
      },
    ],
  };

  const onboardingContent = {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1 },
        content: [{ type: 'text', text: 'Reviewer & Collaborator Quickstart' }],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Welcome to Ajaia Docs. You can test ' },
          { type: 'text', marks: [{ type: 'underline' }], text: 'autosave persistence' },
          {
            type: 'text',
            text: ' by editing this document, waiting for the Saved indicator, and refreshing the page.',
          },
        ],
      },
    ],
  };

  const runSeed = db.transaction(() => {
    insertUser.run(alice.id, alice.name, alice.email, passwordHash, iso(-3600_000));
    insertUser.run(marcus.id, marcus.name, marcus.email, passwordHash, iso(-3500_000));
    insertUser.run(elena.id, elena.name, elena.email, passwordHash, iso(-3400_000));

    const doc1Id = uuidv4();
    const doc2Id = uuidv4();
    const doc3Id = uuidv4();

    insertDoc.run(
      doc1Id,
      'Q4 Product Roadmap — Ajaia Workspace',
      JSON.stringify(roadmapContent),
      alice.id,
      1,
      iso(-1800_000),
      iso(-300_000)
    );
    insertDoc.run(
      doc2Id,
      'Engineering Architecture Notes',
      JSON.stringify(architectureContent),
      alice.id,
      1,
      iso(-1200_000),
      iso(-600_000)
    );
    insertDoc.run(
      doc3Id,
      'Reviewer & Collaborator Quickstart',
      JSON.stringify(onboardingContent),
      marcus.id,
      1,
      iso(-900_000),
      iso(-120_000)
    );

    insertVersion.run(
      uuidv4(),
      doc1Id,
      1,
      'Q4 Product Roadmap — Ajaia Workspace',
      JSON.stringify(roadmapContent),
      alice.id,
      'Initial revision',
      iso(-1800_000)
    );
    insertVersion.run(
      uuidv4(),
      doc2Id,
      1,
      'Engineering Architecture Notes',
      JSON.stringify(architectureContent),
      alice.id,
      'Initial revision',
      iso(-1200_000)
    );
    insertVersion.run(
      uuidv4(),
      doc3Id,
      1,
      'Reviewer & Collaborator Quickstart',
      JSON.stringify(onboardingContent),
      marcus.id,
      'Initial revision',
      iso(-900_000)
    );

    insertShare.run(uuidv4(), doc1Id, marcus.id, 'editor', 1, 0, iso(-250_000));
    insertShare.run(uuidv4(), doc1Id, elena.id, 'commenter', 1, 0, iso(-220_000));
    insertShare.run(uuidv4(), doc2Id, elena.id, 'viewer', 1, 0, iso(-200_000));
    insertShare.run(uuidv4(), doc3Id, alice.id, 'viewer', 1, 0, iso(-100_000));

    insertComment.run(
      uuidv4(),
      doc1Id,
      marcus.id,
      null,
      'comment',
      'document reliability',
      null,
      'Let us confirm autosave conflict banners are covered in the release checklist.',
      'open',
      iso(-180_000),
      iso(-180_000)
    );
  });

  runSeed();
  return { seeded: true, users: [alice, marcus, elena] };
}
