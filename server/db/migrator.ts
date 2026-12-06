import type Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export function runMigrations(db: Database.Database, migrationsDir?: string): string[] {
  const dir = migrationsDir || path.resolve(process.cwd(), 'server', 'db', 'migrations');

  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);

  const files = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  const appliedStmt = db.prepare('SELECT id FROM _migrations WHERE id = ?');
  const recordStmt = db.prepare('INSERT INTO _migrations (id) VALUES (?)');
  const newlyApplied: string[] = [];

  for (const file of files) {
    const existing = appliedStmt.get(file);
    if (existing) continue;

    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    const applyMigration = db.transaction(() => {
      db.exec(sql);
      recordStmt.run(file);
    });
    applyMigration();
    newlyApplied.push(file);
  }

  return newlyApplied;
}
