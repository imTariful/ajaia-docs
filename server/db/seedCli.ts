import 'dotenv/config';
import { createDatabaseConnection } from './connection.js';
import { runMigrations } from './migrator.js';
import { seedDatabase } from './seed.js';

const db = createDatabaseConnection();
try {
  runMigrations(db);
  const result = seedDatabase(db);
  if (result.seeded) {
    console.log(`Seeded ${result.users.length} demo users and sample documents.`);
  } else {
    console.log('Database already contains users; skipping seed.');
  }
} finally {
  db.close();
}
