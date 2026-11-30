import { useCallback, useEffect, useRef, useState } from 'react';
import { Device } from 'mediasoup-client';
import { acquireLocalMedia } from '../utils/mediaDevices.js';

function emitAck(socket, event, payload = {}) {
  return new Promise((resolve, reject) => {
    socket.emit(event, payload, (ack) => {
      if (!ack?.ok) {
        reject(new Error(ack?.error || `${event} failed`));
        return;
      }
      resolve(ack);
    });
  });
}

/**
 * Manage mediasoup-client Device, send/recv WebRtcTransports, producers, and consumers
 * so up to 10 participants stream smoothly through the server SFU.
 */
export function useMediasoupCall({
  socket,
  localStream,
  joined,
  onMediaError,
}) {
  const deviceRef = useRef(null);
  const sendTransportRef = useRef(null);
  const recvTransportRef = useRef(null);
  const producersRef = useRef(new Map()); // key: 'mic' | 'webcam' -> Producer
  const consumersRef = useRef(new Map()); // key: consumer.id -> { consumer, socketId }
  const streamsBySocketRef = useRef(new Map()); // key: socketId -> MediaStream
  const localStreamRef = useRef(localStream);
  const socketRef = useRef(socket);

  const [remoteStreams, setRemoteStreams] = useState({});

  useEffect(() => {
    localStreamRef.current = localStream;
  }, [localStream]);

  useEffect(() => {
    socketRef.current = socket;
  }, [socket]);

  const syncRemoteStreamState = useCallback((peerSocketId) => {
    const stream = streamsBySocketRef.current.get(peerSocketId);
    setRemoteStreams((prev) => {
      const next = { ...prev };
      if (!stream || stream.getTracks().length === 0) {
        delete next[peerSocketId];
      } else {
        next[peerSocketId] = new MediaStream(stream.getTracks());
      }
      return next;
    });
  }, []);

  const removePeerStreams = useCallback((peerSocketId) => {
    for (const [consumerId, entry] of Array.from(consumersRef.current.entries())) {
      if (entry.socketId === peerSocketId) {
        entry.consumer.close();
        consumersRef.current.delete(consumerId);
      }
    }
    streamsBySocketRef.current.delete(peerSocketId);
    setRemoteStreams((prev) => {
      const next = { ...prev };
      delete next[peerSocketId];
      return next;
    });
  }, []);

  const consumeProducer = useCallback(
    async ({ producerId, socketId: producerSocketId }) => {
      const activeSocket = socketRef.current;
      const device = deviceRef.current;
      const recvTransport = recvTransportRef.current;

      if (!activeSocket || !device || !recvTransport) {
        return;
      }

      // Avoid consuming duplicate producer IDs.
      for (const entry of consumersRef.current.values()) {
        if (entry.consumer.producerId === producerId) {
          return;
        }
      }

      try {
        const { params } = await emitAck(activeSocket, 'sfu:consume', {
          transportId: recvTransport.id,
          producerId,
          rtpCapabilities: device.rtpCapabilities,
        });

        const consumer = await recvTransport.consume({
          id: params.id,
          producerId: params.producerId,
          kind: params.kind,
          rtpParameters: params.rtpParameters,
          appData: params.appData || {},
        });

        const ownerSocketId = params.producerSocketId || producerSocketId;
        consumersRef.current.set(consumer.id, { consumer, socketId: ownerSocketId });

        let peerStream = streamsBySocketRef.current.get(ownerSocketId);
        if (!peerStream) {
          peerStream = new MediaStream();
          streamsBySocketRef.current.set(ownerSocketId, peerStream);
        }

        // Replace any stale track of the same kind/source before adding.
        for (const existingTrack of peerStream.getTracks()) {
          if (existingTrack.kind === consumer.track.kind) {
            peerStream.removeTrack(existingTrack);
          }
        }
        peerStream.addTrack(consumer.track);
        syncRemoteStreamState(ownerSocketId);

        consumer.on('transportclose', () => {
          consumersRef.current.delete(consumer.id);
        });

        await emitAck(activeSocket, 'sfu:resume-consumer', {
          consumerId: consumer.id,
        });
      } catch (err) {
        console.error('[mediasoup] consume error:', err);
      }
    },
    [syncRemoteStreamState]
  );

  useEffect(() => {
    if (!socket || !joined) {
      return undefined;
    }

    let cancelled = false;

    async function setupMediasoupSession() {
      try {
        const { rtpCapabilities } = await emitAck(
          socket,
          'sfu:get-router-rtp-capabilities'
        );
        if (cancelled) return;

        const device = new Device();
        await device.load({ routerRtpCapabilities: rtpCapabilities });
        if (cancelled) return;
        deviceRef.current = device;

        // 1. Create Receive Transport
        const { params: recvParams } = await emitAck(socket, 'sfu:create-transport', {
          direction: 'recv',
        });
        if (cancelled) return;

        const recvTransport = device.createRecvTransport({
          ...recvParams,
          iceServers: recvParams.iceServers || [],
        });

        recvTransport.on('connect', ({ dtlsParameters }, callback, errback) => {
          emitAck(socket, 'sfu:connect-transport', {
            transportId: recvTransport.id,
            dtlsParameters,
          })
            .then(() => callback())
            .catch(errback);
        });

        recvTransportRef.current = recvTransport;

        // 2. Create Send Transport
        const { params: sendParams } = await emitAck(socket, 'sfu:create-transport', {
          direction: 'send',
        });
        if (cancelled) return;

        const sendTransport = device.createSendTransport({
          ...sendParams,
          iceServers: sendParams.iceServers || [],
        });

        sendTransport.on('connect', ({ dtlsParameters }, callback, errback) => {
          emitAck(socket, 'sfu:connect-transport', {
            transportId: sendTransport.id,
            dtlsParameters,
          })
            .then(() => callback())
            .catch(errback);
        });

        sendTransport.on('produce', ({ kind, rtpParameters, appData }, callback, errback) => {
          emitAck(socket, 'sfu:produce', {
            transportId: sendTransport.id,
            kind,
            rtpParameters,
            appData,
          })
            .then(({ producerId }) => callback({ id: producerId }))
            .catch(errback);
        });

        sendTransportRef.current = sendTransport;

        // 3. Publish local microphone & camera tracks if present
        const stream = localStreamRef.current;
        if (stream) {
          const audioTrack = stream.getAudioTracks()[0];
          if (audioTrack && device.canProduce('audio')) {
            const audioProducer = await sendTransport.produce({
              track: audioTrack,
              appData: { source: 'mic' },
            });
            producersRef.current.set('mic', audioProducer);
          }

          const videoTrack = stream.getVideoTracks()[0];
          if (videoTrack && device.canProduce('video')) {
            const videoProducer = await sendTransport.produce({
              track: videoTrack,
              appData: { source: 'webcam' },
            });
            producersRef.current.set('webcam', videoProducer);
          }
        }

        // 4. Consume all existing remote producers already in the room
        const { producers } = await emitAck(socket, 'sfu:get-producers');
        if (cancelled) return;
        for (const producerInfo of producers) {
          await consumeProducer(producerInfo);
        }
      } catch (err) {
        if (!cancelled) {
          console.error('[mediasoup] session setup error:', err);
          onMediaError?.(err.message || 'Failed to initialize media transport.');
        }
      }
    }

    const handleNewProducer = (producerInfo) => {
      consumeProducer(producerInfo);
    };

    const handleProducerClosed = ({ producerId, socketId: ownerSocketId }) => {
      for (const [consumerId, entry] of Array.from(consumersRef.current.entries())) {
        if (entry.consumer.producerId === producerId) {
          const peerStream = streamsBySocketRef.current.get(entry.socketId);
          if (peerStream) {
            peerStream.removeTrack(entry.consumer.track);
            syncRemoteStreamState(entry.socketId);
          }
          entry.consumer.close();
          consumersRef.current.delete(consumerId);
        }
      }

      if (ownerSocketId && streamsBySocketRef.current.has(ownerSocketId)) {
        syncRemoteStreamState(ownerSocketId);
      }
    };

    socket.on('sfu:new-producer', handleNewProducer);
    socket.on('sfu:producer-closed', handleProducerClosed);

    setupMediasoupSession();

    return () => {
      cancelled = true;
      socket.off('sfu:new-producer', handleNewProducer);
      socket.off('sfu:producer-closed', handleProducerClosed);

      for (const consumer of consumersRef.current.values()) {
        consumer.consumer.close();
      }
      consumersRef.current.clear();

      for (const producer of producersRef.current.values()) {
        producer.close();
      }
      producersRef.current.clear();

      sendTransportRef.current?.close();
      sendTransportRef.current = null;
      recvTransportRef.current?.close();
      recvTransportRef.current = null;
      deviceRef.current = null;
      streamsBySocketRef.current.clear();
      setRemoteStreams({});
    };
  }, [socket, joined, consumeProducer, syncRemoteStreamState, onMediaError]);

  /**
   * Switch active camera or microphone device seamlessly via mediasoup Producer.replaceTrack.
   */
  const replaceLocalTrack = useCallback(async (kind, deviceId, enabled) => {
    const stream = localStreamRef.current;
    const sendTransport = sendTransportRef.current;
    const device = deviceRef.current;
    if (!stream) return;

    const { stream: nextStream } = await acquireLocalMedia({
      audioDeviceId: kind === 'audio' ? deviceId : '',
      videoDeviceId: kind === 'video' ? deviceId : '',
      audioMuted: kind === 'audio' ? !enabled : false,
      videoOff: kind === 'video' ? !enabled : false,
    });

    const newTrack =
      kind === 'audio' ? nextStream.getAudioTracks()[0] : nextStream.getVideoTracks()[0];

    for (const track of nextStream.getTracks()) {
      if (track !== newTrack) track.stop();
    }
    if (!newTrack) return;

    newTrack.enabled = enabled;

    const oldTracks =
      kind === 'audio' ? stream.getAudioTracks() : stream.getVideoTracks();
    for (const oldTrack of oldTracks) {
      stream.removeTrack(oldTrack);
      oldTrack.stop();
    }
    stream.addTrack(newTrack);

    const producerKey = kind === 'audio' ? 'mic' : 'webcam';
    const existingProducer = producersRef.current.get(producerKey);

    if (existingProducer && !existingProducer.closed) {
      await existingProducer.replaceTrack({ track: newTrack });
    } else if (sendTransport && device?.canProduce(kind)) {
      const producer = await sendTransport.produce({
        track: newTrack,
        appData: { source: producerKey },
      });
      producersRef.current.set(producerKey, producer);
    }
  }, []);

  return {
    remoteStreams,
    removePeerStreams,
    replaceLocalTrack,
  };
}
