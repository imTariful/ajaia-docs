import type Database from 'better-sqlite3';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import path from 'node:path';
import { DEFAULT_MAX_UPLOAD_BYTES } from './lib/fileImport.js';
import { createAuthMiddleware, resolveJwtSecret } from './middleware/auth.js';
import { RealtimeCollabHub } from './realtime.js';
import { createAuthRouter } from './routes/auth.js';
import { createCommentsRouter } from './routes/comments.js';
import { createDocumentsRouter } from './routes/documents.js';
import { createSharesRouter } from './routes/shares.js';
import { createVersionsRouter } from './routes/versions.js';

export interface AppConfig {
  db: Database.Database;
  uploadDir?: string;
  jwtSecret?: string;
  corsOrigins?: string[];
  maxUploadBytes?: number;
}

export interface ServerBundle {
  app: Express;
  realtime: RealtimeCollabHub;
}

function getAllowedOrigins(explicitOrigins?: string[]): Set<string> {
  const origins = new Set<string>(['http://localhost:3000', 'http://127.0.0.1:3000']);

  if (process.env.APP_URL) {
    try {
      origins.add(new URL(process.env.APP_URL).origin);
    } catch {
      // Ignore malformed APP_URL
    }
  }

  const envOrigins = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const origin of envOrigins) {
    origins.add(origin);
  }

  if (explicitOrigins) {
    for (const origin of explicitOrigins) {
      origins.add(origin);
    }
  }

  return origins;
}

export function createServerBundle(config: AppConfig): ServerBundle {
  const app = express();
  const jwtSecret = resolveJwtSecret(config.jwtSecret);
  const uploadDir =
    config.uploadDir || process.env.UPLOAD_DIR || path.resolve(process.cwd(), 'data', 'uploads');
  const maxUploadBytes =
    config.maxUploadBytes ||
    (process.env.MAX_UPLOAD_BYTES ? Number(process.env.MAX_UPLOAD_BYTES) : DEFAULT_MAX_UPLOAD_BYTES);

  const allowedOrigins = getAllowedOrigins(config.corsOrigins);
  const realtime = new RealtimeCollabHub(config.db, jwtSecret);

  app.set('trust proxy', 1);

  app.use(
    cors((req, callback) => {
      const origin = req.header('Origin');
      const requestHost = req.header('X-Forwarded-Host') || req.header('Host');
      let isSameOrigin = false;
      if (origin && requestHost) {
        try {
          isSameOrigin = new URL(origin).host === requestHost;
        } catch {
          isSameOrigin = false;
        }
      }

      if (!origin || isSameOrigin || allowedOrigins.has(origin)) {
        callback(null, {
          origin: true,
          credentials: true,
          methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
          allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
        });
        return;
      }

      callback(new Error('CORS origin not allowed'));
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '3mb' }));

  const healthHandler = (_req: Request, res: Response) => {
    try {
      config.db.prepare('SELECT 1 AS ok').get();
      res.json({ status: 'ok', database: 'connected' });
    } catch {
      res.status(503).json({ status: 'error', database: 'disconnected' });
    }
  };

  app.get('/health', healthHandler);
  app.get('/api/health', healthHandler);

  const requireAuth = createAuthMiddleware(config.db, jwtSecret);

  app.use('/api/auth', createAuthRouter(config.db, jwtSecret, requireAuth));
  app.use(
    '/api/documents',
    requireAuth,
    createDocumentsRouter(config.db, uploadDir, maxUploadBytes, realtime)
  );
  app.use('/api/documents/:id/shares', requireAuth, createSharesRouter(config.db, realtime));
  app.use('/api/documents/:id/comments', requireAuth, createCommentsRouter(config.db, realtime));
  app.use('/api/documents/:id/versions', requireAuth, createVersionsRouter(config.db, realtime));

  // API 404 fallback
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Centralized error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: `File exceeds maximum allowed size of ${Math.round(maxUploadBytes / (1024 * 1024))} MB`,
        });
        return;
      }
      res.status(400).json({ error: err.message });
      return;
    }

    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON request body' });
      return;
    }

    if (err instanceof Error && err.message === 'CORS origin not allowed') {
      res.status(403).json({ error: 'Origin not allowed by CORS policy' });
      return;
    }

    if (
      err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: string }).code === 'SQLITE_BUSY'
    ) {
      res.status(503).json({ error: 'Database is busy processing another write. Please retry.' });
      return;
    }

    console.error('Unhandled API error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return { app, realtime };
}

export function createApiApp(config: AppConfig): Express {
  return createServerBundle(config).app;
}
