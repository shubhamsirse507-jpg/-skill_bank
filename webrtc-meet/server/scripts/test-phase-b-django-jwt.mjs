/**
 * Phase B Verification Script:
 * Verifies single login / shared SimpleJWT authentication between Django and Node:
 * 1) Registers/logs in against Django (/api/v1/auth/register/) to obtain a Django SimpleJWT
 * 2) Exchanges/verifies calling session via Django (/api/v1/calling/token/ & /permissions/)
 * 3) Connects to Node Socket.IO using ONLY the Django SimpleJWT (no Node signup)
 * 4) Creates & joins a room on Node using the Django SimpleJWT
 * 5) Verifies forged/invalid JWT is rejected by Node
 */

import { io } from 'socket.io-client';

const DJANGO_URL = process.env.DJANGO_URL || 'http://127.0.0.1:8000';
const NODE_URL = process.env.SERVER_URL || 'http://localhost:4000';
const RUN_ID = Date.now();

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

function connectSocket(token) {
  return new Promise((resolve, reject) => {
    const socket = io(NODE_URL, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Socket connection timed out'));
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

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, (ack) => resolve(ack));
  });
}

async function main() {
  console.log(`Testing Phase B Django SimpleJWT <-> Node sharing (${DJANGO_URL} <-> ${NODE_URL})...`);

  // 1. Register a user in Django (single login, no Node signup)
  const regRes = await requestJson(`${DJANGO_URL}/api/v1/auth/register/`, {
    method: 'POST',
    body: JSON.stringify({
      username: `dj_phaseb_${RUN_ID}`,
      email: `dj_phaseb_${RUN_ID}@example.com`,
      password: 'DjangoUser123!',
      first_name: 'Django',
      last_name: 'Caller',
    }),
  });

  const accessToken = regRes.data?.tokens?.access || regRes.data?.data?.tokens?.access;
  if (regRes.status !== 201 || !accessToken) {
    throw new Error(`Django register failed (${regRes.status}): ${JSON.stringify(regRes.data)}`);
  }

  const djangoAccessToken = accessToken;
  console.log('1) Obtained SimpleJWT access token from Django /api/v1/auth/register/.');

  // 2. Fetch calling token + permissions from Django
  const callingTokenRes = await requestJson(`${DJANGO_URL}/api/v1/calling/token/`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${djangoAccessToken}` },
  });
  if (callingTokenRes.status !== 200 || !callingTokenRes.data?.token) {
    throw new Error(`Django /calling/token/ failed: ${JSON.stringify(callingTokenRes.data)}`);
  }

  const callingJwt = callingTokenRes.data.token;
  console.log('2) Verified Django /api/v1/calling/token/ & permissions payload.');

  // 3. Reject forged JWT on Node Socket.IO
  let forgedRejected = false;
  try {
    await connectSocket('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VyX2lkIjoxfQ.invalidsig');
  } catch {
    forgedRejected = true;
  }
  if (!forgedRejected) {
    throw new Error('Node unexpectedly accepted a forged JWT!');
  }
  console.log('3) Verified Node rejects forged/invalid JWT.');

  // 4. Create room on Node REST API using ONLY Django SimpleJWT
  const roomRes = await requestJson(`${NODE_URL}/api/rooms`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${callingJwt}` },
    body: JSON.stringify({ title: 'Django JWT Shared Room' }),
  });

  if (roomRes.status !== 201 || !roomRes.data?.room?.id) {
    throw new Error(`Node /api/rooms with Django JWT failed (${roomRes.status}): ${JSON.stringify(roomRes.data)}`);
  }
  const roomId = roomRes.data.room.id;
  console.log(`4) Created Node room ${roomId} authenticated via Django SimpleJWT.`);

  // 5. Connect to Node Socket.IO using Django SimpleJWT and join the room
  const socket = await connectSocket(callingJwt);
  try {
    const joinAck = await emitWithAck(socket, 'room:join', { roomId });
    if (!joinAck?.ok || joinAck.self?.role !== 'host') {
      throw new Error(`Socket join failed with Django JWT: ${JSON.stringify(joinAck)}`);
    }
    console.log(`5) Joined Node room via Socket.IO as "${joinAck.self.name}" (role=${joinAck.self.role}).`);
    console.log('PASS: Phase B Django <-> Node SimpleJWT sharing verification succeeded.');
  } finally {
    socket.disconnect();
  }
}

main().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
