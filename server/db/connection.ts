import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export function createDatabaseConnection(dbPath?: string): Database.Database {
  const resolvedPath =
    dbPath || process.env.DATABASE_PATH || path.resolve(process.cwd(), 'data', 'ajaia_docs.db');

  if (resolvedPath === ':memory:') {
    throw new Error('In-memory SQLite databases are disabled; use a file path.');
  }

  const dir = path.dirname(resolvedPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(resolvedPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  return db;
}
