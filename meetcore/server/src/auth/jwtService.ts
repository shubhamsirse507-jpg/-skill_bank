import jwt, { type SignOptions } from 'jsonwebtoken';
import { env } from '../config/env.js';
import { getDatabase } from '../db/database.js';

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'teacher' | 'admin';
  authSource: 'meetcore' | 'django';
  djangoUserId?: number;
}

interface DjangoJwtPayload {
  user_id?: number | string;
  token_type?: string;
  username?: string;
  name?: string;
  email?: string;
  role?: string;
  is_staff?: boolean;
  is_superuser?: boolean;
}

interface StandaloneJwtPayload {
  sub?: string;
  email?: string;
  name?: string;
  role?: string;
}

/**
 * Sign a MeetCore JWT for standalone signup/login users.
 */
export function signMeetcoreToken(user: AuthenticatedUser): string {
  const options: SignOptions = {
    expiresIn: env.jwtExpiresIn as SignOptions['expiresIn'],
    algorithm: 'HS256',
  };

  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
    env.jwtSecret,
    options
  );
}

/**
 * Upsert a lightweight shadow user row in SQLite for Django-authenticated users
 * so room ownership foreign keys work seamlessly with zero second signup.
 */
function ensureDjangoShadowUser(payload: {
  djangoUserId: number;
  name: string;
  email: string;
  role: 'user' | 'teacher' | 'admin';
}): string {
  const db = getDatabase();
  const shadowId = `dj_${payload.djangoUserId}`;
  const wantedEmail = payload.email || `dj_${payload.djangoUserId}@django.local`;
  const emailTaken = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(wantedEmail, shadowId);
  const fallbackEmail = emailTaken ? `dj_${payload.djangoUserId}@django.local` : wantedEmail;

  const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(shadowId);
  if (!existing) {
    db.prepare(
      `INSERT INTO users (id, name, email, password_hash, role, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(shadowId, payload.name, fallbackEmail, '!django-simplejwt', payload.role, new Date().toISOString());
  } else {
    db.prepare('UPDATE users SET name = ?, role = ? WHERE id = ?').run(
      payload.name,
      payload.role,
      shadowId
    );
  }

  return shadowId;
}

function verifyStandaloneToken(token: string): AuthenticatedUser | null {
  let decoded: StandaloneJwtPayload;
  try {
    decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] }) as StandaloneJwtPayload;
  } catch {
    return null;
  }

  if (!decoded || typeof decoded.sub !== 'string') {
    return null;
  }

  const db = getDatabase();
  const row = db
    .prepare('SELECT id, name, email, role FROM users WHERE id = ?')
    .get(decoded.sub);

  if (!row) {
    return null;
  }

  const role = row.role === 'admin' || row.role === 'teacher' ? row.role : 'user';
  return {
    id: String(row.id),
    name: String(row.name),
    email: String(row.email),
    role,
    authSource: 'meetcore',
  };
}

async function verifyDjangoToken(token: string): Promise<AuthenticatedUser | null> {
  if (!env.djangoJwtSecret) {
    return null;
  }

  let decoded: DjangoJwtPayload;
  try {
    decoded = jwt.verify(token, env.djangoJwtSecret, { algorithms: ['HS256'] }) as DjangoJwtPayload;
  } catch {
    return null;
  }

  if (!decoded || decoded.user_id === undefined || decoded.token_type !== 'access') {
    return null;
  }

  const djangoUserId = Number(decoded.user_id);
  if (!Number.isFinite(djangoUserId)) {
    return null;
  }

  let resolvedName =
    (typeof decoded.name === 'string' && decoded.name.trim()) ||
    (typeof decoded.username === 'string' && decoded.username.trim()) ||
    `User ${djangoUserId}`;
  let resolvedEmail = typeof decoded.email === 'string' ? decoded.email : '';
  let resolvedRole: 'user' | 'teacher' | 'admin' =
    decoded.is_superuser || decoded.is_staff || decoded.role === 'admin'
      ? 'admin'
      : decoded.role === 'teacher'
        ? 'teacher'
        : 'user';

  if (env.djangoVerifyOnline) {
    const res = await fetch(`${env.djangoApiUrl}/api/v1/calling/permissions/`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      return null;
    }
    const body = (await res.json()) as {
      user?: { name?: string; username?: string; email?: string; is_staff?: boolean };
      permissions?: { role?: string };
    };
    if (body.user?.name || body.user?.username) {
      resolvedName = body.user.name || body.user.username || resolvedName;
    }
    if (body.user?.email) {
      resolvedEmail = body.user.email;
    }
    if (body.permissions?.role === 'admin' || body.user?.is_staff) {
      resolvedRole = 'admin';
    } else if (body.permissions?.role === 'teacher') {
      resolvedRole = 'teacher';
    }
  }

  const shadowId = ensureDjangoShadowUser({
    djangoUserId,
    name: resolvedName,
    email: resolvedEmail,
    role: resolvedRole,
  });

  return {
    id: shadowId,
    name: resolvedName,
    email: resolvedEmail || `dj_${djangoUserId}@django.local`,
    role: resolvedRole,
    authSource: 'django',
    djangoUserId,
  };
}

/**
 * Verify either a MeetCore JWT or a Django SimpleJWT access token using shared .env secrets.
 */
export async function verifyAnyAuthToken(token: string): Promise<AuthenticatedUser | null> {
  if (!token || typeof token !== 'string') {
    return null;
  }

  const standalone = verifyStandaloneToken(token);
  if (standalone) {
    return standalone;
  }

  try {
    return await verifyDjangoToken(token);
  } catch {
    return null;
  }
}
