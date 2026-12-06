import type Database from 'better-sqlite3';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Socket } from 'node:net';
import jwt from 'jsonwebtoken';
import { v4 as uuidv4 } from 'uuid';
import { WebSocket, WebSocketServer } from 'ws';
import { SESSION_COOKIE_NAME } from './middleware/auth.js';
import { resolveDocumentAccess } from './routes/documents.js';
import type { DocumentRole, SafeUser } from './types.js';

export type PresenceStatus = 'viewing' | 'editing' | 'commenting';

export interface ActiveCollaborator {
  userId: string;
  name: string;
  email: string;
  role: DocumentRole;
  status: PresenceStatus;
  lastActiveAt: string;
}

interface RoomConnection {
  connectionId: string;
  documentId: string;
  user: SafeUser;
  role: DocumentRole;
  status: PresenceStatus;
  lastActiveAt: string;
  ws: WebSocket;
}

function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    result[key] = val;
  }
  return result;
}

const STATUS_PRIORITY: Record<PresenceStatus, number> = {
  editing: 3,
  commenting: 2,
  viewing: 1,
};

export class RealtimeCollabHub {
  private wss: WebSocketServer;
  private rooms = new Map<string, Map<string, RoomConnection>>();
  private db: Database.Database;
  private jwtSecret: string;

  constructor(db: Database.Database, jwtSecret: string) {
    this.db = db;
    this.jwtSecret = jwtSecret;
    this.wss = new WebSocketServer({ noServer: true });
  }

  attachToHttpServer(server: HttpServer): void {
    server.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
      const urlStr = req.url || '';
      if (!urlStr.startsWith('/ws/collab')) {
        return; // Let other handlers (if any) handle non-collab paths
      }

      try {
        const parsedUrl = new URL(urlStr, 'http://localhost');
        const documentId = parsedUrl.searchParams.get('documentId')?.trim();
        if (!documentId) {
          socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
          socket.destroy();
          return;
        }

        const cookies = parseCookies(req.headers.cookie);
        const token =
          parsedUrl.searchParams.get('token') || cookies[SESSION_COOKIE_NAME];

        if (!token) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }

        const payload = jwt.verify(token, this.jwtSecret) as { sub?: string };
        if (!payload?.sub) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }

        const user = this.db
          .prepare('SELECT id, name, email, created_at FROM users WHERE id = ?')
          .get(payload.sub) as SafeUser | undefined;
        if (!user) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }

        const access = resolveDocumentAccess(this.db, documentId, user.id);
        if (access.status !== 'ok') {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }

        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.registerConnection(ws, documentId, user, access.data.role);
        });
      } catch {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
      }
    });
  }

  private registerConnection(
    ws: WebSocket,
    documentId: string,
    user: SafeUser,
    role: DocumentRole
  ): void {
    const connectionId = uuidv4();
    const conn: RoomConnection = {
      connectionId,
      documentId,
      user,
      role,
      status: 'viewing',
      lastActiveAt: new Date().toISOString(),
      ws,
    };

    let room = this.rooms.get(documentId);
    if (!room) {
      room = new Map();
      this.rooms.set(documentId, room);
    }
    room.set(connectionId, conn);

    this.broadcastPresence(documentId);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; status?: PresenceStatus };
        if (msg.type === 'activity' && msg.status) {
          let nextStatus: PresenceStatus = 'viewing';
          if (msg.status === 'editing' && (conn.role === 'owner' || conn.role === 'editor')) {
            nextStatus = 'editing';
          } else if (
            msg.status === 'commenting' &&
            (conn.role === 'owner' || conn.role === 'editor' || conn.role === 'commenter')
          ) {
            nextStatus = 'commenting';
          }
          conn.status = nextStatus;
          conn.lastActiveAt = new Date().toISOString();
          this.broadcastPresence(documentId);
        }
      } catch {
        // Ignore malformed client messages
      }
    });

    ws.on('close', () => {
      const currentRoom = this.rooms.get(documentId);
      if (!currentRoom) return;
      currentRoom.delete(connectionId);
      if (currentRoom.size === 0) {
        this.rooms.delete(documentId);
      } else {
        this.broadcastPresence(documentId);
      }
    });
  }

  getActiveUsers(documentId: string): ActiveCollaborator[] {
    const room = this.rooms.get(documentId);
    if (!room) return [];

    const byUser = new Map<string, ActiveCollaborator>();
    for (const conn of room.values()) {
      const existing = byUser.get(conn.user.id);
      if (
        !existing ||
        STATUS_PRIORITY[conn.status] > STATUS_PRIORITY[existing.status]
      ) {
        byUser.set(conn.user.id, {
          userId: conn.user.id,
          name: conn.user.name,
          email: conn.user.email,
          role: conn.role,
          status: conn.status,
          lastActiveAt: conn.lastActiveAt,
        });
      }
    }
    return Array.from(byUser.values());
  }

  private broadcastPresence(documentId: string): void {
    const users = this.getActiveUsers(documentId);
    this.broadcastToDocument(documentId, {
      type: 'presence:state',
      users,
    });
  }

  broadcastToDocument(
    documentId: string,
    payload: Record<string, unknown>,
    excludeUserId?: string
  ): void {
    const room = this.rooms.get(documentId);
    if (!room) return;
    const encoded = JSON.stringify(payload);
    for (const conn of room.values()) {
      if (excludeUserId && conn.user.id === excludeUserId) continue;
      if (conn.ws.readyState === WebSocket.OPEN) {
        conn.ws.send(encoded);
      }
    }
  }

  closeUserConnections(documentId: string, userId: string): void {
    const room = this.rooms.get(documentId);
    if (!room) return;
    for (const conn of room.values()) {
      if (conn.user.id === userId && conn.ws.readyState === WebSocket.OPEN) {
        conn.ws.send(JSON.stringify({ type: 'access:revoked' }));
        conn.ws.close(4003, 'Access revoked');
      }
    }
  }

  closeAll(): void {
    for (const room of this.rooms.values()) {
      for (const conn of room.values()) {
        conn.ws.terminate();
      }
    }
    this.rooms.clear();
    this.wss.close();
  }
}
