import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiApp } from '../../server/app.js';
import { createDatabaseConnection } from '../../server/db/connection.js';
import { runMigrations } from '../../server/db/migrator.js';

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Build a minimal uncompressed valid ZIP/.docx archive for testing real mammoth parsing
function buildMinimalDocxBuffer(paragraphText: string): Buffer {
  const files: Array<{ name: string; content: Buffer }> = [
    {
      name: '[Content_Types].xml',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          '</Types>',
        'utf8'
      ),
    },
    {
      name: '_rels/.rels',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
          '</Relationships>',
        'utf8'
      ),
    },
    {
      name: 'word/document.xml',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
          '<w:body>' +
          `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${paragraphText}</w:t></w:r></w:p>` +
          '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold DOCX text</w:t></w:r></w:p>' +
          '</w:body></w:document>',
        'utf8'
      ),
    },
  ];

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const crc = crc32(file.content);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(file.content.length, 18);
    localHeader.writeUInt32LE(file.content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, file.content);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(file.content.length, 20);
    centralHeader.writeUInt32LE(file.content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + file.content.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

describe('Ajaia Docs Backend API (File-Backed SQLite)', () => {
  let tmpDir: string;
  let dbPath: string;
  let uploadDir: string;
  let db: ReturnType<typeof createDatabaseConnection>;
  let app: ReturnType<typeof createApiApp>;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ajaia-test-'));
    dbPath = path.join(tmpDir, 'test_ajaia_docs.db');
    uploadDir = path.join(tmpDir, 'uploads');
    db = createDatabaseConnection(dbPath);
    runMigrations(db);
    app = createApiApp({
      db,
      uploadDir,
      jwtSecret: 'test-jwt-secret-for-unit-tests-only',
      maxUploadBytes: 1024 * 1024,
    });
  });

  afterEach(() => {
    try {
      db.close();
    } catch {
      // Already closed in persistence restart test
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function registerUser(name: string, email: string, password = 'Password123!') {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name, email, password });
    expect(res.status).toBe(201);
    return { user: res.body.user, token: res.body.token as string };
  }

  it('serves /health and /api/health with SQLite connectivity', async () => {
    const h1 = await request(app).get('/health');
    expect(h1.status).toBe(200);
    expect(h1.body).toEqual({ status: 'ok', database: 'connected' });

    const h2 = await request(app).get('/api/health');
    expect(h2.status).toBe(200);
    expect(h2.body).toEqual({ status: 'ok', database: 'connected' });
  });

  it('registers, logs in, and rejects invalid credentials', async () => {
    const reg = await request(app).post('/api/auth/register').send({
      name: 'Alice',
      email: 'alice@test.dev',
      password: 'Password123!',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.user.email).toBe('alice@test.dev');
    expect(reg.body.user.password_hash).toBeUndefined();

    const dup = await request(app).post('/api/auth/register').send({
      name: 'Alice 2',
      email: 'alice@test.dev',
      password: 'Password123!',
    });
    expect(dup.status).toBe(409);

    const badLogin = await request(app).post('/api/auth/login').send({
      email: 'alice@test.dev',
      password: 'WrongPassword!',
    });
    expect(badLogin.status).toBe(401);

    const login = await request(app).post('/api/auth/login').send({
      email: 'alice@test.dev',
      password: 'Password123!',
    });
    expect(login.status).toBe(200);
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${login.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('alice@test.dev');
  });

  it('persists documents across SQLite reopen, preserves rich-text JSON, and detects revision conflicts', async () => {
    const alice = await registerUser('Alice', 'alice@test.dev');

    const created = await request(app)
      .post('/api/documents')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ title: 'Project Spec' });
    expect(created.status).toBe(201);
    const docId = created.body.document.id as string;

    const richContent = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Overview' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Formatted ', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'content', marks: [{ type: 'underline' }] },
          ],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item 1' }] }],
            },
          ],
        },
      ],
    };

    const updated = await request(app)
      .patch(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({
        title: 'Project Spec v2',
        content_json: richContent,
        base_revision: 1,
      });
    expect(updated.status).toBe(200);
    expect(updated.body.document.title).toBe('Project Spec v2');
    expect(updated.body.document.revision).toBe(2);

    // Stale base_revision is rejected with 409 Conflict
    const stale = await request(app)
      .patch(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({
        content_json: richContent,
        base_revision: 1,
      });
    expect(stale.status).toBe(409);
    expect(stale.body.latest_revision).toBe(2);

    // Close and reopen SQLite DB to verify disk persistence across restarts
    db.close();
    db = createDatabaseConnection(dbPath);
    app = createApiApp({
      db,
      uploadDir,
      jwtSecret: 'test-jwt-secret-for-unit-tests-only',
      maxUploadBytes: 1024 * 1024,
    });

    const reopened = await request(app)
      .get(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(reopened.status).toBe(200);
    expect(reopened.body.document.title).toBe('Project Spec v2');
    expect(reopened.body.document.revision).toBe(2);
    expect(reopened.body.document.content_json.content[0].type).toBe('heading');
    expect(reopened.body.document.content_json.content[1].content[1].marks[0].type).toBe('underline');
    expect(reopened.body.document.content_json.content[2].type).toBe('bulletList');

    // Delete document
    const del = await request(app)
      .delete(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(del.status).toBe(200);

    const afterDel = await request(app)
      .get(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(afterDel.status).toBe(404);
  });

  it('enforces owner, editor, viewer, revocation, and blocks permission escalation', async () => {
    const alice = await registerUser('Alice', 'alice@test.dev');
    const bob = await registerUser('Bob', 'bob@test.dev');
    const carol = await registerUser('Carol', 'carol@test.dev');

    const docRes = await request(app)
      .post('/api/documents')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ title: 'Confidential Strategy' });
    const docId = docRes.body.document.id as string;

    // Carol (unauthorized) cannot read, edit, share, or delete
    const carolRead = await request(app)
      .get(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${carol.token}`);
    expect(carolRead.status).toBe(403);

    const carolShare = await request(app)
      .post(`/api/documents/${docId}/shares`)
      .set('Authorization', `Bearer ${carol.token}`)
      .send({ email: 'carol@test.dev', permission: 'editor' });
    expect(carolShare.status).toBe(403);

    // Alice shares with Bob as Editor
    const shareRes = await request(app)
      .post(`/api/documents/${docId}/shares`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ email: 'bob@test.dev', permission: 'editor' });
    expect(shareRes.status).toBe(201);
    const shareId = shareRes.body.share.id as string;

    // Bob sees document in Shared with Me
    const bobList = await request(app)
      .get('/api/documents?scope=shared')
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobList.status).toBe(200);
    expect(bobList.body.documents).toHaveLength(1);
    expect(bobList.body.documents[0].owner_name).toBe('Alice');
    expect(bobList.body.documents[0].access_role).toBe('editor');

    // Bob (editor) can edit content
    const bobEdit = await request(app)
      .patch(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({
        content_json: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Edited by Bob' }] }],
        },
      });
    expect(bobEdit.status).toBe(200);

    // Bob (editor) cannot rename, delete, or escalate permissions/manage collaborators
    const bobRename = await request(app)
      .patch(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ title: 'Hijacked Title' });
    expect(bobRename.status).toBe(403);

    const bobDelete = await request(app)
      .delete(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobDelete.status).toBe(403);

    const bobManageShares = await request(app)
      .get(`/api/documents/${docId}/shares`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobManageShares.status).toBe(403);

    const bobInviteCarol = await request(app)
      .post(`/api/documents/${docId}/shares`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ email: 'carol@test.dev', permission: 'editor' });
    expect(bobInviteCarol.status).toBe(403);

    // Alice downgrades Bob to Viewer
    const downgrade = await request(app)
      .patch(`/api/documents/${docId}/shares/${shareId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ permission: 'viewer' });
    expect(downgrade.status).toBe(200);
    expect(downgrade.body.share.permission).toBe('viewer');

    // Bob (viewer) can read, but cannot modify content, upload attachments, or self-escalate
    const bobRead = await request(app)
      .get(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobRead.status).toBe(200);
    expect(bobRead.body.document.access_role).toBe('viewer');

    const bobViewerEdit = await request(app)
      .patch(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({
        content_json: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Should fail' }] }],
        },
      });
    expect(bobViewerEdit.status).toBe(403);

    const bobEscalate = await request(app)
      .patch(`/api/documents/${docId}/shares/${shareId}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ permission: 'editor' });
    expect(bobEscalate.status).toBe(403);

    const bobAttach = await request(app)
      .post(`/api/documents/${docId}/attachments`)
      .set('Authorization', `Bearer ${bob.token}`)
      .attach('file', Buffer.from('viewer upload', 'utf8'), {
        filename: 'note.txt',
        contentType: 'text/plain',
      });
    expect(bobAttach.status).toBe(403);

    // Alice revokes Bob's access
    const revoke = await request(app)
      .delete(`/api/documents/${docId}/shares/${shareId}`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(revoke.status).toBe(200);

    const bobAfterRevoke = await request(app)
      .get(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobAfterRevoke.status).toBe(403);
  });

  it('imports .txt, .md (sanitizing XSS), and .docx files into editable documents and stores attachments safely', async () => {
    const alice = await registerUser('Alice', 'alice@test.dev');

    const txtRes = await request(app)
      .post('/api/documents/import')
      .set('Authorization', `Bearer ${alice.token}`)
      .attach('file', Buffer.from('First paragraph\n\nSecond paragraph', 'utf8'), {
        filename: 'meeting_notes.txt',
        contentType: 'text/plain',
      });
    expect(txtRes.status).toBe(201);
    expect(txtRes.body.document.title).toBe('meeting notes');
    expect(txtRes.body.document.content_json.content).toHaveLength(2);

    const mdContent = '# Roadmap\n\n<script>alert("xss")</script>\n\n[Bad](javascript:alert(1)) and **Bold**';
    const mdRes = await request(app)
      .post('/api/documents/import')
      .set('Authorization', `Bearer ${alice.token}`)
      .attach('file', Buffer.from(mdContent, 'utf8'), {
        filename: 'roadmap.md',
        contentType: 'text/markdown',
      });
    expect(mdRes.status).toBe(201);
    const mdJsonString = JSON.stringify(mdRes.body.document.content_json);
    expect(mdJsonString).not.toContain('script');
    expect(mdJsonString).not.toContain('javascript:');
    expect(mdJsonString).toContain('Roadmap');
    expect(mdJsonString).toContain('Bold');

    const docxBuffer = buildMinimalDocxBuffer('Imported Word Heading');
    const docxRes = await request(app)
      .post('/api/documents/import')
      .set('Authorization', `Bearer ${alice.token}`)
      .attach('file', docxBuffer, {
        filename: 'Quarterly_Brief.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      });
    expect(docxRes.status).toBe(201);
    expect(docxRes.body.document.title).toBe('Quarterly Brief');
    const docxJsonString = JSON.stringify(docxRes.body.document.content_json);
    expect(docxJsonString).toContain('Imported Word Heading');
    expect(docxJsonString).toContain('Bold DOCX text');

    // Verify stored file exists safely in uploadDir and attachment metadata does not leak internal path
    const docId = docxRes.body.document.id as string;
    const attachmentsRes = await request(app)
      .get(`/api/documents/${docId}/attachments`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(attachmentsRes.status).toBe(200);
    expect(attachmentsRes.body.attachments).toHaveLength(1);
    expect(attachmentsRes.body.attachments[0].storage_key).toBeUndefined();
    expect(fs.readdirSync(uploadDir)).toHaveLength(3);
  });

  it('recreates tables and text/callout boxes from imported .docx and .md files', async () => {
    const alice = await registerUser('Alice', 'alice@test.dev');
    const JSZip = (await import('jszip')).default;

    const zip = new JSZip();
    zip.file(
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    );
    zip.file(
      '_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>'
    );
    zip.file(
      'word/document.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
        'xmlns:v="urn:schemas-microsoft-com:vml" ' +
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
        'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
        'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
        '<w:body>' +
        '<w:p><w:r><w:drawing><wp:anchor><wps:txbx><w:txbxContent><w:p><w:r><w:t>DrawingML Box Content</w:t></w:r></w:p></w:txbxContent></wps:txbx></wp:anchor></w:drawing></w:r></w:p>' +
        '<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wps:txbx><w:txbxContent><w:p><w:r><w:t>Alt Box Once</w:t></w:r></w:p></w:txbxContent></wps:txbx></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>Alt Box Once</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>' +
        '<w:p><w:pPr><w:pBdr><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/></w:pBdr></w:pPr><w:r><w:t>Bordered Box Paragraph</w:t></w:r></w:p>' +
        '<w:tbl>' +
        '<w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p><w:r><w:t>Feature</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Status</w:t></w:r></w:p></w:tc></w:tr>' +
        '<w:tr><w:tc><w:p><w:r><w:t>Tables</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Supported</w:t></w:r></w:p></w:tc></w:tr>' +
        '</w:tbl>' +
        '</w:body></w:document>'
    );

    const docxBuffer = await zip.generateAsync({ type: 'nodebuffer' });
    const docxRes = await request(app)
      .post('/api/documents/import')
      .set('Authorization', `Bearer ${alice.token}`)
      .attach('file', docxBuffer, {
        filename: 'boxes_and_tables.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      });

    expect(docxRes.status).toBe(201);
    const content = docxRes.body.document.content_json.content as Array<{ type: string }>;
    const boxes = content.filter((n) => n.type === 'calloutBox');
    const tables = content.filter((n) => n.type === 'table');

    expect(boxes.length).toBe(3);
    expect(tables.length).toBe(1);

    const serializedDocx = JSON.stringify(docxRes.body.document.content_json);
    expect(serializedDocx).toContain('DrawingML Box Content');
    expect(serializedDocx).toContain('Bordered Box Paragraph');
    expect(serializedDocx).toContain('Feature');
    expect(serializedDocx).toContain('Supported');
    // AlternateContent must not duplicate inner text
    expect(serializedDocx.match(/Alt Box Once/g)).toHaveLength(1);

    // Markdown table + :::box
    const mdText = [
      ':::box',
      'Important **notice** inside box',
      ':::',
      '',
      '| Name | Role |',
      '| --- | --- |',
      '| Alice | Owner |',
    ].join('\n');

    const mdRes = await request(app)
      .post('/api/documents/import')
      .set('Authorization', `Bearer ${alice.token}`)
      .attach('file', Buffer.from(mdText, 'utf8'), {
        filename: 'table_and_box.md',
        contentType: 'text/markdown',
      });
    expect(mdRes.status).toBe(201);
    const mdNodes = mdRes.body.document.content_json.content as Array<{ type: string }>;
    expect(mdNodes.some((n) => n.type === 'calloutBox')).toBe(true);
    expect(mdNodes.some((n) => n.type === 'table')).toBe(true);
  });

  it('rejects invalid extensions, spoofed magic bytes, and oversized files', async () => {
    const alice = await registerUser('Alice', 'alice@test.dev');

    const badExt = await request(app)
      .post('/api/documents/import')
      .set('Authorization', `Bearer ${alice.token}`)
      .attach('file', Buffer.from('<script>alert(1)</script>', 'utf8'), {
        filename: 'payload.html',
        contentType: 'text/html',
      });
    expect(badExt.status).toBe(400);

    const spoofedDocx = await request(app)
      .post('/api/documents/import')
      .set('Authorization', `Bearer ${alice.token}`)
      .attach('file', Buffer.from('not really a zip or docx file', 'utf8'), {
        filename: 'fake.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      });
    expect(spoofedDocx.status).toBe(400);

    const oversized = await request(app)
      .post('/api/documents/import')
      .set('Authorization', `Bearer ${alice.token}`)
      .attach('file', Buffer.alloc(1024 * 1024 + 100, 0x41), {
        filename: 'huge.txt',
        contentType: 'text/plain',
      });
    expect(oversized.status).toBe(413);
  });

  it('supports commenter role, threaded comments, version history restore, export, and granular sharing capabilities', async () => {
    const alice = await registerUser('Alice', 'alice@test.dev');
    const elena = await registerUser('Elena', 'elena@test.dev');
    const marcus = await registerUser('Marcus', 'marcus@test.dev');
    const dana = await registerUser('Dana', 'dana@test.dev');

    const initialContent = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Release Plan' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Target launch window is Q3.' }] },
        {
          type: 'calloutBox',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Box note here' }] }],
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Owner' }] }] },
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Area' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Alice' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Core' }] }] },
              ],
            },
          ],
        },
      ],
    };

    const createRes = await request(app)
      .post('/api/documents')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ title: 'Release Plan', content_json: initialContent });
    expect(createRes.status).toBe(201);
    const docId = createRes.body.document.id as string;

    // Share with Elena as Commenter (with export disabled)
    const elenaShare = await request(app)
      .post(`/api/documents/${docId}/shares`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ email: 'elena@test.dev', permission: 'commenter', can_export: false });
    expect(elenaShare.status).toBe(201);
    expect(elenaShare.body.share.permission).toBe('commenter');
    expect(elenaShare.body.share.can_export).toBe(false);

    // Elena can read and comment, but cannot edit, export, or restore
    const elenaEdit = await request(app)
      .patch(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${elena.token}`)
      .send({
        content_json: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hack' }] }] },
      });
    expect(elenaEdit.status).toBe(403);

    const elenaExport = await request(app)
      .get(`/api/documents/${docId}/export?format=md`)
      .set('Authorization', `Bearer ${elena.token}`);
    expect(elenaExport.status).toBe(403);

    const commentRes = await request(app)
      .post(`/api/documents/${docId}/comments`)
      .set('Authorization', `Bearer ${elena.token}`)
      .send({ quote_text: 'Q3', body: 'Please confirm Q3 vs Q4.' });
    expect(commentRes.status).toBe(201);
    const commentId = commentRes.body.comment.id as string;

    // Reply and resolve comment
    const replyRes = await request(app)
      .post(`/api/documents/${docId}/comments`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ parent_id: commentId, body: 'Confirmed, shifting to Q4.' });
    expect(replyRes.status).toBe(201);

    const resolveRes = await request(app)
      .patch(`/api/documents/${docId}/comments/${commentId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ status: 'resolved' });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.comment.status).toBe('resolved');

    // Owner updates document to revision 2
    const aliceEdit = await request(app)
      .patch(`/api/documents/${docId}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({
        content_json: {
          type: 'doc',
          content: [
            { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Release Plan' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'Target launch window is Q4.' }] },
          ],
        },
        base_revision: 1,
      });
    expect(aliceEdit.status).toBe(200);
    expect(aliceEdit.body.document.revision).toBe(2);

    // Version history contains rev 1 and rev 2; save checkpoint and restore rev 1 as rev 3
    const checkpointRes = await request(app)
      .post(`/api/documents/${docId}/versions`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ summary: 'Q4 updated baseline' });
    expect(checkpointRes.status).toBe(201);

    const versionsRes = await request(app)
      .get(`/api/documents/${docId}/versions`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(versionsRes.status).toBe(200);
    expect(versionsRes.body.versions).toHaveLength(2);
    const rev1 = versionsRes.body.versions.find((v: { revision: number }) => v.revision === 1);
    expect(rev1).toBeTruthy();

    // Elena (commenter) cannot restore
    const elenaRestore = await request(app)
      .post(`/api/documents/${docId}/versions/${rev1.id}/restore`)
      .set('Authorization', `Bearer ${elena.token}`);
    expect(elenaRestore.status).toBe(403);

    const restoreRes = await request(app)
      .post(`/api/documents/${docId}/versions/${rev1.id}/restore`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.revision).toBe(3);
    expect(JSON.stringify(restoreRes.body.content_json)).toContain('Target launch window is Q3.');

    // Delegated invite permission for Editor Marcus
    const marcusShare = await request(app)
      .post(`/api/documents/${docId}/shares`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ email: 'marcus@test.dev', permission: 'editor', can_export: true, can_invite: true });
    expect(marcusShare.status).toBe(201);

    // Marcus can invite Dana as viewer, cannot grant can_invite or revoke existing shares
    const marcusInviteDana = await request(app)
      .post(`/api/documents/${docId}/shares`)
      .set('Authorization', `Bearer ${marcus.token}`)
      .send({ email: 'dana@test.dev', permission: 'viewer' });
    expect(marcusInviteDana.status).toBe(201);

    const marcusEscalateInvite = await request(app)
      .post(`/api/documents/${docId}/shares`)
      .set('Authorization', `Bearer ${marcus.token}`)
      .send({ email: 'dana@test.dev', permission: 'editor', can_invite: true });
    expect(marcusEscalateInvite.status).toBe(403);

    const marcusRevoke = await request(app)
      .delete(`/api/documents/${docId}/shares/${elenaShare.body.share.id}`)
      .set('Authorization', `Bearer ${marcus.token}`);
    expect(marcusRevoke.status).toBe(403);

    // Export Markdown & PDF
    const mdExport = await request(app)
      .get(`/api/documents/${docId}/export?format=md`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(mdExport.status).toBe(200);
    expect(mdExport.headers['content-type']).toContain('text/markdown');
    expect(mdExport.text).toContain('# Release Plan');
    expect(mdExport.text).toContain(':::box');
    expect(mdExport.text).toContain('| Owner | Area |');

    const pdfExport = await request(app)
      .get(`/api/documents/${docId}/export?format=pdf`)
      .set('Authorization', `Bearer ${alice.token}`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    expect(pdfExport.status).toBe(200);
    expect(pdfExport.headers['content-type']).toContain('application/pdf');
    expect((pdfExport.body as Buffer).subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('broadcasts real-time presence, live document updates, and access revocation over WebSockets', async () => {
    const http = await import('node:http');
    const { WebSocket } = await import('ws');
    const { createServerBundle } = await import('../../server/app.js');

    const bundle = createServerBundle({
      db,
      uploadDir,
      jwtSecret: 'test-jwt-secret-for-unit-tests-only',
      maxUploadBytes: 1024 * 1024,
    });
    const server = http.createServer(bundle.app);
    bundle.realtime.attachToHttpServer(server);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const wsBase = `ws://127.0.0.1:${address.port}/ws/collab`;

    try {
      const regAlice = await request(baseUrl)
        .post('/api/auth/register')
        .send({ name: 'Alice', email: 'ws_alice@test.dev', password: 'Password123!' });
      const regBob = await request(baseUrl)
        .post('/api/auth/register')
        .send({ name: 'Bob', email: 'ws_bob@test.dev', password: 'Password123!' });
      const regCarol = await request(baseUrl)
        .post('/api/auth/register')
        .send({ name: 'Carol', email: 'ws_carol@test.dev', password: 'Password123!' });

      const aliceToken = regAlice.body.token as string;
      const bobToken = regBob.body.token as string;
      const carolToken = regCarol.body.token as string;

      const docRes = await request(baseUrl)
        .post('/api/documents')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ title: 'Realtime Doc' });
      const docId = docRes.body.document.id as string;

      const shareRes = await request(baseUrl)
        .post(`/api/documents/${docId}/shares`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({ email: 'ws_bob@test.dev', permission: 'editor' });
      const bobShareId = shareRes.body.share.id as string;

      // Unauthorized user Carol cannot open WebSocket
      await expect(
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`${wsBase}?documentId=${docId}&token=${carolToken}`);
          ws.on('open', () => reject(new Error('Should not open')));
          ws.on('unexpected-response', () => resolve());
          ws.on('error', () => resolve());
        })
      ).resolves.toBeUndefined();

      const aliceMsgs: Array<Record<string, unknown>> = [];
      const bobMsgs: Array<Record<string, unknown>> = [];

      const wsAlice = new WebSocket(`${wsBase}?documentId=${docId}&token=${aliceToken}`);
      wsAlice.on('message', (d) => aliceMsgs.push(JSON.parse(d.toString())));
      await new Promise<void>((resolve) => wsAlice.once('open', () => resolve()));

      const wsBob = new WebSocket(`${wsBase}?documentId=${docId}&token=${bobToken}`);
      wsBob.on('message', (d) => bobMsgs.push(JSON.parse(d.toString())));
      await new Promise<void>((resolve) => wsBob.once('open', () => resolve()));

      await new Promise((r) => setTimeout(r, 60));
      const latestPresence = aliceMsgs
        .filter((m) => m.type === 'presence:state')
        .at(-1) as { users?: Array<{ email: string }> } | undefined;
      expect(latestPresence?.users?.map((u) => u.email).sort()).toEqual([
        'ws_alice@test.dev',
        'ws_bob@test.dev',
      ]);

      // Bob sends editing activity -> Alice receives updated presence
      wsBob.send(JSON.stringify({ type: 'activity', status: 'editing' }));
      await new Promise((r) => setTimeout(r, 60));
      const editingPresence = aliceMsgs
        .filter((m) => m.type === 'presence:state')
        .at(-1) as { users?: Array<{ email: string; status: string }> } | undefined;
      expect(editingPresence?.users?.find((u) => u.email === 'ws_bob@test.dev')?.status).toBe('editing');

      // Alice updates document -> Bob receives document:updated
      await request(baseUrl)
        .patch(`/api/documents/${docId}`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          content_json: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Live sync!' }] }] },
          base_revision: 1,
        });
      await new Promise((r) => setTimeout(r, 60));
      expect(bobMsgs.some((m) => m.type === 'document:updated' && m.revision === 2)).toBe(true);

      // Revoking Bob's share sends access:revoked and closes his socket with 4003
      const closeCodePromise = new Promise<number>((resolve) => {
        wsBob.once('close', (code) => resolve(code));
      });
      await request(baseUrl)
        .delete(`/api/documents/${docId}/shares/${bobShareId}`)
        .set('Authorization', `Bearer ${aliceToken}`);
      const closedCode = await closeCodePromise;
      expect(closedCode).toBe(4003);
      expect(bobMsgs.some((m) => m.type === 'access:revoked')).toBe(true);

      wsAlice.close();
    } finally {
      bundle.realtime.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

