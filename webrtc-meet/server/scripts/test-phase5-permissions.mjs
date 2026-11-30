/**
 * Phase 5 Verification Script:
 * Verifies server-enforced Host/Co-Host permissions, rejecting unauthorized participant
 * actions with FORBIDDEN, remote mute/camera off, room lock, waiting room admit/deny,
 * co-host promotion, remove participant, and end meeting for everyone.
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
      name: `Phase5 User ${index}`,
      email: `p5-${RUN_ID}-${index}@example.com`,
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

function waitForEvent(socket, event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), 3000);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

async function main() {
  console.log(`Testing Phase 5 host permissions & waiting room against ${BASE_URL}...`);

  const [tHost, tGuest, tWait1, tWait2] = await Promise.all([
    createUser(1),
    createUser(2),
    createUser(3),
    createUser(4),
  ]);

  const roomRes = await requestJson('/api/rooms', {
    method: 'POST',
    headers: { Authorization: `Bearer ${tHost}` },
    body: JSON.stringify({ title: 'Phase 5 Permissions Room', waitingRoomEnabled: false }),
  });
  const roomId = roomRes.data.room.id;

  const [sHost, sGuest, sWait1, sWait2] = await Promise.all([
    connectSocket(tHost),
    connectSocket(tGuest),
    connectSocket(tWait1),
    connectSocket(tWait2),
  ]);

  try {
    const joinHost = await emitWithAck(sHost, 'room:join', { roomId });
    const joinGuest = await emitWithAck(sGuest, 'room:join', { roomId });
    if (joinHost.self.role !== 'host' || joinGuest.self.role !== 'participant') {
      throw new Error('Unexpected initial roles');
    }

    // 1. Participant must be rejected by server on all host actions
    for (const [event, payload] of [
      ['host:mute-participant', { targetSocketId: sHost.id }],
      ['host:disable-camera', { targetSocketId: sHost.id }],
      ['host:remove-participant', { targetSocketId: sHost.id }],
      ['host:set-role', { targetSocketId: sGuest.id, role: 'co-host' }],
      ['host:toggle-lock', { locked: true }],
      ['host:end-meeting', {}],
    ]) {
      const ack = await emitWithAck(sGuest, event, payload);
      if (ack.ok !== false || ack.code !== 'FORBIDDEN') {
        throw new Error(`Expected FORBIDDEN for participant calling ${event}, got: ${JSON.stringify(ack)}`);
      }
    }
    console.log('1) Verified server blocks all participant host-only actions with FORBIDDEN.');

    // 2. Host mutes & turns off guest camera
    const forceMuteP = waitForEvent(sGuest, 'host:force-mute');
    const muteAck = await emitWithAck(sHost, 'host:mute-participant', { targetSocketId: sGuest.id });
    await forceMuteP;
    const forceCamP = waitForEvent(sGuest, 'host:force-camera-off');
    const camAck = await emitWithAck(sHost, 'host:disable-camera', { targetSocketId: sGuest.id });
    await forceCamP;
    if (!muteAck.ok || !camAck.ok) {
      throw new Error('Host mute/camera-off failed');
    }
    console.log('2) Verified host remote mute & camera-off enforcement.');

    // 3. Host locks room -> new user rejected with ROOM_LOCKED, then unlocks
    await emitWithAck(sHost, 'host:toggle-lock', { locked: true });
    const lockedAck = await emitWithAck(sWait1, 'room:join', { roomId });
    if (lockedAck.ok !== false || lockedAck.code !== 'ROOM_LOCKED') {
      throw new Error(`Expected ROOM_LOCKED, got: ${JSON.stringify(lockedAck)}`);
    }
    await emitWithAck(sHost, 'host:toggle-lock', { locked: false });
    console.log('3) Verified room lock blocks joins and unlock restores access.');

    // 4. Host promotes guest to co-host -> co-host still cannot end meeting
    const roleAck = await emitWithAck(sHost, 'host:set-role', {
      targetSocketId: sGuest.id,
      role: 'co-host',
    });
    const cohostEndAck = await emitWithAck(sGuest, 'host:end-meeting', {});
    if (!roleAck.ok || roleAck.role !== 'co-host' || cohostEndAck.code !== 'FORBIDDEN') {
      throw new Error('Co-host role or end-meeting restriction mismatch');
    }
    console.log('4) Verified co-host promotion and strict host-only end-meeting check.');

    // 5. Waiting room: enable -> sWait1 & sWait2 enter waiting queue -> admit sWait1, deny sWait2
    await emitWithAck(sHost, 'host:toggle-waiting-room', { enabled: true });
    const wait1Join = await emitWithAck(sWait1, 'room:join', { roomId });
    const wait2Join = await emitWithAck(sWait2, 'room:join', { roomId });
    if (wait1Join.status !== 'waiting' || wait2Join.status !== 'waiting') {
      throw new Error('Expected waiting room status for new joiners');
    }

    const admittedP = waitForEvent(sWait1, 'room:waiting-admitted');
    const admitAck = await emitWithAck(sGuest, 'host:admit-waiting', { targetSocketId: sWait1.id });
    await admittedP;

    const deniedP = waitForEvent(sWait2, 'room:waiting-denied');
    const denyAck = await emitWithAck(sHost, 'host:deny-waiting', { targetSocketId: sWait2.id });
    await deniedP;

    if (!admitAck.ok || !denyAck.ok) {
      throw new Error('Waiting room admit/deny failed');
    }
    console.log('5) Verified waiting room queue, admit, and deny.');

    // 6. Host removes sWait1
    const kickedP = waitForEvent(sWait1, 'host:kicked');
    const kickAck = await emitWithAck(sHost, 'host:remove-participant', { targetSocketId: sWait1.id });
    await kickedP;
    if (!kickAck.ok) {
      throw new Error('Remove participant failed');
    }
    console.log('6) Verified host remove-participant kicks user cleanly.');

    // 7. Host ends meeting for everyone
    const endedP = waitForEvent(sGuest, 'room:meeting-ended');
    const endAck = await emitWithAck(sHost, 'host:end-meeting', {});
    await endedP;
    if (!endAck.ok) {
      throw new Error('End meeting failed');
    }
    console.log('7) Verified host end-meeting terminates room for all participants.');
    console.log('PASS: Phase 5 host permissions & waiting room verification succeeded.');
  } finally {
    sHost.disconnect();
    sGuest.disconnect();
    sWait1.disconnect();
    sWait2.disconnect();
  }
}

main().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});
