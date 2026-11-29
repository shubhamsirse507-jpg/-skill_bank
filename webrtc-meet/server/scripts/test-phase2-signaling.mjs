/**
 * Phase 2 Verification Script:
 * Verifies WebRTC signaling (offer, answer, ICE candidate), media:state broadcast,
 * iceServers delivery on room:join, and cross-room signaling isolation.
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
      name: `Phase2 User ${index}`,
      email: `p2-${RUN_ID}-${index}@example.com`,
      password: PASSWORD,
    }),
  });
  if (res.status !== 201 || !res.data?.token) {
    throw new Error(`Signup failed for user ${index}: ${JSON.stringify(res.data)}`);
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
  console.log(`Testing Phase 2 WebRTC signaling against ${BASE_URL}...`);

  const [tokenA, tokenB, tokenC] = await Promise.all([
    createUser(1),
    createUser(2),
    createUser(3),
  ]);

  const roomARes = await requestJson('/api/rooms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ title: 'Phase 2 Signaling Room A' }),
  });
  const roomBRes = await requestJson('/api/rooms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenC}` },
    body: JSON.stringify({ title: 'Phase 2 Signaling Room B' }),
  });

  const roomAId = roomARes.data.room.id;
  const roomBId = roomBRes.data.room.id;

  const [sockA, sockB, sockC] = await Promise.all([
    connectSocket(tokenA),
    connectSocket(tokenB),
    connectSocket(tokenC),
  ]);

  try {
    const joinA = await emitWithAck(sockA, 'room:join', {
      roomId: roomAId,
      audioMuted: false,
      videoOff: false,
    });
    const joinB = await emitWithAck(sockB, 'room:join', {
      roomId: roomAId,
      audioMuted: true,
      videoOff: false,
    });
    const joinC = await emitWithAck(sockC, 'room:join', { roomId: roomBId });

    if (!joinA.ok || !joinB.ok || !joinC.ok) {
      throw new Error('Failed to join test rooms');
    }
    if (!Array.isArray(joinA.iceServers) || joinA.iceServers.length === 0) {
      throw new Error(`Expected iceServers in room:join ack, got: ${JSON.stringify(joinA.iceServers)}`);
    }
    console.log('1) Verified iceServers returned on room:join.');

    const offerPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Did not receive webrtc:offer')), 3000);
      sockB.once('webrtc:offer', (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
    });

    const offerAck = await emitWithAck(sockA, 'webrtc:offer', {
      targetSocketId: sockB.id,
      sdp: { type: 'offer', sdp: 'v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\n' },
    });
    const receivedOffer = await offerPromise;
    if (!offerAck.ok || receivedOffer.fromSocketId !== sockA.id) {
      throw new Error('Offer relay mismatch');
    }
    console.log('2) Verified webrtc:offer relay between peers in same room.');

    const answerPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Did not receive webrtc:answer')), 3000);
      sockA.once('webrtc:answer', (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
    });

    const answerAck = await emitWithAck(sockB, 'webrtc:answer', {
      targetSocketId: sockA.id,
      sdp: { type: 'answer', sdp: 'v=0\r\no=- 456 2 IN IP4 127.0.0.1\r\n' },
    });
    const receivedAnswer = await answerPromise;
    if (!answerAck.ok || receivedAnswer.fromSocketId !== sockB.id) {
      throw new Error('Answer relay mismatch');
    }
    console.log('3) Verified webrtc:answer relay.');

    const icePromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Did not receive webrtc:ice-candidate')), 3000);
      sockB.once('webrtc:ice-candidate', (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
    });

    const iceAck = await emitWithAck(sockA, 'webrtc:ice-candidate', {
      targetSocketId: sockB.id,
      candidate: { candidate: 'candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host', sdpMid: '0' },
    });
    const receivedIce = await icePromise;
    if (!iceAck.ok || receivedIce.fromSocketId !== sockA.id) {
      throw new Error('ICE candidate relay mismatch');
    }
    console.log('4) Verified webrtc:ice-candidate relay.');

    const statePromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Did not receive room:participant-updated')), 3000);
      sockA.once('room:participant-updated', (msg) => {
        clearTimeout(t);
        resolve(msg);
      });
    });

    const stateAck = await emitWithAck(sockB, 'media:state', {
      audioMuted: false,
      videoOff: true,
    });
    const updatedState = await statePromise;
    if (!stateAck.ok || updatedState.socketId !== sockB.id || updatedState.videoOff !== true) {
      throw new Error('media:state broadcast mismatch');
    }
    console.log('5) Verified media:state sync broadcast.');

    const crossRoomAck = await emitWithAck(sockA, 'webrtc:offer', {
      targetSocketId: sockC.id,
      sdp: { type: 'offer', sdp: 'v=0\r\n' },
    });
    if (crossRoomAck.ok !== false) {
      throw new Error('Expected cross-room offer to be rejected');
    }
    console.log('6) Verified cross-room signaling blocked on server.');
    console.log('PASS: Phase 2 WebRTC signaling verification succeeded.');
  } finally {
    sockA.disconnect();
    sockB.disconnect();
    sockC.disconnect();
  }
}

main().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
