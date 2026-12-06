import 'dotenv/config';
import { createDatabaseConnection } from './connection.js';
import { runMigrations } from './migrator.js';

const db = createDatabaseConnection();
try {
  const applied = runMigrations(db);
  if (applied.length === 0) {
    console.log('SQLite schema is up to date (no pending migrations).');
  } else {
    console.log('Applied SQLite migrations:', applied.join(', '));
  }
} finally {
  db.close();
}
