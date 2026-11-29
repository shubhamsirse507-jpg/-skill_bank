import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { getDatabase } from '../db/database.js';
import { requireAuth, signAuthToken } from '../middleware/auth.js';
import { validateLoginInput, validateSignupInput } from '../utils/validation.js';

const router = Router();

/**
 * POST /api/auth/signup
 * Create a new user account in SQLite and return a signed JWT.
 */
router.post('/signup', async (req, res, next) => {
  try {
    const validation = validateSignupInput(req.body);
    if (!validation.ok) {
      return res.status(400).json({ error: validation.error });
    }

    const { name, email, password } = validation.data;
    const db = getDatabase();

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = {
      id: crypto.randomUUID(),
      name,
      email,
      createdAt: new Date().toISOString(),
    };

    db.prepare(
      'INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(user.id, user.name, user.email, passwordHash, user.createdAt);

    const token = signAuthToken(user);
    return res.status(201).json({ token, user });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/auth/login
 * Verify user credentials against SQLite and return a signed JWT.
 */
router.post('/login', async (req, res, next) => {
  try {
    const validation = validateLoginInput(req.body);
    if (!validation.ok) {
      return res.status(400).json({ error: validation.error });
    }

    const { email, password } = validation.data;
    const db = getDatabase();

    const row = db
      .prepare('SELECT id, name, email, password_hash, created_at FROM users WHERE email = ?')
      .get(email);

    if (!row) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const passwordMatches = await bcrypt.compare(password, row.password_hash);
    if (!passwordMatches) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = {
      id: row.id,
      name: row.name,
      email: row.email,
      createdAt: row.created_at,
    };
    const token = signAuthToken(user);

    return res.status(200).json({ token, user });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/auth/me
 * Return the authenticated user's profile.
 */
router.get('/me', requireAuth, (req, res) => {
  return res.status(200).json({ user: req.user });
});

export default router;
