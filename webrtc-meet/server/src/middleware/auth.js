import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { getDatabase } from '../db/database.js';
import { fetchDjangoUserPermissions } from '../utils/djangoClient.js';

/**
 * Create a signed JWT for a standalone local user.
 */
export function signAuthToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
    },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn }
  );
}

/**
 * Ensure a lightweight shadow row exists in local SQLite for Django-authenticated
 * users so room foreign keys remain satisfied without a second signup.
 */
function ensureDjangoShadowUser(djangoUser) {
  const db = getDatabase();
  const shadowId = `dj_${djangoUser.id}`;
  const shadowEmail = `dj_${djangoUser.id}@django.local`;
  const displayName = djangoUser.name || djangoUser.username || `User ${djangoUser.id}`;

  const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(shadowId);
  if (!existing) {
    db.prepare(
      `INSERT INTO users (id, name, email, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(shadowId, displayName, shadowEmail, '!django-simplejwt', new Date().toISOString());
  } else {
    db.prepare('UPDATE users SET name = ? WHERE id = ?').run(displayName, shadowId);
  }

  return shadowId;
}

/**
 * Verify a standalone webrtc-meet JWT and load the local SQLite user.
 */
function verifyStandaloneToken(token) {
  let decoded;
  try {
    decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }

  if (!decoded || typeof decoded.sub !== 'string') {
    return null;
  }

  const db = getDatabase();
  const user = db
    .prepare('SELECT id, name, email, created_at FROM users WHERE id = ?')
    .get(decoded.sub);

  if (!user) {
    return null;
  }

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    createdAt: user.created_at,
    authSource: 'standalone',
    callPermissions: null,
  };
}

/**
 * Verify a Django SimpleJWT access token using the shared DJANGO_JWT_SECRET,
 * then fetch live user status and calling permissions from Django REST API.
 */
async function verifyDjangoToken(token) {
  if (!env.djangoJwtSecret) {
    return null;
  }

  let decoded;
  try {
    decoded = jwt.verify(token, env.djangoJwtSecret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }

  if (!decoded || decoded.user_id === undefined || decoded.token_type !== 'access') {
    return null;
  }

  const { user, permissions } = await fetchDjangoUserPermissions(token);
  const shadowId = ensureDjangoShadowUser(user);

  return {
    id: shadowId,
    djangoUserId: user.id,
    username: user.username,
    name: user.name || user.username,
    email: user.email,
    isStaff: Boolean(user.is_staff),
    isSuperuser: Boolean(user.is_superuser),
    role: permissions.role,
    authSource: 'django',
    callPermissions: permissions,
  };
}

/**
 * Verify either a Django SimpleJWT access token (preferred) or a standalone JWT.
 */
export async function verifyTokenAndLoadUser(token) {
  if (!token || typeof token !== 'string') {
    return null;
  }

  const standaloneUser = verifyStandaloneToken(token);
  if (standaloneUser) {
    return standaloneUser;
  }

  try {
    return await verifyDjangoToken(token);
  } catch (err) {
    console.warn('[Auth] Django token check failed:', err.message);
    return null;
  }
}

/**
 * Express middleware enforcing a valid Bearer JWT (Django SimpleJWT or standalone).
 */
export async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const [scheme, token] = authHeader.split(' ');

  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'Authentication required.' });
  }

  const user = await verifyTokenAndLoadUser(token);
  if (!user) {
    return res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }

  req.user = user;
  req.rawToken = token;
  return next();
}

/**
 * Socket.IO middleware authenticating every connection via Django SimpleJWT or standalone JWT.
 */
export async function authenticateSocket(socket, next) {
  const authToken = socket.handshake.auth?.token;
  const headerAuth = socket.handshake.headers?.authorization || '';
  const bearerToken = headerAuth.startsWith('Bearer ') ? headerAuth.slice(7).trim() : '';
  const token = typeof authToken === 'string' && authToken ? authToken : bearerToken;

  const user = await verifyTokenAndLoadUser(token);
  if (!user) {
    return next(new Error('Unauthorized: valid JWT token is required.'));
  }

  socket.data.user = user;
  socket.data.rawToken = token;
  return next();
}
