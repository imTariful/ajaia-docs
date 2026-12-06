import bcrypt from 'bcryptjs';
import type Database from 'better-sqlite3';
import { Router, type RequestHandler } from 'express';
import { v4 as uuidv4 } from 'uuid';
import {
  clearSessionCookie,
  setSessionCookie,
  signSessionToken,
} from '../middleware/auth.js';
import type { AuthenticatedRequest, SafeUser, UserRow } from '../types.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function toSafeUser(row: UserRow): SafeUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    created_at: row.created_at,
  };
}

export function createAuthRouter(
  db: Database.Database,
  jwtSecret: string,
  requireAuth: RequestHandler
): Router {
  const router = Router();

  const findByEmailStmt = db.prepare(
    'SELECT id, name, email, password_hash, created_at FROM users WHERE email = ?'
  );
  const insertUserStmt = db.prepare(
    'INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)'
  );

  router.post('/register', (req, res) => {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';

    if (rawName.length < 2 || rawName.length > 80) {
      res.status(400).json({ error: 'Name must be between 2 and 80 characters' });
      return;
    }
    if (!EMAIL_REGEX.test(rawEmail) || rawEmail.length > 254) {
      res.status(400).json({ error: 'Please provide a valid email address' });
      return;
    }
    if (rawPassword.length < 8 || rawPassword.length > 128) {
      res.status(400).json({ error: 'Password must be at least 8 characters long' });
      return;
    }

    const existing = findByEmailStmt.get(rawEmail) as UserRow | undefined;
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }

    const id = uuidv4();
    const createdAt = new Date().toISOString();
    const passwordHash = bcrypt.hashSync(rawPassword, 10);

    insertUserStmt.run(id, rawName, rawEmail, passwordHash, createdAt);

    const user: SafeUser = {
      id,
      name: rawName,
      email: rawEmail,
      created_at: createdAt,
    };
    const token = signSessionToken(user, jwtSecret);
    setSessionCookie(res, token, req);

    res.status(201).json({ user, token });
  });

  router.post('/login', (req, res) => {
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!rawEmail || !rawPassword) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const userRow = findByEmailStmt.get(rawEmail) as UserRow | undefined;
    if (!userRow || !bcrypt.compareSync(rawPassword, userRow.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const user = toSafeUser(userRow);
    const token = signSessionToken(user, jwtSecret);
    setSessionCookie(res, token, req);

    res.json({ user, token });
  });

  router.post('/logout', (req, res) => {
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  router.get('/session', (req: AuthenticatedRequest, res) => {
    const authHeader = req.get('Authorization');
    const cookieToken =
      req.cookies && typeof req.cookies.ajaia_session === 'string'
        ? req.cookies.ajaia_session
        : undefined;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;

    if (!cookieToken && !bearerToken) {
      res.json({ user: null });
      return;
    }
    requireAuth(req, res, () => {
      res.json({ user: req.user || null });
    });
  });

  return router;
}
