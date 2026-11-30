import { env } from '../config/env.js';
import { mediasoupManager } from '../media/mediasoupManager.js';
import { roomManager } from '../rooms/roomManager.js';

function sendAck(ack, payload) {
  if (typeof ack === 'function') {
    ack(payload);
  }
}

function emitWaitingListToModerators(io, roomId) {
  const waitingList = roomManager.getWaitingList(roomId);
  const moderatorIds = roomManager.getModeratorSocketIds(roomId);
  for (const modId of moderatorIds) {
    io.to(modId).emit('room:waiting-updated', { waitingList });
  }
}

function requireModerator(socket, { strictHostOnly = false } = {}) {
  const roomId = socket.data.currentRoomId;
  if (!roomId) {
    return {
      ok: false,
      code: 'NOT_IN_ROOM',
      error: 'You must join a room first.',
    };
  }

  const actor = roomManager.getParticipant(roomId, socket.id);
  if (!actor) {
    return {
      ok: false,
      code: 'NOT_IN_ROOM',
      error: 'Participant record not found.',
    };
  }

  const allowed = strictHostOnly
    ? actor.role === 'host'
    : actor.role === 'host' || actor.role === 'co-host';

  if (!allowed) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      error: strictHostOnly
        ? 'Only the Host can perform this action.'
        : 'Host or Co-Host permission is required.',
    };
  }

  return { ok: true, roomId, actor };
}

/**
 * Register server-enforced Host / Co-Host moderation and waiting-room handlers.
 */
