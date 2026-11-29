import crypto from 'node:crypto';
import { roomManager } from '../rooms/roomManager.js';
import { callRateLimiter } from '../utils/rateLimiter.js';

const ALLOWED_REACTIONS = new Set(['👍', '❤️', '😂', '👏', '🎉']);

function sendAck(ack, payload) {
  if (typeof ack === 'function') {
    ack(payload);
  }
}

/**
 * Register validated chat, emoji reaction, and raise-hand handlers on a socket.
 */
export function registerInteractionHandlers(io, socket) {
  socket.on('chat:send', (payload, ack) => {
    const roomId = socket.data.currentRoomId;
    if (!roomId) {
      return sendAck(ack, { ok: false, error: 'You must join a room before sending messages.' });
    }

    if (socket.data.user.callPermissions && socket.data.user.callPermissions.allow_in_call_chat === false) {
      return sendAck(ack, { ok: false, error: 'In-call chat is disabled by the platform admin.' });
    }

    const rate = callRateLimiter.consume(`chat:${socket.data.user.id}`, 30, 10_000);
    if (!rate.allowed) {
      return sendAck(ack, { ok: false, error: 'You are sending messages too quickly.' });
    }

    const rawText = typeof payload?.text === 'string' ? payload.text.trim() : '';
    if (rawText.length === 0 || rawText.length > 1000) {
      return sendAck(ack, {
        ok: false,
        error: 'Message must be between 1 and 1000 characters.',
      });
    }

    const message = roomManager.addRoomMessage({
      roomId,
      socketId: socket.id,
      text: rawText,
    });

    if (!message) {
      return sendAck(ack, { ok: false, error: 'Participant not found in room.' });
    }

    io.to(roomId).emit('chat:message', message);
    return sendAck(ack, { ok: true, message });
  });

  socket.on('reaction:send', (payload, ack) => {
    const roomId = socket.data.currentRoomId;
    if (!roomId) {
      return sendAck(ack, { ok: false, error: 'You must join a room before reacting.' });
    }

    const emoji = typeof payload?.emoji === 'string' ? payload.emoji.trim() : '';
    if (!ALLOWED_REACTIONS.has(emoji)) {
      return sendAck(ack, {
        ok: false,
        error: 'Unsupported reaction emoji.',
      });
    }

    const participant = roomManager.getParticipant(roomId, socket.id);
    if (!participant) {
      return sendAck(ack, { ok: false, error: 'Participant not found in room.' });
    }

    const reaction = {
      id: crypto.randomUUID(),
      socketId: socket.id,
      senderName: participant.name,
      emoji,
      timestamp: new Date().toISOString(),
    };

    io.to(roomId).emit('reaction:received', reaction);
    return sendAck(ack, { ok: true, reaction });
  });

  socket.on('hand:toggle', (payload, ack) => {
    const roomId = socket.data.currentRoomId;
    if (!roomId) {
      return sendAck(ack, { ok: false, error: 'You must join a room first.' });
    }

    if (payload !== undefined && payload !== null && typeof payload !== 'object') {
      return sendAck(ack, { ok: false, error: 'Invalid hand toggle payload.' });
    }

    const updated = roomManager.setParticipantHandRaised({
      roomId,
      socketId: socket.id,
      raised: typeof payload?.raised === 'boolean' ? payload.raised : undefined,
    });

    if (!updated) {
      return sendAck(ack, { ok: false, error: 'Participant not found in room.' });
    }

    io.to(roomId).emit('room:participant-updated', {
      socketId: socket.id,
      handRaised: updated.handRaised,
    });

    return sendAck(ack, { ok: true, handRaised: updated.handRaised });
  });
}
