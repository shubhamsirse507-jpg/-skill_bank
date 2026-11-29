import { useCallback, useEffect, useRef, useState } from 'react';
import { acquireLocalMedia } from '../utils/mediaDevices.js';

/**
 * Manage peer-to-peer RTCPeerConnections over Socket.IO signaling for Phase 2.
 * Uses polite/impolite negotiation based on socket ID ordering to prevent offer glare.
 */
export function usePeerCall({
  socket,
  selfSocketId,
  iceServers,
  localStream,
  joined,
}) {
  const peersRef = useRef(new Map());
  const localStreamRef = useRef(localStream);
  const iceServersRef = useRef(iceServers);

  const [remoteStreams, setRemoteStreams] = useState({});

  useEffect(() => {
    localStreamRef.current = localStream;
  }, [localStream]);

  useEffect(() => {
    iceServersRef.current = iceServers;
  }, [iceServers]);

  const closePeer = useCallback((peerSocketId) => {
    const entry = peersRef.current.get(peerSocketId);
    if (!entry) return;

    entry.pc.onicecandidate = null;
    entry.pc.ontrack = null;
    entry.pc.onnegotiationneeded = null;
    entry.pc.oniceconnectionstatechange = null;
    entry.pc.close();
    peersRef.current.delete(peerSocketId);

    setRemoteStreams((prev) => {
      const next = { ...prev };
      delete next[peerSocketId];
      return next;
    });
  }, []);

  const ensurePeerConnection = useCallback(
    (peerSocketId) => {
      if (!socket || !selfSocketId || !peerSocketId || peerSocketId === selfSocketId) {
        return null;
      }

      const existing = peersRef.current.get(peerSocketId);
      if (existing) {
        return existing;
      }

      const pc = new RTCPeerConnection({
        iceServers:
          Array.isArray(iceServersRef.current) && iceServersRef.current.length > 0
            ? iceServersRef.current
            : [{ urls: 'stun:stun.l.google.com:19302' }],
      });

      const remoteStream = new MediaStream();
      const entry = {
        pc,
        remoteStream,
        makingOffer: false,
        ignoreOffer: false,
        polite: selfSocketId < peerSocketId,
        pendingCandidates: [],
      };

      peersRef.current.set(peerSocketId, entry);

      // Attach any existing local audio/video tracks.
      const stream = localStreamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      }

      pc.ontrack = (event) => {
        const track = event.track;
        if (!remoteStream.getTracks().some((t) => t.id === track.id)) {
          remoteStream.addTrack(track);
        }

        track.onended = () => {
          remoteStream.removeTrack(track);
          setRemoteStreams((prev) => ({
            ...prev,
            [peerSocketId]: new MediaStream(remoteStream.getTracks()),
          }));
        };

        setRemoteStreams((prev) => ({
          ...prev,
          [peerSocketId]: new MediaStream(remoteStream.getTracks()),
        }));
      };

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          socket.emit('webrtc:ice-candidate', {
            targetSocketId: peerSocketId,
            candidate: event.candidate.toJSON(),
          });
        }
      };

      pc.onnegotiationneeded = async () => {
        if (pc.signalingState !== 'stable') {
          return;
        }
        try {
          entry.makingOffer = true;
          await pc.setLocalDescription();
          socket.emit('webrtc:offer', {
            targetSocketId: peerSocketId,
            sdp: pc.localDescription,
          });
        } catch (err) {
          console.error('[WebRTC] negotiation error:', err);
        } finally {
          entry.makingOffer = false;
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'failed') {
          pc.restartIce();
        }
      };

      return entry;
    },
    [socket, selfSocketId]
  );

  const connectToPeer = useCallback(
    async (peerSocketId) => {
      const entry = ensurePeerConnection(peerSocketId);
      if (!entry) return;

      // Trigger initial offer explicitly if there are no local tracks (receive-only joiner).
      if (
        (!localStreamRef.current || localStreamRef.current.getTracks().length === 0) &&
        entry.pc.signalingState === 'stable' &&
        !entry.pc.remoteDescription
      ) {
        try {
          entry.makingOffer = true;
          entry.pc.addTransceiver('audio', { direction: 'recvonly' });
          entry.pc.addTransceiver('video', { direction: 'recvonly' });
          await entry.pc.setLocalDescription();
          socket.emit('webrtc:offer', {
            targetSocketId: peerSocketId,
            sdp: entry.pc.localDescription,
          });
        } catch (err) {
          console.error('[WebRTC] recvonly offer error:', err);
        } finally {
          entry.makingOffer = false;
        }
      }
    },
    [ensurePeerConnection, socket]
  );

  useEffect(() => {
    if (!socket || !joined) {
      return undefined;
    }

    const handleOffer = async ({ fromSocketId, sdp }) => {
      const entry = ensurePeerConnection(fromSocketId);
      if (!entry || !sdp) return;

      const { pc } = entry;
      const offerCollision =
        entry.makingOffer || pc.signalingState !== 'stable';
      entry.ignoreOffer = !entry.polite && offerCollision;
      if (entry.ignoreOffer) {
        return;
      }

      try {
        await pc.setRemoteDescription(sdp);
        while (entry.pendingCandidates.length > 0) {
          const candidate = entry.pendingCandidates.shift();
          await pc.addIceCandidate(candidate);
        }

        await pc.setLocalDescription();
        socket.emit('webrtc:answer', {
          targetSocketId: fromSocketId,
          sdp: pc.localDescription,
        });
      } catch (err) {
        console.error('[WebRTC] handleOffer error:', err);
      }
    };

    const handleAnswer = async ({ fromSocketId, sdp }) => {
      const entry = peersRef.current.get(fromSocketId);
      if (!entry || !sdp) return;

      try {
        await entry.pc.setRemoteDescription(sdp);
        while (entry.pendingCandidates.length > 0) {
          const candidate = entry.pendingCandidates.shift();
          await entry.pc.addIceCandidate(candidate);
        }
      } catch (err) {
        console.error('[WebRTC] handleAnswer error:', err);
      }
    };

    const handleIceCandidate = async ({ fromSocketId, candidate }) => {
      const entry = ensurePeerConnection(fromSocketId);
      if (!entry || !candidate) return;

      try {
        if (!entry.pc.remoteDescription) {
          entry.pendingCandidates.push(candidate);
          return;
        }
        await entry.pc.addIceCandidate(candidate);
      } catch (err) {
        if (!entry.ignoreOffer) {
          console.error('[WebRTC] addIceCandidate error:', err);
        }
      }
    };

    socket.on('webrtc:offer', handleOffer);
    socket.on('webrtc:answer', handleAnswer);
    socket.on('webrtc:ice-candidate', handleIceCandidate);

    return () => {
      socket.off('webrtc:offer', handleOffer);
      socket.off('webrtc:answer', handleAnswer);
      socket.off('webrtc:ice-candidate', handleIceCandidate);
    };
  }, [socket, joined, ensurePeerConnection]);

  // Clean up all peer connections on unmount.
  useEffect(() => {
    const peersMap = peersRef.current;
    return () => {
      for (const peerId of Array.from(peersMap.keys())) {
        const entry = peersMap.get(peerId);
        entry?.pc?.close();
      }
      peersMap.clear();
    };
  }, []);

  /**
   * Switch active camera or microphone without dropping active peer connections.
   */
  const replaceLocalTrack = useCallback(async (kind, deviceId, enabled) => {
    const stream = localStreamRef.current;
    if (!stream) return;

    const { stream: nextStream } = await acquireLocalMedia({
      audioDeviceId: kind === 'audio' ? deviceId : '',
      videoDeviceId: kind === 'video' ? deviceId : '',
      audioMuted: kind === 'audio' ? !enabled : false,
      videoOff: kind === 'video' ? !enabled : false,
    });

    const newTrack =
      kind === 'audio' ? nextStream.getAudioTracks()[0] : nextStream.getVideoTracks()[0];

    // Stop the unused opposite track from nextStream.
    for (const track of nextStream.getTracks()) {
      if (track !== newTrack) {
        track.stop();
      }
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

    for (const entry of peersRef.current.values()) {
      const sender = entry.pc.getSenders().find((s) => s.track?.kind === kind);
      if (sender) {
        await sender.replaceTrack(newTrack);
      } else {
        entry.pc.addTrack(newTrack, stream);
      }
    }
  }, []);

  return {
    remoteStreams,
    connectToPeer,
    closePeer,
    replaceLocalTrack,
  };
}
