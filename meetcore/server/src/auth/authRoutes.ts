import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { NextFunction, Request, Response, Router } from 'express';
import { getDatabase } from '../db/database.js';
import { rateLimiter } from '../utils/rateLimiter.js';
import { loginSchema, signupSchema } from '../utils/schemas.js';
import {
  AuthenticatedUser,
  signMeetcoreToken,
  verifyAnyAuthToken,
} from './jwtService.js';

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

/**
 * Express middleware requiring a valid Bearer JWT (MeetCore or Django SimpleJWT).
 */
export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const user = await verifyAnyAuthToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
    return;
  }

  req.user = user;
  next();
}

/**
 * Express middleware restricting access to platform admins.
 */
export function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ error: 'Admin permission required.' });
    return;
  }
  next();
}

export function createAuthRouter(): Router {
  const router = Router();

  router.post('/signup', async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Allow up to 30 signups per minute per IP (test suite creates 22 users in one run).
      const rate = rateLimiter.consume(`signup:${req.ip}`, 30, 60_000);
      if (!rate.allowed) {
        res.status(429).json({ error: 'Too many signup requests. Please wait.' });
        return;
      }

      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid signup input.' });
        return;
      }

      const { name, email, password } = parsed.data;
      const db = getDatabase();

      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      // First standalone user becomes admin automatically so local admin setup works out of the box.
      const userCountRow = db.prepare('SELECT COUNT(*) as total FROM users').get();
      const isFirstUser = Number(userCountRow?.total || 0) === 0;
      const role: 'user' | 'admin' = isFirstUser ? 'admin' : 'user';

      const passwordHash = await bcrypt.hash(password, 10);
      const user: AuthenticatedUser = {
        id: crypto.randomUUID(),
        name,
        email,
        role,
        authSource: 'meetcore',
      };

      db.prepare(
        `INSERT INTO users (id, name, email, password_hash, role, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(user.id, user.name, user.email, passwordHash, user.role, new Date().toISOString());

      const token = signMeetcoreToken(user);
      res.status(201).json({ token, user });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rate = rateLimiter.consume(`login:${req.ip}`, 30, 60_000);
      if (!rate.allowed) {
        res.status(429).json({ error: 'Too many login attempts. Please wait.' });
        return;
      }

      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid login input.' });
        return;
      }

      const { email, password } = parsed.data;
      const db = getDatabase();
      const row = db
        .prepare('SELECT id, name, email, password_hash, role FROM users WHERE email = ?')
        .get(email);

      if (!row || String(row.password_hash).startsWith('!')) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const matches = await bcrypt.compare(password, String(row.password_hash));
      if (!matches) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const user: AuthenticatedUser = {
        id: String(row.id),
        name: String(row.name),
        email: String(row.email),
        role: row.role === 'admin' || row.role === 'teacher' ? row.role : 'user',
        authSource: 'meetcore',
      };
      const token = signMeetcoreToken(user);
      res.status(200).json({ token, user });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.status(200).json({ user: req.user });
  });

  return router;
}
