/**
 * Phase 4 Verification Script:
 * Verifies live chat messages (senderName + timestamp + validation),
 * quick emoji reactions allowlist & broadcast, and raise-hand state sync.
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
      name: `Phase4 User ${index}`,
      email: `p4-${RUN_ID}-${index}@example.com`,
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
  console.log(`Testing Phase 4 chat, reactions & raise hand against ${BASE_URL}...`);

  const [tokenA, tokenB] = await Promise.all([createUser(1), createUser(2)]);
  const roomRes = await requestJson('/api/rooms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ title: 'Phase 4 Interaction Room' }),
  });
  const roomId = roomRes.data.room.id;

  const [sockA, sockB] = await Promise.all([connectSocket(tokenA), connectSocket(tokenB)]);

  try {
    await emitWithAck(sockA, 'room:join', { roomId });
    await emitWithAck(sockB, 'room:join', { roomId });

    // 1. Validate empty message rejected
    const emptyChatAck = await emitWithAck(sockA, 'chat:send', { text: '   ' });
    if (emptyChatAck.ok !== false) {
      throw new Error('Expected empty chat message to be rejected');
    }

    // 2. Valid chat message broadcast with senderName + timestamp
    const chatPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Did not receive chat:message')), 3000);
      sockB.once('chat:message', (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
    });

    const chatAck = await emitWithAck(sockA, 'chat:send', { text: 'Hello everyone! 🎉' });
    const receivedChat = await chatPromise;
    if (
      !chatAck.ok ||
      receivedChat.senderName !== 'Phase4 User 1' ||
      !receivedChat.timestamp ||
      receivedChat.text !== 'Hello everyone! 🎉'
    ) {
      throw new Error(`Chat broadcast mismatch: ${JSON.stringify(receivedChat)}`);
    }
    console.log('1) Verified chat validation and broadcast with senderName + timestamp.');

    // 3. Validate reaction allowlist + broadcast
    const badReactAck = await emitWithAck(sockA, 'reaction:send', { emoji: 'INVALID' });
    if (badReactAck.ok !== false) {
      throw new Error('Expected unsupported emoji reaction to be rejected');
    }

    const reactPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Did not receive reaction:received')), 3000);
      sockB.once('reaction:received', (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
    });

    const reactAck = await emitWithAck(sockA, 'reaction:send', { emoji: '👍' });
    const receivedReact = await reactPromise;
    if (!reactAck.ok || receivedReact.emoji !== '👍' || receivedReact.socketId !== sockA.id) {
      throw new Error(`Reaction broadcast mismatch: ${JSON.stringify(receivedReact)}`);
    }
    console.log('2) Verified emoji reaction allowlist and broadcast.');

    // 4. Raise hand toggle + state sync
    const handPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Did not receive room:participant-updated')), 3000);
      sockA.once('room:participant-updated', (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
    });

    const handAck = await emitWithAck(sockB, 'hand:toggle', { raised: true });
    const handUpdate = await handPromise;
    if (!handAck.ok || handAck.handRaised !== true || handUpdate.handRaised !== true) {
      throw new Error(`Raise hand mismatch: ${JSON.stringify(handUpdate)}`);
    }
    console.log('3) Verified raise-hand toggle and broadcast.');
    console.log('PASS: Phase 4 chat, reactions & raise hand verification succeeded.');
  } finally {
    sockA.disconnect();
    sockB.disconnect();
  }
}

main().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
