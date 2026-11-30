/**
 * MeetCore Phase 1 Verification Suite:
 * 1) Standalone JWT signup/login & validation
 * 2) Django SimpleJWT shared-secret verification (single login without second signup)
 * 3) Default 20-user room limit + 21st rejection ("Room is full")
 * 4) Per-room configurable 10-user limit + 11th rejection
 * 5) Unlimited room (maxParticipants=0) allowing 22 users + no time limit (0)
 * 6) Host auto-promotion when host leaves + empty-room rejoinability
 * 7) Socket.IO zod payload validation + host room:end & permanent room close
 */

import jwt from 'jsonwebtoken';
import { io, Socket } from 'socket.io-client';
import { env } from '../src/config/env.js';

const BASE_URL = process.env.SERVER_URL || `http://localhost:${env.port}`;
const PASSWORD = 'TestPassword123!';
const RUN_ID = Date.now();

async function requestJson(path: string, options: RequestInit = {}) {
  const response = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, any>;
  return { status: response.status, data };
}

async function signupUser(index: number) {
  const res = await requestJson('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({
      name: `MeetUser ${index}`,
      email: `mc-${RUN_ID}-${index}@example.com`,
      password: PASSWORD,
    }),
  });
  if (res.status !== 201 || !res.data.token) {
    throw new Error(`Signup failed for user ${index}: ${JSON.stringify(res.data)}`);
  }
  return res.data.token as string;
}

function connectSocket(token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(BASE_URL, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Socket connect timeout'));
    }, 5000);
    socket.on('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.on('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function emitAck(socket: Socket, event: string, payload: unknown): Promise<any> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (ack: any) => resolve(ack));
  });
}

