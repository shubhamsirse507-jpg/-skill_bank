import { Server, Socket } from 'socket.io';
import { AuthenticatedUser } from '../auth/jwtService.js';
import { roomManager } from '../rooms/roomManager.js';
import { rateLimiter } from '../utils/rateLimiter.js';
import { socketRoomCodeOnlySchema, socketRoomJoinSchema } from '../utils/schemas.js';

type AckFn = (payload: Record<string, unknown>) => void;

function sendAck(ack: unknown, payload: Record<string, unknown>): void {
  if (typeof ack === 'function') {
    (ack as AckFn)(payload);
  }
}

function getSocketUser(socket: Socket): AuthenticatedUser {
  return socket.data.user as AuthenticatedUser;
}

function handleSocketLeave(io: Server, socket: Socket): void {
  const activeCode = socket.data.currentRoomCode as string | undefined;
  if (!activeCode) {
    return;
  }

  socket.leave(activeCode);
  socket.data.currentRoomCode = undefined;

  const result = roomManager.leaveRoom(activeCode, socket.id);
  if (!result || result.roomEmptied) {
    return;
  }

  io.to(activeCode).emit('room:participant-left', {
    socketId: result.removed.socketId,
    userId: result.removed.userId,
    participantCount: result.participantCount,
  });

  if (result.promotedHost) {
    io.to(activeCode).emit('room:host-changed', {
      newHostSocketId: result.promotedHost.socketId,
      newHostUserId: result.promotedHost.userId,
    });
  }
}

/**
 * Register zod-validated Socket.IO room lifecycle handlers on an authenticated socket.
 */
export function registerRoomHandlers(io: Server, socket: Socket): void {
  const user = getSocketUser(socket);

  socket.on('room:join', (rawPayload: unknown, ack: unknown) => {
    const rate = rateLimiter.consume(`socket-join:${user.id}`, 40, 60_000);
    if (!rate.allowed) {
      return sendAck(ack, {
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Too many room join attempts. Please wait a moment.',
      });
    }

    const parsed = socketRoomJoinSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return sendAck(ack, {
        ok: false,
        code: 'INVALID_PAYLOAD',
        error: parsed.error.issues[0]?.message || 'Invalid room:join payload.',
      });
    }

    const { roomCode, displayName } = parsed.data;

    if (socket.data.currentRoomCode && socket.data.currentRoomCode !== roomCode) {
      handleSocketLeave(io, socket);
    }

    const joinResult = roomManager.joinRoom({
      roomCode,
      socketId: socket.id,
      user,
      displayName: displayName || user.name,
    });

    if (!joinResult.ok) {
      return sendAck(ack, joinResult);
    }

    socket.data.currentRoomCode = roomCode;
    socket.join(roomCode);

    socket.to(roomCode).emit('room:participant-joined', {
      participant: joinResult.participant,
      participantCount: joinResult.room.participantCount,
    });

    return sendAck(ack, {
      ok: true,
      room: joinResult.room,
      self: joinResult.participant,
      iceServers: [],
    });
  });

  socket.on('room:leave', (rawPayload: unknown, ack: unknown) => {
    if (rawPayload !== undefined && rawPayload !== null) {
      const parsed = socketRoomCodeOnlySchema.safeParse(rawPayload);
      if (!parsed.success) {
        return sendAck(ack, { ok: false, code: 'INVALID_PAYLOAD', error: 'Invalid leave payload.' });
      }
    }

    handleSocketLeave(io, socket);
    return sendAck(ack, { ok: true });
  });

  socket.on('room:end', (rawPayload: unknown, ack: unknown) => {
    const parsed = socketRoomCodeOnlySchema.safeParse(rawPayload ?? {});
    if (!parsed.success) {
      return sendAck(ack, { ok: false, code: 'INVALID_PAYLOAD', error: 'Invalid room:end payload.' });
    }

    const targetCode = parsed.data.roomCode || (socket.data.currentRoomCode as string | undefined);
    if (!targetCode) {
      return sendAck(ack, { ok: false, code: 'NOT_IN_ROOM', error: 'Not currently in a room.' });
    }

    const endResult = roomManager.endMeeting(targetCode, socket.id, user);
    if (!endResult.ok) {
      return sendAck(ack, endResult);
    }

    for (const memberSocketId of endResult.affectedSocketIds) {
      const memberSocket = io.sockets.sockets.get(memberSocketId);
      if (memberSocket) {
        memberSocket.emit('room:ended', {
          reason: `Meeting ended by ${user.name}.`,
        });
        memberSocket.leave(targetCode);
        memberSocket.data.currentRoomCode = undefined;
      }
    }

    return sendAck(ack, { ok: true });
  });

  socket.on('disconnect', () => {
    handleSocketLeave(io, socket);
  });
}