export function registerHostHandlers(io, socket) {
  socket.on('host:mute-participant', async (payload, ack) => {
    const auth = requireModerator(socket);
    if (!auth.ok) {
      return sendAck(ack, auth);
    }

    const targetSocketId = typeof payload?.targetSocketId === 'string' ? payload.targetSocketId : '';
    const target = roomManager.getParticipant(auth.roomId, targetSocketId);
    if (!target) {
      return sendAck(ack, { ok: false, code: 'NOT_FOUND', error: 'Target participant not found.' });
    }
    if (auth.actor.role === 'co-host' && target.role === 'host') {
      return sendAck(ack, { ok: false, code: 'FORBIDDEN', error: 'Co-Hosts cannot mute the Host.' });
    }

    roomManager.updateParticipantMediaState({
      roomId: auth.roomId,
      socketId: targetSocketId,
      audioMuted: true,
    });

    await mediasoupManager.setPeerProducerPaused({
      roomId: auth.roomId,
      socketId: targetSocketId,
      kind: 'audio',
      paused: true,
    });

    io.to(auth.roomId).emit('room:participant-updated', {
      socketId: targetSocketId,
      audioMuted: true,
    });
    io.to(targetSocketId).emit('host:force-mute', {
      byName: auth.actor.name,
    });

    return sendAck(ack, { ok: true });
  });

  socket.on('host:disable-camera', async (payload, ack) => {
    const auth = requireModerator(socket);
    if (!auth.ok) {
      return sendAck(ack, auth);
    }

    const targetSocketId = typeof payload?.targetSocketId === 'string' ? payload.targetSocketId : '';
    const target = roomManager.getParticipant(auth.roomId, targetSocketId);
    if (!target) {
      return sendAck(ack, { ok: false, code: 'NOT_FOUND', error: 'Target participant not found.' });
    }
    if (auth.actor.role === 'co-host' && target.role === 'host') {
      return sendAck(ack, {
        ok: false,
        code: 'FORBIDDEN',
        error: 'Co-Hosts cannot turn off the Host camera.',
      });
    }

    roomManager.updateParticipantMediaState({
      roomId: auth.roomId,
      socketId: targetSocketId,
      videoOff: true,
    });

    await mediasoupManager.setPeerProducerPaused({
      roomId: auth.roomId,
      socketId: targetSocketId,
      kind: 'video',
      paused: true,
      source: 'webcam',
    });

    io.to(auth.roomId).emit('room:participant-updated', {
      socketId: targetSocketId,
      videoOff: true,
    });
    io.to(targetSocketId).emit('host:force-camera-off', {
      byName: auth.actor.name,
    });

    return sendAck(ack, { ok: true });
  });

  socket.on('host:remove-participant', (payload, ack) => {
    const auth = requireModerator(socket);
    if (!auth.ok) {
      return sendAck(ack, auth);
    }

    const targetSocketId = typeof payload?.targetSocketId === 'string' ? payload.targetSocketId : '';
    if (!targetSocketId || targetSocketId === socket.id) {
      return sendAck(ack, { ok: false, code: 'INVALID_TARGET', error: 'Cannot remove yourself.' });
    }

    const target = roomManager.getParticipant(auth.roomId, targetSocketId);
    if (!target) {
      return sendAck(ack, { ok: false, code: 'NOT_FOUND', error: 'Target participant not found.' });
    }
    if (auth.actor.role === 'co-host' && target.role !== 'participant') {
      return sendAck(ack, {
        ok: false,
        code: 'FORBIDDEN',
        error: 'Co-Hosts can only remove regular participants.',
      });
    }

    const targetSocket = io.sockets.sockets.get(targetSocketId);
    if (targetSocket) {
      targetSocket.emit('host:kicked', {
        reason: `You were removed from the meeting by ${auth.actor.name}.`,
      });
      targetSocket.leave(auth.roomId);
      targetSocket.data.currentRoomId = null;
    }

    const closedProducerIds = mediasoupManager.closePeerMedia(auth.roomId, targetSocketId);
    const leaveResult = roomManager.leaveRoom({
      roomId: auth.roomId,
      socketId: targetSocketId,
    });

    for (const producerId of closedProducerIds) {
      io.to(auth.roomId).emit('sfu:producer-closed', {
        producerId,
        socketId: targetSocketId,
      });
    }

    if (leaveResult && !leaveResult.roomCleanedUp) {
      io.to(auth.roomId).emit('room:participant-left', {
        socketId: targetSocketId,
        userId: target.userId,
        participantCount: leaveResult.participantCount,
      });
    }

    return sendAck(ack, { ok: true });
  });

  socket.on('host:set-role', (payload, ack) => {
    const auth = requireModerator(socket, { strictHostOnly: true });
    if (!auth.ok) {
      return sendAck(ack, auth);
    }

    const targetSocketId = typeof payload?.targetSocketId === 'string' ? payload.targetSocketId : '';
    const nextRole = payload?.role;
    if (nextRole !== 'co-host' && nextRole !== 'participant') {
      return sendAck(ack, { ok: false, code: 'INVALID_ROLE', error: 'Role must be co-host or participant.' });
    }
    if (!targetSocketId || targetSocketId === socket.id) {
      return sendAck(ack, { ok: false, code: 'INVALID_TARGET', error: 'Cannot change your own host role.' });
    }

    const updated = roomManager.setParticipantRole({
      roomId: auth.roomId,
      targetSocketId,
      role: nextRole,
    });

    if (!updated) {
      return sendAck(ack, { ok: false, code: 'NOT_FOUND', error: 'Target participant not found.' });
    }

    io.to(auth.roomId).emit('room:participant-updated', {
      socketId: targetSocketId,
      role: updated.role,
    });
    emitWaitingListToModerators(io, auth.roomId);

    return sendAck(ack, { ok: true, role: updated.role });
  });

  socket.on('host:toggle-lock', (payload, ack) => {
    const auth = requireModerator(socket);
    if (!auth.ok) {
      return sendAck(ack, auth);
    }

    if (typeof payload?.locked !== 'boolean') {
      return sendAck(ack, { ok: false, code: 'INVALID_PAYLOAD', error: 'locked boolean is required.' });
    }

    const settings = roomManager.updateRoomSettings({
      roomId: auth.roomId,
      isLocked: payload.locked,
    });

    io.to(auth.roomId).emit('room:settings-updated', settings);
    return sendAck(ack, { ok: true, ...settings });
  });

  socket.on('host:toggle-waiting-room', (payload, ack) => {
    const auth = requireModerator(socket);
    if (!auth.ok) {
      return sendAck(ack, auth);
    }

    if (typeof payload?.enabled !== 'boolean') {
      return sendAck(ack, { ok: false, code: 'INVALID_PAYLOAD', error: 'enabled boolean is required.' });
    }

    const settings = roomManager.updateRoomSettings({
      roomId: auth.roomId,
      waitingRoomEnabled: payload.enabled,
    });

    io.to(auth.roomId).emit('room:settings-updated', settings);
    return sendAck(ack, { ok: true, ...settings });
  });

  socket.on('host:admit-waiting', (payload, ack) => {
    const auth = requireModerator(socket);
    if (!auth.ok) {
      return sendAck(ack, auth);
    }

    const targetSocketId = typeof payload?.targetSocketId === 'string' ? payload.targetSocketId : '';
    const result = roomManager.admitWaitingParticipant({
      roomId: auth.roomId,
      targetSocketId,
    });

    if (!result.ok) {
      if (result.code === 'ROOM_FULL') {
        roomManager.removeWaitingParticipant(auth.roomId, targetSocketId);
        const waitingSocket = io.sockets.sockets.get(targetSocketId);
        if (waitingSocket) {
          waitingSocket.data.waitingRoomId = null;
          waitingSocket.emit('room:waiting-denied', {
            reason: result.error,
          });
        }
        emitWaitingListToModerators(io, auth.roomId);
      }
      return sendAck(ack, result);
    }

    const waitingSocket = io.sockets.sockets.get(targetSocketId);
    if (waitingSocket) {
      waitingSocket.data.waitingRoomId = null;
      waitingSocket.data.currentRoomId = auth.roomId;
      waitingSocket.join(auth.roomId);
      waitingSocket.emit('room:waiting-admitted', {
        room: result.room,
        self: result.participant,
        iceServers: env.iceServers,
      });
    }

    socket.to(auth.roomId).emit('room:participant-joined', {
      participant: result.participant,
      participantCount: result.room.participantCount,
    });
    // Ensure the admitting moderator also gets the new participant if socket.to excluded them.
    if (targetSocketId !== socket.id) {
      socket.emit('room:participant-joined', {
        participant: result.participant,
        participantCount: result.room.participantCount,
      });
    }

    emitWaitingListToModerators(io, auth.roomId);
    return sendAck(ack, { ok: true, participant: result.participant });
  });

  socket.on('host:deny-waiting', (payload, ack) => {
    const auth = requireModerator(socket);
    if (!auth.ok) {
      return sendAck(ack, auth);
    }

    const targetSocketId = typeof payload?.targetSocketId === 'string' ? payload.targetSocketId : '';
    const removed = roomManager.removeWaitingParticipant(auth.roomId, targetSocketId);
    if (!removed) {
      return sendAck(ack, { ok: false, code: 'NOT_WAITING', error: 'User is not in the waiting room.' });
    }

    const waitingSocket = io.sockets.sockets.get(targetSocketId);
    if (waitingSocket) {
      waitingSocket.data.waitingRoomId = null;
      waitingSocket.emit('room:waiting-denied', {
        reason: 'Your request to join was declined by the host.',
      });
    }

    emitWaitingListToModerators(io, auth.roomId);
    return sendAck(ack, { ok: true });
  });

  socket.on('host:end-meeting', (_payload, ack) => {
    const auth = requireModerator(socket, { strictHostOnly: true });
    if (!auth.ok) {
      return sendAck(ack, auth);
    }

    const roomId = auth.roomId;
    const { participantSocketIds, waitingSocketIds } = roomManager.endRoom(roomId);
    mediasoupManager.closeRoomMedia(roomId);

    for (const memberId of participantSocketIds) {
      const memberSocket = io.sockets.sockets.get(memberId);
      if (memberSocket) {
        memberSocket.emit('room:meeting-ended', {
          reason: `Meeting ended by ${auth.actor.name}.`,
        });
        memberSocket.leave(roomId);
        memberSocket.data.currentRoomId = null;
      }
    }

    for (const waitingId of waitingSocketIds) {
      const waitingSocket = io.sockets.sockets.get(waitingId);
      if (waitingSocket) {
        waitingSocket.data.waitingRoomId = null;
        waitingSocket.emit('room:waiting-denied', {
          reason: 'The host ended the meeting.',
        });
      }
    }

    return sendAck(ack, { ok: true });
  });
}
