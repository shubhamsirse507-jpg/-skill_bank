import { mediasoupManager } from '../media/mediasoupManager.js';
import { roomManager } from '../rooms/roomManager.js';

function sendAck(ack, payload) {
  if (typeof ack === 'function') {
    ack(payload);
  }
}

function validateSignalTarget(socket, payload) {
  const roomId = socket.data.currentRoomId;
  if (!roomId) {
    return { ok: false, error: 'You must join a room before sending WebRTC signals.' };
  }
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Signal payload must be an object.' };
  }

  const targetSocketId = typeof payload.targetSocketId === 'string' ? payload.targetSocketId.trim() : '';
  if (!targetSocketId || targetSocketId === socket.id) {
    return { ok: false, error: 'Invalid targetSocketId.' };
  }

  if (!roomManager.areInSameRoom(roomId, socket.id, targetSocketId)) {
    return { ok: false, error: 'Target participant is not in the same room.' };
  }

  return { ok: true, roomId, targetSocketId };
}

function isValidSessionDescription(sdp, expectedType) {
  return (
    sdp &&
    typeof sdp === 'object' &&
    sdp.type === expectedType &&
    typeof sdp.sdp === 'string' &&
    sdp.sdp.length > 0 &&
    sdp.sdp.length < 65536
  );
}

/**
 * Register validated WebRTC signaling & media state sync handlers on a socket.
 */
export function registerWebrtcHandlers(io, socket) {
  socket.on('webrtc:offer', (payload, ack) => {
    const check = validateSignalTarget(socket, payload);
    if (!check.ok) {
      return sendAck(ack, { ok: false, error: check.error });
    }

    if (!isValidSessionDescription(payload.sdp, 'offer')) {
      return sendAck(ack, { ok: false, error: 'Invalid SDP offer payload.' });
    }

    io.to(check.targetSocketId).emit('webrtc:offer', {
      fromSocketId: socket.id,
      sdp: payload.sdp,
    });
    return sendAck(ack, { ok: true });
  });

  socket.on('webrtc:answer', (payload, ack) => {
    const check = validateSignalTarget(socket, payload);
    if (!check.ok) {
      return sendAck(ack, { ok: false, error: check.error });
    }

    if (!isValidSessionDescription(payload.sdp, 'answer')) {
      return sendAck(ack, { ok: false, error: 'Invalid SDP answer payload.' });
    }

    io.to(check.targetSocketId).emit('webrtc:answer', {
      fromSocketId: socket.id,
      sdp: payload.sdp,
    });
    return sendAck(ack, { ok: true });
  });

  socket.on('webrtc:ice-candidate', (payload, ack) => {
    const check = validateSignalTarget(socket, payload);
    if (!check.ok) {
      return sendAck(ack, { ok: false, error: check.error });
    }

    const candidate = payload.candidate;
    if (
      !candidate ||
      typeof candidate !== 'object' ||
      typeof candidate.candidate !== 'string' ||
      candidate.candidate.length > 4096
    ) {
      return sendAck(ack, { ok: false, error: 'Invalid ICE candidate payload.' });
    }

    io.to(check.targetSocketId).emit('webrtc:ice-candidate', {
      fromSocketId: socket.id,
      candidate,
    });
    return sendAck(ack, { ok: true });
  });

  socket.on('media:state', async (payload, ack) => {
    const roomId = socket.data.currentRoomId;
    if (!roomId) {
      return sendAck(ack, { ok: false, error: 'Not currently in a room.' });
    }
    if (!payload || typeof payload !== 'object') {
      return sendAck(ack, { ok: false, error: 'Media state payload must be an object.' });
    }

    const audioMuted = typeof payload.audioMuted === 'boolean' ? payload.audioMuted : undefined;
    const videoOff = typeof payload.videoOff === 'boolean' ? payload.videoOff : undefined;

    const updated = roomManager.updateParticipantMediaState({
      roomId,
      socketId: socket.id,
      audioMuted,
      videoOff,
    });

    if (!updated) {
      return sendAck(ack, { ok: false, error: 'Participant not found in room.' });
    }

    if (typeof audioMuted === 'boolean') {
      await mediasoupManager.setPeerProducerPaused({
        roomId,
        socketId: socket.id,
        kind: 'audio',
        paused: audioMuted,
      });
    }
    if (typeof videoOff === 'boolean') {
      await mediasoupManager.setPeerProducerPaused({
        roomId,
        socketId: socket.id,
        kind: 'video',
        paused: videoOff,
        source: 'webcam',
      });
    }

    io.to(roomId).emit('room:participant-updated', {
      socketId: socket.id,
      audioMuted: updated.audioMuted,
      videoOff: updated.videoOff,
      role: updated.role,
      handRaised: updated.handRaised,
    });

    return sendAck(ack, { ok: true, participant: updated });
  });
}