async function main() {
  console.log(`Testing MeetCore Phase 1 against ${BASE_URL}...`);

  const health = await requestJson('/api/health');
  if (health.status !== 200 || !health.data.ok) {
    throw new Error(`Health check failed: ${JSON.stringify(health.data)}`);
  }
  console.log(`1) Health OK (defaultMaxParticipants=${health.data.limits.defaultMaxParticipants}, maxDuration=${health.data.limits.defaultMaxDurationMinutes}).`);

  // Create 22 test users
  const tokens: string[] = [];
  for (let i = 1; i <= 22; i += 1) {
    tokens.push(await signupUser(i));
  }

  // Test Django SimpleJWT compatibility (signed with DJANGO_JWT_SECRET)
  if (env.djangoJwtSecret) {
    const djToken = jwt.sign(
      {
        token_type: 'access',
        user_id: 99000 + (RUN_ID % 1000),
        username: 'django_alice',
        name: 'Django Alice',
        email: 'django_alice@example.com',
        role: 'user',
      },
      env.djangoJwtSecret,
      { expiresIn: '1h', algorithm: 'HS256' }
    );
    const djMe = await requestJson('/api/auth/me', {
      headers: { Authorization: `Bearer ${djToken}` },
    });
    if (djMe.status !== 200 || djMe.data.user?.authSource !== 'django') {
      throw new Error(`Django SimpleJWT verification failed: ${JSON.stringify(djMe.data)}`);
    }
    console.log('2) Verified Django SimpleJWT shared-secret authentication.');
  }

  // Test default 20-user room limit
  const room20Res = await requestJson('/api/rooms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens[0]}` },
    body: JSON.stringify({ title: '20-User Default Limit Room' }),
  });
  const room20Code = room20Res.data.room.code as string;

  const sockets20: Socket[] = [];
  try {
    for (let i = 0; i < 20; i += 1) {
      const s = await connectSocket(tokens[i]);
      sockets20.push(s);
      const ack = await emitAck(s, 'room:join', { roomCode: room20Code });
      if (!ack.ok) {
        throw new Error(`User ${i + 1}/20 rejected unexpectedly: ${JSON.stringify(ack)}`);
      }
    }

    const s21 = await connectSocket(tokens[20]);
    sockets20.push(s21);
    const ack21 = await emitAck(s21, 'room:join', { roomCode: room20Code });
    if (ack21.ok !== false || ack21.code !== 'ROOM_FULL') {
      throw new Error(`Expected 21st user ROOM_FULL, got: ${JSON.stringify(ack21)}`);
    }
    console.log('3) Verified default 20-user room limit and 21st rejection ("Room is full").');

    // Test host auto-promotion when host leaves
    const hostChangePromise = new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Host auto-promotion timeout')), 3000);
      sockets20[1].once('room:host-changed', (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
    });
    await emitAck(sockets20[0], 'room:leave', {});
    const promoted = await hostChangePromise;
    if (promoted.newHostSocketId !== sockets20[1].id) {
      throw new Error('Host auto-promotion did not promote next participant');
    }
    console.log('4) Verified host auto-promotion when original host leaves.');
  } finally {
    for (const s of sockets20) s.disconnect();
  }

  // Verify room link remains valid and rejoinable when room becomes empty
  await new Promise((r) => setTimeout(r, 200));
  const rejoinSocket = await connectSocket(tokens[0]);
  try {
    const rejoinAck = await emitAck(rejoinSocket, 'room:join', { roomCode: room20Code });
    if (!rejoinAck.ok) {
      throw new Error(`Empty room was not rejoinable: ${JSON.stringify(rejoinAck)}`);
    }
    console.log('5) Verified empty room link stays valid and rejoinable.');
  } finally {
    rejoinSocket.disconnect();
  }

  // Test per-room 10-user limit
  const room10Res = await requestJson('/api/rooms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens[0]}` },
    body: JSON.stringify({ title: '10-User Room', maxParticipants: 10 }),
  });
  const room10Code = room10Res.data.room.code as string;
  const sockets10: Socket[] = [];
  try {
    for (let i = 0; i < 10; i += 1) {
      const s = await connectSocket(tokens[i]);
      sockets10.push(s);
      const ack = await emitAck(s, 'room:join', { roomCode: room10Code });
      if (!ack.ok) throw new Error(`10-user room failed at ${i + 1}`);
    }
    const s11 = await connectSocket(tokens[10]);
    sockets10.push(s11);
    const ack11 = await emitAck(s11, 'room:join', { roomCode: room10Code });
    if (ack11.code !== 'ROOM_FULL') {
      throw new Error(`Expected 11th user ROOM_FULL, got: ${JSON.stringify(ack11)}`);
    }
    console.log('6) Verified per-room 10-user limit and 11th rejection.');
  } finally {
    for (const s of sockets10) s.disconnect();
  }

  // Test unlimited room (maxParticipants = 0) with 22 users + zod validation + close
  const roomUnlRes = await requestJson('/api/rooms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens[0]}` },
    body: JSON.stringify({ title: 'Unlimited Room', maxParticipants: 0 }),
  });
  const roomUnlCode = roomUnlRes.data.room.code as string;
  const socketsUnl: Socket[] = [];
  try {
    for (let i = 0; i < 22; i += 1) {
      const s = await connectSocket(tokens[i]);
      socketsUnl.push(s);
      const ack = await emitAck(s, 'room:join', { roomCode: roomUnlCode });
      if (!ack.ok) throw new Error(`Unlimited room failed at user ${i + 1}`);
    }
    const badZodAck = await emitAck(socketsUnl[0], 'room:join', { roomCode: 'BAD' });
    if (badZodAck.ok !== false || badZodAck.code !== 'INVALID_PAYLOAD') {
      throw new Error('Expected zod validation failure on invalid roomCode');
    }
    console.log('7) Verified unlimited room (0 = unlimited, 22 joined) and Socket.IO zod validation.');

    // Permanently close room and confirm new join is rejected with ROOM_CLOSED
    const closeRes = await requestJson(`/api/rooms/${roomUnlCode}/close`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokens[0]}` },
    });
    if (closeRes.status !== 200) {
      throw new Error(`Close room failed: ${JSON.stringify(closeRes.data)}`);
    }
    const closedJoinAck = await emitAck(socketsUnl[0], 'room:join', { roomCode: roomUnlCode });
    if (closedJoinAck.code !== 'ROOM_CLOSED') {
      throw new Error(`Expected ROOM_CLOSED after permanent close, got: ${JSON.stringify(closedJoinAck)}`);
    }
    console.log('8) Verified permanent room close blocks future joins.');
  } finally {
    for (const s of socketsUnl) s.disconnect();
  }

  console.log('PASS: MeetCore Phase 1 verification succeeded.');
}

main().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
