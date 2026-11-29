/**
 * Phase 3 Verification Script:
 * Verifies mediasoup SFU worker startup, router RTP capabilities,
 * send/recv WebRtcTransport creation for multiple users, and server validation.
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

async function createUser(index) {
  const res = await requestJson('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({
      name: `SFU User ${index}`,
      email: `sfu-${RUN_ID}-${index}@example.com`,
      password: PASSWORD,
    }),
  });
  if (res.status !== 201 || !res.data?.token) {
    throw new Error(`Signup failed for user ${index}`);
  }
  return res.data.token;
}

function connectSocket(token) {
  return new Promise((resolve, reject) => {
    const socket = io(BASE_URL, {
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
  console.log(`Testing Phase 3 mediasoup SFU against ${BASE_URL}...`);

  const health = await requestJson('/api/health');
  if (health.status !== 200 || !health.data?.mediasoupWorkers) {
    throw new Error(`Expected active mediasoup workers in /api/health, got: ${JSON.stringify(health.data)}`);
  }
  console.log(`1) Server health OK (mediasoupWorkers=${health.data.mediasoupWorkers}).`);

  const tokens = await Promise.all([createUser(1), createUser(2), createUser(3)]);
  const roomRes = await requestJson('/api/rooms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens[0]}` },
    body: JSON.stringify({ title: 'Phase 3 SFU Room' }),
  });
  const roomId = roomRes.data.room.id;

  const sockets = await Promise.all(tokens.map(connectSocket));

  try {
    // Verify unjoined socket cannot request SFU capabilities
    const unjoinedCheck = await emitWithAck(sockets[0], 'sfu:get-router-rtp-capabilities', {});
    if (unjoinedCheck.ok !== false) {
      throw new Error('Expected unjoined socket SFU request to be rejected');
    }
    console.log('2) Verified SFU events reject sockets not in a room.');

    for (let i = 0; i < sockets.length; i += 1) {
      const joinAck = await emitWithAck(sockets[i], 'room:join', { roomId });
      if (!joinAck.ok) {
        throw new Error(`User ${i + 1} failed to join room`);
      }

      const capAck = await emitWithAck(sockets[i], 'sfu:get-router-rtp-capabilities', {});
      if (!capAck.ok || !Array.isArray(capAck.rtpCapabilities?.codecs)) {
        throw new Error(`Invalid router RTP capabilities for user ${i + 1}`);
      }

      const sendAck = await emitWithAck(sockets[i], 'sfu:create-transport', { direction: 'send' });
      const recvAck = await emitWithAck(sockets[i], 'sfu:create-transport', { direction: 'recv' });
      if (!sendAck.ok || !sendAck.params?.id || !recvAck.ok || !recvAck.params?.id) {
        throw new Error(`Transport creation failed for user ${i + 1}`);
      }
      if (!Array.isArray(sendAck.params.iceCandidates) || sendAck.params.iceCandidates.length === 0) {
        throw new Error('Expected ICE candidates from mediasoup WebRtcTransport');
      }
    }
    console.log('3) Verified 3 users received router RTP capabilities and created send/recv SFU transports.');

    const invalidDirAck = await emitWithAck(sockets[0], 'sfu:create-transport', { direction: 'invalid' });
    if (invalidDirAck.ok !== false) {
      throw new Error('Expected invalid transport direction to be rejected');
    }
    console.log('4) Verified invalid transport direction rejected on server.');

    const producersAck = await emitWithAck(sockets[0], 'sfu:get-producers', {});
    if (!producersAck.ok || !Array.isArray(producersAck.producers)) {
      throw new Error('Expected sfu:get-producers to return producer array');
    }

    console.log('PASS: Phase 3 mediasoup SFU verification succeeded.');
  } finally {
    for (const socket of sockets) {
      socket.disconnect();
    }
  }
}

main().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
