import { env } from '../config/env.js';
import { mediasoupManager } from '../media/mediasoupManager.js';
import { roomManager } from '../rooms/roomManager.js';
import { fetchDjangoUserPermissions } from '../utils/djangoClient.js';
import { callRateLimiter } from '../utils/rateLimiter.js';
import { validateDisplayName, validateRoomId } from '../utils/validation.js';

function sendAck(ack, payload) {
  if (typeof ack === 'function') {
    ack(payload);
  }
}

function notifyModeratorsWaitingList(io, roomId) {
  const waitingList = roomManager.getWaitingList(roomId);
  const moderatorIds = roomManager.getModeratorSocketIds(roomId);
  for (const modId of moderatorIds) {
    io.to(modId).emit('room:waiting-updated', { waitingList });
  }
}

/**
 * Leave any active room or waiting queue the socket belongs to and notify peers.
 */
function handleSocketLeave(io, socket) {
  if (socket.data.waitingRoomId) {
    const waitingRoomId = socket.data.waitingRoomId;
    socket.data.waitingRoomId = null;
    const removed = roomManager.removeWaitingParticipant(waitingRoomId, socket.id);
    if (removed) {
      notifyModeratorsWaitingList(io, waitingRoomId);
    }
  }

  const activeRoomId = socket.data.currentRoomId;
  if (!activeRoomId) {
    return;
  }

  socket.leave(activeRoomId);
  socket.data.currentRoomId = null;

  const closedProducerIds = mediasoupManager.closePeerMedia(activeRoomId, socket.id);

  const result = roomManager.leaveRoom({
    roomId: activeRoomId,
    socketId: socket.id,
  });

  if (!result) {
    return;
  }

  if (result.roomCleanedUp) {
    for (const waitingId of result.orphanedWaitingSocketIds || []) {
      const waitingSocket = io.sockets.sockets.get(waitingId);
      if (waitingSocket) {
        waitingSocket.data.waitingRoomId = null;
        waitingSocket.emit('room:waiting-denied', {
          reason: 'The host left and the meeting has ended.',
        });
      }
    }
    return;
  }

  for (const producerId of closedProducerIds) {
    io.to(activeRoomId).emit('sfu:producer-closed', {
      producerId,
      socketId: socket.id,
    });
  }

  io.to(activeRoomId).emit('room:participant-left', {
    socketId: result.removedParticipant.socketId,
    userId: result.removedParticipant.userId,
    participantCount: result.participantCount,
  });

  if (result.promotedHost) {
    io.to(activeRoomId).emit('room:host-changed', {
      newHostSocketId: result.promotedHost.socketId,
      newHostUserId: result.promotedHost.userId,
    });
    notifyModeratorsWaitingList(io, activeRoomId);
  }
}

/**
 * Register validated Socket.IO room lifecycle handlers on an authenticated socket.
 */
export function registerRoomHandlers(io, socket) {
  socket.on('room:join', async (payload, ack) => {
    const rate = callRateLimiter.consume(`join:${socket.data.user.id}`, 30, 60_000);
    if (!rate.allowed) {
      return sendAck(ack, {
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Too many room join requests. Please wait a moment.',
      });
    }

    if (!payload || typeof payload !== 'object') {
      return sendAck(ack, {
        ok: false,
        code: 'INVALID_PAYLOAD',
        error: 'Join payload must be an object.',
      });
    }

    const roomCheck = validateRoomId(payload.roomId);
    if (!roomCheck.ok) {
      return sendAck(ack, {
        ok: false,
        code: 'INVALID_ROOM_ID',
        error: roomCheck.error,
      });
    }

    const nameCheck = validateDisplayName(payload.displayName, socket.data.user.name);
    if (!nameCheck.ok) {
      return sendAck(ack, {
        ok: false,
        code: 'INVALID_DISPLAY_NAME',
        error: nameCheck.error,
      });
    }

    // Refresh live Django permissions on join so admin blocks take effect immediately.
    if (socket.data.user.authSource === 'django' && socket.data.rawToken) {
      try {
        const fresh = await fetchDjangoUserPermissions(socket.data.rawToken);
        socket.data.user.callPermissions = fresh.permissions;
      } catch {
        return sendAck(ack, {
          ok: false,
          code: 'UNAUTHORIZED',
          error: 'Could not verify account permissions with Skill-Verse.',
        });
      }
    }

    const perms = socket.data.user.callPermissions;
    if (perms) {
      if (!perms.calling_enabled) {
        return sendAck(ack, {
          ok: false,
          code: 'CALLING_DISABLED',
          error: 'Calling is currently disabled by the platform administrator.',
        });
      }
      if (perms.is_blocked || !perms.can_call) {
        return sendAck(ack, {
          ok: false,
          code: 'CALLING_BLOCKED',
          error: perms.block_reason || 'You do not have permission to join calls.',
        });
      }
    }

    // Ensure a socket cleanly leaves any previous room or waiting room before joining another.
    if (
      (socket.data.currentRoomId && socket.data.currentRoomId !== roomCheck.roomId) ||
      (socket.data.waitingRoomId && socket.data.waitingRoomId !== roomCheck.roomId)
    ) {
      handleSocketLeave(io, socket);
    }

    const joinResult = roomManager.joinRoom({
      roomId: roomCheck.roomId,
      socketId: socket.id,
      user: socket.data.user,
      displayName: nameCheck.name,
      audioMuted: Boolean(payload.audioMuted),
      videoOff: Boolean(payload.videoOff),
    });

    if (!joinResult.ok) {
      return sendAck(ack, {
        ok: false,
        code: joinResult.code,
        error: joinResult.error,
      });
    }

    if (joinResult.status === 'waiting') {
      socket.data.waitingRoomId = roomCheck.roomId;
      notifyModeratorsWaitingList(io, roomCheck.roomId);
      return sendAck(ack, {
        ok: true,
        status: 'waiting',
        room: joinResult.room,
      });
    }

    socket.data.waitingRoomId = null;
    socket.data.currentRoomId = roomCheck.roomId;
    socket.join(roomCheck.roomId);

    socket.to(roomCheck.roomId).emit('room:participant-joined', {
      participant: joinResult.participant,
      participantCount: joinResult.room.participantCount,
    });

    const isModerator =
      joinResult.participant.role === 'host' || joinResult.participant.role === 'co-host';

    return sendAck(ack, {
      ok: true,
      status: 'joined',
      room: joinResult.room,
      self: joinResult.participant,
      iceServers: env.iceServers,
      waitingList: isModerator ? roomManager.getWaitingList(roomCheck.roomId) : [],
    });
  });

  socket.on('room:leave', (_payload, ack) => {
    handleSocketLeave(io, socket);
    return sendAck(ack, { ok: true });
  });

  socket.on('disconnect', () => {
    handleSocketLeave(io, socket);
  });
}
