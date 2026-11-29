import { env } from '../config/env.js';
import { mediasoupManager } from '../media/mediasoupManager.js';

function sendAck(ack, payload) {
  if (typeof ack === 'function') {
    ack(payload);
  }
}

function requireRoomMembership(socket) {
  const roomId = socket.data.currentRoomId;
  if (!roomId) {
    return { ok: false, error: 'You must join a room first.' };
  }
  return { ok: true, roomId };
}

/**
 * Register validated mediasoup SFU signaling events on an authenticated socket.
 */
export function registerSfuHandlers(io, socket) {
  socket.on('sfu:get-router-rtp-capabilities', async (_payload, ack) => {
    const check = requireRoomMembership(socket);
    if (!check.ok) {
      return sendAck(ack, { ok: false, error: check.error });
    }

    try {
      const rtpCapabilities = await mediasoupManager.getRouterRtpCapabilities(check.roomId);
      return sendAck(ack, {
        ok: true,
        rtpCapabilities,
        iceServers: env.iceServers,
      });
    } catch (err) {
      return sendAck(ack, { ok: false, error: err.message });
    }
  });

  socket.on('sfu:create-transport', async (payload, ack) => {
    const check = requireRoomMembership(socket);
    if (!check.ok) {
      return sendAck(ack, { ok: false, error: check.error });
    }

    const direction = payload?.direction;
    if (direction !== 'send' && direction !== 'recv') {
      return sendAck(ack, { ok: false, error: 'Transport direction must be "send" or "recv".' });
    }

    try {
      const params = await mediasoupManager.createWebRtcTransport({
        roomId: check.roomId,
        socketId: socket.id,
        direction,
      });
      return sendAck(ack, {
        ok: true,
        params: {
          ...params,
          iceServers: env.iceServers,
        },
      });
    } catch (err) {
      return sendAck(ack, { ok: false, error: err.message });
    }
  });

  socket.on('sfu:connect-transport', async (payload, ack) => {
    const check = requireRoomMembership(socket);
    if (!check.ok) {
      return sendAck(ack, { ok: false, error: check.error });
    }

    if (
      !payload ||
      typeof payload.transportId !== 'string' ||
      !payload.dtlsParameters ||
      typeof payload.dtlsParameters !== 'object'
    ) {
      return sendAck(ack, { ok: false, error: 'Invalid connect-transport payload.' });
    }

    try {
      await mediasoupManager.connectTransport({
        roomId: check.roomId,
        socketId: socket.id,
        transportId: payload.transportId,
        dtlsParameters: payload.dtlsParameters,
      });
      return sendAck(ack, { ok: true });
    } catch (err) {
      return sendAck(ack, { ok: false, error: err.message });
    }
  });

  socket.on('sfu:produce', async (payload, ack) => {
    const check = requireRoomMembership(socket);
    if (!check.ok) {
      return sendAck(ack, { ok: false, error: check.error });
    }

    if (
      !payload ||
      typeof payload.transportId !== 'string' ||
      (payload.kind !== 'audio' && payload.kind !== 'video') ||
      !payload.rtpParameters ||
      typeof payload.rtpParameters !== 'object'
    ) {
      return sendAck(ack, { ok: false, error: 'Invalid produce payload.' });
    }

    const source =
      typeof payload.appData?.source === 'string'
        ? payload.appData.source
        : payload.kind === 'audio'
          ? 'mic'
          : 'webcam';

    try {
      const producer = await mediasoupManager.produce({
        roomId: check.roomId,
        socketId: socket.id,
        transportId: payload.transportId,
        kind: payload.kind,
        rtpParameters: payload.rtpParameters,
        appData: { source },
      });

      socket.to(check.roomId).emit('sfu:new-producer', {
        producerId: producer.id,
        socketId: socket.id,
        kind: producer.kind,
        appData: producer.appData,
      });

      return sendAck(ack, { ok: true, producerId: producer.id });
    } catch (err) {
      return sendAck(ack, { ok: false, error: err.message });
    }
  });

  socket.on('sfu:close-producer', (payload, ack) => {
    const check = requireRoomMembership(socket);
    if (!check.ok) {
      return sendAck(ack, { ok: false, error: check.error });
    }

    const producerId = typeof payload?.producerId === 'string' ? payload.producerId : '';
    if (!producerId) {
      return sendAck(ack, { ok: false, error: 'producerId is required.' });
    }

    const closed = mediasoupManager.closeProducer({
      roomId: check.roomId,
      socketId: socket.id,
      producerId,
    });

    if (closed) {
      socket.to(check.roomId).emit('sfu:producer-closed', {
        producerId,
        socketId: socket.id,
      });
    }

    return sendAck(ack, { ok: closed });
  });

  socket.on('sfu:get-producers', (_payload, ack) => {
    const check = requireRoomMembership(socket);
    if (!check.ok) {
      return sendAck(ack, { ok: false, error: check.error });
    }

    const producers = mediasoupManager.getRoomProducers(check.roomId, socket.id);
    return sendAck(ack, { ok: true, producers });
  });

  socket.on('sfu:consume', async (payload, ack) => {
    const check = requireRoomMembership(socket);
    if (!check.ok) {
      return sendAck(ack, { ok: false, error: check.error });
    }

    if (
      !payload ||
      typeof payload.transportId !== 'string' ||
      typeof payload.producerId !== 'string' ||
      !payload.rtpCapabilities ||
      typeof payload.rtpCapabilities !== 'object'
    ) {
      return sendAck(ack, { ok: false, error: 'Invalid consume payload.' });
    }

    try {
      const params = await mediasoupManager.consume({
        roomId: check.roomId,
        socketId: socket.id,
        transportId: payload.transportId,
        producerId: payload.producerId,
        rtpCapabilities: payload.rtpCapabilities,
      });
      return sendAck(ack, { ok: true, params });
    } catch (err) {
      return sendAck(ack, { ok: false, error: err.message });
    }
  });

  socket.on('sfu:resume-consumer', async (payload, ack) => {
    const check = requireRoomMembership(socket);
    if (!check.ok) {
      return sendAck(ack, { ok: false, error: check.error });
    }

    const consumerId = typeof payload?.consumerId === 'string' ? payload.consumerId : '';
    if (!consumerId) {
      return sendAck(ack, { ok: false, error: 'consumerId is required.' });
    }

    try {
      await mediasoupManager.resumeConsumer({
        roomId: check.roomId,
        socketId: socket.id,
        consumerId,
      });
      return sendAck(ack, { ok: true });
    } catch (err) {
      return sendAck(ack, { ok: false, error: err.message });
    }
  });
}
