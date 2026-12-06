import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { AuthenticatedRequest, SafeUser } from '../types.js';

export const SESSION_COOKIE_NAME = 'ajaia_session';

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

export function resolveJwtSecret(explicitSecret?: string): string {
  if (explicitSecret && explicitSecret.trim().length > 0) {
    return explicitSecret.trim();
  }
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length > 0) {
    return process.env.JWT_SECRET.trim();
  }
  return EPHEMERAL_FALLBACK_SECRET;
}

export function signSessionToken(user: SafeUser, jwtSecret: string): string {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
    },
    jwtSecret,
    { expiresIn: '7d' }
  );
}

function isHttpsRequest(req: Request): boolean {
  const forwardedProto = req.headers['x-forwarded-proto'];
  const protoStr = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  return req.secure || (typeof protoStr === 'string' && protoStr.split(',')[0].trim() === 'https');
}

export function setSessionCookie(res: Response, token: string, req: Request): void {
  const https = isHttpsRequest(req);
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    ...(https
      ? {
          secure: true,
          sameSite: 'none',
          partitioned: true,
        }
      : {
          secure: false,
          sameSite: 'lax',
        }),
  });
}

export function clearSessionCookie(res: Response, req: Request): void {
  const https = isHttpsRequest(req);
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    path: '/',
    ...(https
      ? {
          secure: true,
          sameSite: 'none',
          partitioned: true,
        }
      : {
          secure: false,
          sameSite: 'lax',
        }),
  });
}

function isSafeOriginOrHeader(req: Request): boolean {
  if (req.get('X-Requested-With') === 'XMLHttpRequest') {
    return true;
  }
  const origin = req.get('Origin');
  const host = req.get('X-Forwarded-Host') || req.get('Host');
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function createAuthMiddleware(db: Database.Database, jwtSecret: string) {
  const findUserStmt = db.prepare(
    'SELECT id, name, email, created_at FROM users WHERE id = ?'
  );

  return function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
    const authHeader = req.get('Authorization');
    let token: string | undefined;
    let authMethod: 'cookie' | 'bearer' | undefined;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
      authMethod = 'bearer';
    } else if (req.cookies && typeof req.cookies[SESSION_COOKIE_NAME] === 'string') {
      token = req.cookies[SESSION_COOKIE_NAME];
      authMethod = 'cookie';
    }

    if (!token || !authMethod) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    // CSRF protection for cookie-authenticated state-changing requests
    if (authMethod === 'cookie' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase())) {
      if (!isSafeOriginOrHeader(req)) {
        res.status(403).json({ error: 'CSRF validation failed' });
        return;
      }
    }

    try {
      const payload = jwt.verify(token, jwtSecret) as { sub?: string };
      if (!payload?.sub) {
        res.status(401).json({ error: 'Invalid or expired session' });
        return;
      }
      const user = findUserStmt.get(payload.sub) as SafeUser | undefined;
      if (!user) {
        res.status(401).json({ error: 'Session user no longer exists' });
        return;
      }
      req.user = user;
      req.authMethod = authMethod;
      next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired session' });
    }
  };
}
