/**
 * Production Readiness Self-Check (`npm run check:prod`):
 * Verifies .env configuration, port availability, SQLite DB reachability,
 * mediasoup worker startup, and domain DNS resolution.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import mediasoup from 'mediasoup';
import { env } from '../src/config/env.js';
import { checkDatabaseHealth, closeDatabase } from '../src/db/database.js';

function checkPortFree(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '0.0.0.0');
  });
}

async function main() {
  console.log('Running webrtc-meet production self-check...');
  let failures = 0;

  // 1. Validate .env configuration
  if (!env.jwtSecret || env.jwtSecret.includes('dev-') || env.jwtSecret.includes('replace-with')) {
    console.warn('WARN: JWT_SECRET looks like a dev/placeholder value (blocked in NODE_ENV=production).');
    if (env.isProduction) failures += 1;
  } else {
    console.log('OK: JWT_SECRET is set.');
  }

  if (env.clientOrigins.length === 0) {
    console.error('FAIL: CLIENT_ORIGIN is empty.');
    failures += 1;
  } else {
    console.log(`OK: CLIENT_ORIGIN = ${env.clientOrigins.join(', ')}`);
  }

  if (env.isProduction && (env.mediasoup.announcedIp === '127.0.0.1' || env.mediasoup.announcedIp === 'localhost')) {
    console.error('FAIL: ANNOUNCED_IP is 127.0.0.1 in production. Set it to your VPS public IP.');
    failures += 1;
  } else {
    console.log(`OK: ANNOUNCED_IP = ${env.mediasoup.announcedIp}`);
  }

  if (env.iceServers.some((s) => String(s.urls).includes('turn:'))) {
    console.log('OK: TURN server configured in ICE servers.');
  } else {
    console.warn('WARN: No TURN_URL configured. Restrictive college/corporate NATs may require coturn.');
  }

  // 2. Port check
  const portFree = await checkPortFree(env.port);
  if (portFree) {
    console.log(`OK: Port ${env.port} is available.`);
  } else {
    console.warn(`WARN: Port ${env.port} is currently in use (stop running dev process before starting prod).`);
  }

  // 3. Database connectivity
  const dbOk = checkDatabaseHealth();
  closeDatabase();
  if (dbOk) {
    console.log(`OK: Database reachable (${env.dbPath}).`);
  } else {
    console.error('FAIL: Database health check failed.');
    failures += 1;
  }

  // 4. mediasoup worker spawn check
  try {
    const worker = await mediasoup.createWorker({
      logLevel: 'warn',
      rtcMinPort: env.mediasoup.rtcMinPort,
      rtcMaxPort: env.mediasoup.rtcMaxPort,
    });
    worker.close();
    console.log(`OK: mediasoup worker started (ports ${env.mediasoup.rtcMinPort}-${env.mediasoup.rtcMaxPort}).`);
  } catch (err) {
    console.error(`FAIL: mediasoup worker failed to start: ${err.message}`);
    failures += 1;
  }

  // 5. Domain DNS check (when DOMAIN is configured and non-local)
  if (env.domain && env.domain !== 'localhost' && env.domain !== '127.0.0.1') {
    try {
      const records = await dns.lookup(env.domain, { all: true });
      const resolvedIps = records.map((r) => r.address);
      const localIps = Object.values(os.networkInterfaces())
        .flat()
        .filter(Boolean)
        .map((iface) => iface.address);
      const matchesLocal = resolvedIps.some((ip) => ip === env.mediasoup.announcedIp || localIps.includes(ip));
      if (matchesLocal) {
        console.log(`OK: Domain ${env.domain} resolves to ${resolvedIps.join(', ')}.`);
      } else {
        console.warn(`WARN: Domain ${env.domain} resolves to ${resolvedIps.join(', ')}, which differs from ANNOUNCED_IP=${env.mediasoup.announcedIp}.`);
      }
    } catch (err) {
      console.error(`FAIL: DNS lookup failed for DOMAIN=${env.domain}: ${err.message}`);
      failures += 1;
    }
  } else {
    console.log('INFO: DOMAIN not set to a public hostname; skipping public DNS lookup.');
  }

  if (failures > 0) {
    console.error(`Production check failed with ${failures} error(s).`);
    process.exit(1);
  }

  console.log('PASS: Production self-check completed.');
}

main().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
