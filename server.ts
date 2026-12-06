import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createServerBundle } from './server/app.js';
import { createDatabaseConnection } from './server/db/connection.js';
import { runMigrations } from './server/db/migrator.js';
import { seedDatabase } from './server/db/seed.js';

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const isProduction = process.env.NODE_ENV === 'production';

  const db = createDatabaseConnection();
  runMigrations(db);
  seedDatabase(db);

  const { app, realtime } = createServerBundle({ db });

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  realtime.attachToHttpServer(httpServer);

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Ajaia Docs server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Ajaia Docs server:', err);
  process.exit(1);
});
