import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, '../..');

dotenv.config({ path: path.join(SERVER_ROOT, '.env') });

const rawMaxParticipants = Number.parseInt(process.env.MAX_PARTICIPANTS || '10', 10);
const rawWorkers = Number.parseInt(process.env.MEDIASOUP_NUM_WORKERS || '1', 10);
const rawMinPort = Number.parseInt(process.env.MEDIASOUP_MIN_PORT || '40000', 10);
const rawMaxPort = Number.parseInt(process.env.MEDIASOUP_MAX_PORT || '40100', 10);

function buildIceServers() {
  const stunUrls = (process.env.STUN_URLS || 'stun:stun.l.google.com:19302')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);

  const iceServers = [];
  if (stunUrls.length > 0) {
    iceServers.push({ urls: stunUrls });
  }

  const turnRaw = process.env.TURN_URL || process.env.TURN_URLS || '';
  const turnUrls = turnRaw
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);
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
const jwtSecret = process.env.JWT_SECRET || '';
const announcedIp = (process.env.ANNOUNCED_IP || process.env.MEDIASOUP_ANNOUNCED_IP || '127.0.0.1').trim();
const defaultDevOrigins = isProduction ? '' : 'http://localhost:5173,http://127.0.0.1:5173';
const clientOrigins = (process.env.CLIENT_ORIGIN || defaultDevOrigins)
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const INSECURE_SECRETS = new Set([
  '',
  'dev-insecure-fallback-secret',
  'dev-local-jwt-secret-change-before-production-deploy',
  'replace-with-a-long-random-secret-in-production',
]);

if (isProduction) {
  if (INSECURE_SECRETS.has(jwtSecret) || jwtSecret.length < 16 || jwtSecret.includes('dev-')) {
    throw new Error('FATAL: JWT_SECRET must be set to a strong (>=16 chars) random secret in production.');
  }
  if (clientOrigins.length === 0) {
    throw new Error('FATAL: CLIENT_ORIGIN must be configured in production.');
  }
  if (announcedIp === '127.0.0.1' || announcedIp === 'localhost') {
    console.warn(
      '[WARN] ANNOUNCED_IP is set to 127.0.0.1 in production. Remote browsers will get black video! Set ANNOUNCED_IP to your VPS public IP.'
    );
  }
}

export const env = {
  port: Number.parseInt(process.env.PORT || '4000', 10),
  nodeEnv,
  isProduction,
  domain: (process.env.DOMAIN || '').trim(),
  clientOrigins,
  jwtSecret: jwtSecret || 'dev-insecure-fallback-secret',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  djangoJwtSecret: process.env.DJANGO_JWT_SECRET || '',
  djangoApiUrl: (process.env.DJANGO_API_URL || (isProduction ? '' : 'http://127.0.0.1:8000')).replace(/\/$/, ''),
  internalCallingSecret: process.env.INTERNAL_CALLING_SECRET || '',
  dbClient: (process.env.DB_CLIENT || 'sqlite').toLowerCase(),
  dbPath: path.resolve(SERVER_ROOT, process.env.DB_PATH || './data/meet.sqlite'),
  databaseUrl: process.env.DATABASE_URL || '',
  maxParticipants: Number.isFinite(rawMaxParticipants) && rawMaxParticipants > 0
    ? Math.min(rawMaxParticipants, 10)
    : 10,
  iceServers: buildIceServers(),
  logFile: process.env.LOG_FILE ? path.resolve(SERVER_ROOT, process.env.LOG_FILE) : '',
  mediasoup: {
    numWorkers: Number.isFinite(rawWorkers) && rawWorkers > 0
      ? Math.min(rawWorkers, os.cpus().length)
      : 1,
    listenIp: process.env.MEDIASOUP_LISTEN_IP || '0.0.0.0',
    announcedIp,
    rtcMinPort: Number.isFinite(rawMinPort) ? rawMinPort : 40000,
    rtcMaxPort: Number.isFinite(rawMaxPort) ? rawMaxPort : 40100,
  },
};
