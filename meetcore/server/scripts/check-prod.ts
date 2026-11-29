#!/usr/bin/env tsx
/**
 * meetcore — production readiness check
 * Run: npm run check:prod
 * Checks JWT strength, CLIENT_ORIGIN, ANNOUNCED_IP, port availability, DB health.
 */
import net from 'node:net';
import { env } from '../src/config/env.js';
import { closeDatabase, getDatabase } from '../src/db/database.js';

type Result = { label: string; ok: boolean; detail: string };
const results: Result[] = [];

function pass(label: string, detail = ''): void {
  results.push({ label, ok: true, detail });
}
function fail(label: string, detail = ''): void {
  results.push({ label, ok: false, detail });
}

// 1. JWT_SECRET strength
const INSECURE = ['dev-', 'insecure', 'fallback', 'secret', 'change'];
const jwtWeak = env.jwtSecret.length < 32 || INSECURE.some((p) => env.jwtSecret.includes(p));
jwtWeak
  ? fail('JWT_SECRET', 'Too short or contains insecure pattern. Use openssl rand -hex 32.')
  : pass('JWT_SECRET', `Length=${env.jwtSecret.length}`);

// 2. CLIENT_ORIGIN set in production
if (env.isProduction) {
  env.clientOrigins.length > 0
    ? pass('CLIENT_ORIGIN', env.clientOrigins.join(', '))
    : fail('CLIENT_ORIGIN', 'Must be set to https://yourdomain.com in production.');
} else {
  pass('CLIENT_ORIGIN (dev)', 'Skipped in development');
}

// 3. ANNOUNCED_IP warning
if (env.mediasoup.announcedIp === '127.0.0.1' || env.mediasoup.announcedIp === 'localhost') {
  fail('ANNOUNCED_IP', 'Set to 127.0.0.1 — remote browsers will get black video. Set to your public IP.');
} else {
  pass('ANNOUNCED_IP', env.mediasoup.announcedIp);
}

// 4. Port availability
await new Promise<void>((resolve) => {
  const tester = net.createServer();
  tester.listen(env.port, '0.0.0.0', () => {
    tester.close(() => {
      pass('Port', `${env.port} is free`);
      resolve();
    });
  });
  tester.on('error', () => {
    fail('Port', `${env.port} is already in use — stop the existing process first.`);
    resolve();
  });
});

// 5. Database health
try {
  const db = getDatabase();
  const row = db.prepare('SELECT 1 AS v').get() as { v: number } | undefined;
  row?.v === 1 ? pass('Database', env.dbPath) : fail('Database', 'SELECT 1 returned unexpected result');
} catch (e) {
  fail('Database', (e as Error).message);
} finally {
  closeDatabase();
}

// ── Print results ─────────────────────────────────────────────────────────────
const GREEN = '\x1b[32m';
const RED   = '\x1b[31m';
const RESET = '\x1b[0m';

console.log('\n── MeetCore production readiness check ──────────────────');
for (const r of results) {
  const icon = r.ok ? `${GREEN}✔${RESET}` : `${RED}✘${RESET}`;
  console.log(`${icon}  ${r.label.padEnd(20)} ${r.detail}`);
}
const failed = results.filter((r) => !r.ok);
console.log('─────────────────────────────────────────────────────────');
if (failed.length === 0) {
  console.log(`${GREEN}All checks passed.${RESET}\n`);
  process.exit(0);
} else {
  console.log(`${RED}${failed.length} check(s) failed. Fix the above before deploying.${RESET}\n`);
  process.exit(1);
}
