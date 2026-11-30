import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, '../..');

dotenv.config({ path: path.join(SERVER_ROOT, '.env') });

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function buildIceServers(): Array<{ urls: string[]; username?: string; credential?: string }> {
  const stunUrls = (process.env.STUN_URLS || 'stun:stun.l.google.com:19302')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);

  const iceServers: Array<{ urls: string[]; username?: string; credential?: string }> = [];
  if (stunUrls.length > 0) {
    iceServers.push({ urls: stunUrls });
  }

  const turnRaw = (process.env.TURN_URL || process.env.TURN_URLS || '');
  const turnUrls = turnRaw.split(',').map((u) => u.trim()).filter(Boolean);
  const turnUsername = (process.env.TURN_USERNAME || '').trim();
  const turnPassword = (process.env.TURN_PASSWORD || process.env.TURN_CREDENTIAL || '').trim();

  if (turnUrls.length > 0 && turnUsername && turnPassword) {
    iceServers.push({
      urls: turnUrls,
      username: turnUsername,
      credential: turnPassword,
    });
  }

  return iceServers;
}

const nodeEnv = process.env.NODE_ENV || 'development';
const isProduction = nodeEnv === 'production';
const jwtSecret = process.env.JWT_SECRET || 'meetcore-dev-insecure-fallback-secret';
const announcedIp = (process.env.ANNOUNCED_IP || process.env.MEDIASOUP_ANNOUNCED_IP || '127.0.0.1').trim();

// Fail fast in production with a weak secret
const INSECURE_PATTERNS = ['dev-', 'insecure', 'fallback', 'secret', 'change'];
if (isProduction) {
  const isWeak = jwtSecret.length < 32 || INSECURE_PATTERNS.some((p) => jwtSecret.includes(p));
  if (isWeak) {
    throw new Error('FATAL: JWT_SECRET must be a strong random secret (>=32 chars) in production.');
  }
  if (announcedIp === '127.0.0.1' || announcedIp === 'localhost') {
    // Not fatal — mediasoup is optional in Phase 1 — but warn loudly.
    process.stderr.write(
      '[WARN] ANNOUNCED_IP is 127.0.0.1. Remote browsers will get black video in a mediasoup call. Set ANNOUNCED_IP to your VPS public IP.\n'
    );
  }
}

const defaultDevOrigins = isProduction ? '' : 'http://localhost:5173,http://127.0.0.1:5173';

export const env = {
  port: parsePositiveInt(process.env.PORT, 4000),
  nodeEnv,
  isProduction,
  domain: (process.env.DOMAIN || '').trim(),
  clientOrigins: (process.env.CLIENT_ORIGIN || defaultDevOrigins)
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  dbClient: (process.env.DB_CLIENT || 'sqlite').toLowerCase(),
  dbPath: path.resolve(SERVER_ROOT, process.env.DB_PATH || './data/meetcore.sqlite'),
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  djangoJwtSecret: process.env.DJANGO_JWT_SECRET || '',
  djangoApiUrl: (process.env.DJANGO_API_URL || (isProduction ? '' : 'http://127.0.0.1:8000')).replace(/\/$/, ''),
  djangoVerifyOnline: (process.env.DJANGO_VERIFY_ONLINE || 'false').toLowerCase() === 'true',
  internalCallingSecret: process.env.INTERNAL_CALLING_SECRET || '',
  defaultMaxParticipants: parseNonNegativeInt(process.env.DEFAULT_MAX_PARTICIPANTS, 20),
  defaultMaxDurationMinutes: parseNonNegativeInt(process.env.DEFAULT_MAX_DURATION_MINUTES, 0),
  logFile: process.env.LOG_FILE ? path.resolve(SERVER_ROOT, process.env.LOG_FILE) : '',
  mediasoup: {
    numWorkers: Math.max(1, os.cpus().length),
    listenIp: process.env.MEDIASOUP_LISTEN_IP || '0.0.0.0',
    announcedIp,
    rtcMinPort: parsePositiveInt(process.env.MEDIASOUP_MIN_PORT, 40000),
    rtcMaxPort: parsePositiveInt(process.env.MEDIASOUP_MAX_PORT, 40100),
  },
  iceServers: buildIceServers(),
};
