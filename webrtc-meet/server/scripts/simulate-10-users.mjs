/**
 * Phase 1 Verification Script:
 * Simulates 10 users joining the same room, verifies all 10 succeed,
 * asserts that the 11th user is rejected with "Room is full",
 * and verifies the room cleans up to 0 participants on disconnect.
 */

import { io } from 'socket.io-client';

const BASE_URL = process.env.SERVER_URL || 'http://localhost:4000';
const PASSWORD = 'TestPassword123!';
const RUN_ID = Date.now();

async function requestJson(path, options = {}) {
  const response = await fetch(`${BASE_URL}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

async function getOrCreateUserToken(index) {
  const email = `sim-${RUN_ID}-${index}@example.com`;
  const signup = await requestJson('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({
      name: `Sim User ${index}`,
      email,
      password: PASSWORD,
    }),
  });

  if (signup.status !== 201 || !signup.data?.token) {
    throw new Error(`Failed to signup user ${index}: ${signup.status} ${JSON.stringify(signup.data)}`);
  }
  return signup.data.token;
}

function connectSocket(token) {
  return new Promise((resolve, reject) => {
    const socket = io(BASE_URL, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });

    const timeout = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Timed out waiting for socket connection'));
    }, 5000);

    socket.on('connect', () => {
      clearTimeout(timeout);
      resolve(socket);
    });

    socket.on('connect_error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

function joinRoom(socket, roomId) {
  return new Promise((resolve) => {
    socket.emit('room:join', { roomId }, (ack) => {
      resolve(ack);
    });
  });
}

async function main() {
  console.log(`Testing Phase 1 10-user room limit against ${BASE_URL}...`);

  const health = await requestJson('/api/health');
  if (health.status !== 200 || !health.data?.ok) {
    throw new Error(`Server health check failed at ${BASE_URL}/api/health`);
  }

  // 1. Authenticate 11 distinct users
  const tokens = [];
  for (let i = 1; i <= 11; i += 1) {
    tokens.push(await getOrCreateUserToken(i));
  }
  console.log('1) Authenticated 11 distinct test users via JWT.');

  // 2. Create a room as user 1
  const createRes = await requestJson('/api/rooms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens[0]}` },
    body: JSON.stringify({ title: '10-User Limit Test Room' }),
  });

  if (createRes.status !== 201 || !createRes.data?.room?.id) {
    throw new Error(`Failed to create room: ${createRes.status} ${JSON.stringify(createRes.data)}`);
  }

  const roomId = createRes.data.room.id;
  console.log(`2) Created room ${roomId} (maxParticipants=${createRes.data.room.maxParticipants}).`);

  const sockets = [];
  try {
    // 3. Connect and join users 1..10
    for (let i = 0; i < 10; i += 1) {
      const socket = await connectSocket(tokens[i]);
      sockets.push(socket);

      const ack = await joinRoom(socket, roomId);
      if (!ack?.ok) {
        throw new Error(`User ${i + 1} was unexpectedly rejected: ${JSON.stringify(ack)}`);
      }
      if (i === 0 && ack.self?.role !== 'host') {
        throw new Error(`Expected first user to be host, got role=${ack.self?.role}`);
      }
      console.log(`   - User ${i + 1}/10 joined (count=${ack.room.participantCount}, role=${ack.self.role})`);
    }

    // 4. Attempt to join as the 11th user
    const eleventhSocket = await connectSocket(tokens[10]);
    sockets.push(eleventhSocket);

    const eleventhAck = await joinRoom(eleventhSocket, roomId);
    console.log('3) 11th user join response:', eleventhAck);

    if (
      eleventhAck?.ok !== false ||
      eleventhAck?.code !== 'ROOM_FULL' ||
      !String(eleventhAck?.error || '').toLowerCase().includes('room is full')
    ) {
      throw new Error(`Expected 11th user rejection with ROOM_FULL, got: ${JSON.stringify(eleventhAck)}`);
    }

    console.log('4) Verified 11th user rejected by server with "Room is full".');
  } finally {
    for (const socket of sockets) {
      socket.disconnect();
    }
  }

  // 5. Allow disconnect handlers to settle and verify empty room cleanup
  await new Promise((resolve) => setTimeout(resolve, 250));
  const summaryRes = await requestJson(`/api/rooms/${roomId}`, {
    headers: { Authorization: `Bearer ${tokens[0]}` },
  });

  if (summaryRes.status !== 200 || summaryRes.data?.room?.participantCount !== 0) {
    throw new Error(`Expected room cleanup to count 0, got: ${JSON.stringify(summaryRes.data)}`);
  }

  console.log('5) Verified empty room cleanup (participantCount=0 after disconnects).');
  console.log('PASS: Phase 1 room limit & cleanup verification succeeded.');
}

main().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
