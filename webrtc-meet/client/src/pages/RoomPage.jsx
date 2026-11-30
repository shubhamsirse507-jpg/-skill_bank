import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Clock,
  Copy,
  Hand,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  SlidersHorizontal,
  Smile,
  Users,
  Video,
  VideoOff,
  Wifi,
  X,
} from 'lucide-react';
import { SOCKET_URL } from '../api/client.js';
import PreJoinScreen from '../components/PreJoinScreen.jsx';
import SidePanel from '../components/SidePanel.jsx';
import VideoTile from '../components/VideoTile.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useMediasoupCall } from '../hooks/useMediasoupCall.js';
import { listMediaDevices } from '../utils/mediaDevices.js';

const QUICK_REACTIONS = ['👍', '❤️', '😂', '👏', '🎉'];

export default function RoomPage() {
  const { roomId } = useParams();
  const navigate = useNavigate();
  const { token, user } = useAuth();

  const socketRef = useRef(null);
  const localStreamRef = useRef(null);
  const sideTabRef = useRef(null);

  const [preJoinConfig, setPreJoinConfig] = useState(null);
  const [socketInstance, setSocketInstance] = useState(null);
  const [status, setStatus] = useState('prejoin'); // prejoin | connecting | waiting | joined | rejected
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [roomInfo, setRoomInfo] = useState(null);
  const [participants, setParticipants] = useState([]);
  const [waitingList, setWaitingList] = useState([]);
  const [selfSocketId, setSelfSocketId] = useState('');
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoOff, setVideoOff] = useState(false);
  const [handRaised, setHandRaised] = useState(false);

  const [messages, setMessages] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [sideTab, setSideTab] = useState(null);
  const [showReactions, setShowReactions] = useState(false);
  const [reactionsBySocket, setReactionsBySocket] = useState({});

  const [showDevices, setShowDevices] = useState(false);
  const [deviceLists, setDeviceLists] = useState({ cameras: [], microphones: [], speakers: [] });
  const [selectedDevices, setSelectedDevices] = useState({
    audioDeviceId: '',
    videoDeviceId: '',
    speakerDeviceId: '',
  });
  const [copied, setCopied] = useState(false);

  const shareUrl = `${window.location.origin}/room/${roomId}`;

  const selfParticipant = participants.find((p) => p.socketId === selfSocketId);
  const selfRole = selfParticipant?.role || 'participant';

  useEffect(() => {
    sideTabRef.current = sideTab;
    if (sideTab === 'chat') {
      setUnreadCount(0);
    }
  }, [sideTab]);

  function showNotice(text) {
    setNotice(text);
    window.setTimeout(() => {
      setNotice((current) => (current === text ? '' : current));
    }, 3500);
  }

  const {
    remoteStreams,
    removePeerStreams,
    replaceLocalTrack,
  } = useMediasoupCall({
    socket: socketInstance,
    localStream: preJoinConfig?.stream || null,
    joined: status === 'joined',
    onMediaError: (msg) => setError(msg),
  });

  function stopLocalStream() {
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        track.stop();
      }
      localStreamRef.current = null;
    }
  }

  useEffect(() => {
    if (!preJoinConfig || !token || !roomId) {
      return undefined;
    }

    localStreamRef.current = preJoinConfig.stream;
    setAudioMuted(preJoinConfig.audioMuted);
    setVideoOff(preJoinConfig.videoOff);
    setSelectedDevices(preJoinConfig.selectedDevices);
    setStatus('connecting');
    setError('');
    setNotice('');

    listMediaDevices().then(setDeviceLists);

    const socket = io(SOCKET_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;
    setSocketInstance(socket);

    function applyJoinedState(payload) {
      const myId = payload.self?.socketId || socket.id;
      setRoomInfo({
        id: payload.room.id,
        title: payload.room.title,
        maxParticipants: payload.room.maxParticipants,
        isLocked: Boolean(payload.room.isLocked),
        waitingRoomEnabled: Boolean(payload.room.waitingRoomEnabled),
      });
      setParticipants(payload.room.participants || []);
      setMessages(payload.room.messages || []);
      setWaitingList(payload.waitingList || []);
      setSelfSocketId(myId);
      setHandRaised(Boolean(payload.self?.handRaised));
      setStatus('joined');
    }

    socket.on('connect', () => {
      socket.emit(
        'room:join',
        {
          roomId,
          displayName: preJoinConfig.displayName,
          audioMuted: preJoinConfig.audioMuted,
          videoOff: preJoinConfig.videoOff,
        },
        (ack) => {
          if (!ack?.ok) {
            setStatus('rejected');
            setError(ack?.error || 'Unable to join room.');
            stopLocalStream();
            socket.disconnect();
            return;
          }

          if (ack.status === 'waiting') {
            setRoomInfo({
              id: ack.room.id,
              title: ack.room.title,
              maxParticipants: ack.room.maxParticipants,
              isLocked: false,
              waitingRoomEnabled: true,
            });
            setStatus('waiting');
            return;
          }

          applyJoinedState(ack);
        }
      );
    });

    socket.on('connect_error', (err) => {
      setStatus('rejected');
      setError(err.message || 'Socket connection failed.');
    });

    socket.on('room:waiting-admitted', (payload) => {
      applyJoinedState(payload);
    });

    socket.on('room:waiting-denied', ({ reason }) => {
      setStatus('rejected');
      setError(reason || 'Your request to join was declined by the host.');
      stopLocalStream();
      socket.disconnect();
    });

    socket.on('room:waiting-updated', ({ waitingList: nextList }) => {
      setWaitingList(nextList || []);
    });

    socket.on('room:settings-updated', ({ isLocked, waitingRoomEnabled }) => {
      setRoomInfo((prev) =>
        prev
          ? {
              ...prev,
              isLocked: typeof isLocked === 'boolean' ? isLocked : prev.isLocked,
              waitingRoomEnabled:
                typeof waitingRoomEnabled === 'boolean'
                  ? waitingRoomEnabled
                  : prev.waitingRoomEnabled,
            }
          : prev
      );
    });

    socket.on('room:participant-joined', ({ participant }) => {
      if (!participant) return;
      setParticipants((prev) => {
        if (prev.some((p) => p.socketId === participant.socketId)) {
          return prev;
        }
        return [...prev, participant];
      });
    });

    socket.on('room:participant-updated', ({ socketId, audioMuted: muted, videoOff: camOff, role, handRaised: raised }) => {
      setParticipants((prev) =>
        prev.map((p) =>
          p.socketId === socketId
            ? {
                ...p,
                audioMuted: typeof muted === 'boolean' ? muted : p.audioMuted,
                videoOff: typeof camOff === 'boolean' ? camOff : p.videoOff,
                role: role || p.role,
                handRaised: typeof raised === 'boolean' ? raised : p.handRaised,
              }
            : p
        )
      );
      if (socketId === socket.id) {
        if (typeof muted === 'boolean') setAudioMuted(muted);
        if (typeof camOff === 'boolean') setVideoOff(camOff);
        if (typeof raised === 'boolean') setHandRaised(raised);
      }
    });

    socket.on('host:force-mute', ({ byName }) => {
      setAudioMuted(true);
      if (localStreamRef.current) {
        for (const track of localStreamRef.current.getAudioTracks()) {
          track.enabled = false;
        }
      }
      showNotice(`${byName || 'Host'} muted your microphone.`);
    });

    socket.on('host:force-camera-off', ({ byName }) => {
      setVideoOff(true);
      if (localStreamRef.current) {
        for (const track of localStreamRef.current.getVideoTracks()) {
          track.enabled = false;
        }
      }
      showNotice(`${byName || 'Host'} turned off your camera.`);
    });

    socket.on('host:kicked', ({ reason }) => {
      setStatus('rejected');
      setError(reason || 'You were removed from the meeting.');
      stopLocalStream();
      socket.disconnect();
    });

    socket.on('room:meeting-ended', ({ reason }) => {
      setStatus('rejected');
      setError(reason || 'The host ended the meeting.');
      stopLocalStream();
      socket.disconnect();
    });

    socket.on('room:participant-left', ({ socketId }) => {
      removePeerStreams(socketId);
      setParticipants((prev) => prev.filter((p) => p.socketId !== socketId));
    });

    socket.on('room:host-changed', ({ newHostSocketId }) => {
      setParticipants((prev) =>
        prev.map((p) =>
          p.socketId === newHostSocketId ? { ...p, role: 'host' } : p
        )
      );
    });

    socket.on('chat:message', (message) => {
      if (!message) return;
      setMessages((prev) => [...prev, message]);
      if (sideTabRef.current !== 'chat' && message.senderSocketId !== socket.id) {
        setUnreadCount((prev) => prev + 1);
      }
    });

    socket.on('reaction:received', (reaction) => {
      if (!reaction?.socketId) return;
      setReactionsBySocket((prev) => ({
        ...prev,
        [reaction.socketId]: [...(prev[reaction.socketId] || []), reaction],
      }));

      window.setTimeout(() => {
        setReactionsBySocket((prev) => {
          const current = prev[reaction.socketId] || [];
          const filtered = current.filter((item) => item.id !== reaction.id);
          if (filtered.length === 0) {
            const next = { ...prev };
            delete next[reaction.socketId];
            return next;
          }
          return { ...prev, [reaction.socketId]: filtered };
        });
      }, 2400);
    });

    return () => {
      if (socket.connected) {
        socket.emit('room:leave');
      }
      socket.disconnect();
      socketRef.current = null;
      setSocketInstance(null);
      stopLocalStream();
    };
    // Run once when user submits PreJoinScreen for this room.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preJoinConfig, roomId, token]);

  function handleToggleMic() {
    const nextMuted = !audioMuted;
    setAudioMuted(nextMuted);

    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getAudioTracks()) {
        track.enabled = !nextMuted;
      }
    }

    setParticipants((prev) =>
      prev.map((p) => (p.socketId === selfSocketId ? { ...p, audioMuted: nextMuted } : p))
    );
    socketRef.current?.emit('media:state', { audioMuted: nextMuted });
  }

  function handleToggleCamera() {
    const nextOff = !videoOff;
    setVideoOff(nextOff);

    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getVideoTracks()) {
        track.enabled = !nextOff;
      }
    }

    setParticipants((prev) =>
      prev.map((p) => (p.socketId === selfSocketId ? { ...p, videoOff: nextOff } : p))
    );
    socketRef.current?.emit('media:state', { videoOff: nextOff });
  }

  function handleToggleHand() {
    const nextRaised = !handRaised;
    setHandRaised(nextRaised);
    setParticipants((prev) =>
      prev.map((p) => (p.socketId === selfSocketId ? { ...p, handRaised: nextRaised } : p))
    );
    socketRef.current?.emit('hand:toggle', { raised: nextRaised });
  }

  function handleSendMessage(text) {
    socketRef.current?.emit('chat:send', { text }, (ack) => {
      if (!ack?.ok && ack?.error) {
        setError(ack.error);
      }
    });
  }

  function handleSendReaction(emoji) {
    setShowReactions(false);
    socketRef.current?.emit('reaction:send', { emoji });
  }

  function emitHostAction(event, payload) {
    socketRef.current?.emit(event, payload, (ack) => {
      if (!ack?.ok && ack?.error) {
        showNotice(ack.error);
      }
    });
  }

  function toggleSideTab(tab) {
    setSideTab((prev) => (prev === tab ? null : tab));
  }

  async function handleSwitchDevice(kind, deviceId) {
    if (kind === 'mic') {
      setSelectedDevices((prev) => ({ ...prev, audioDeviceId: deviceId }));
      await replaceLocalTrack('audio', deviceId, !audioMuted);
    } else if (kind === 'cam') {
      setSelectedDevices((prev) => ({ ...prev, videoDeviceId: deviceId }));
      await replaceLocalTrack('video', deviceId, !videoOff);
    } else {
      setSelectedDevices((prev) => ({ ...prev, speakerDeviceId: deviceId }));
    }
  }

  async function handleCopyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Clipboard permission denied.');
    }
  }

  function handleLeave() {
    stopLocalStream();
    if (socketRef.current?.connected) {
      let navigated = false;
      const finishLeave = () => {
        if (navigated) return;
        navigated = true;
        socketRef.current?.disconnect();
        navigate('/');
      };
      const fallbackTimer = setTimeout(finishLeave, 300);
      socketRef.current.emit('room:leave', {}, () => {
        clearTimeout(fallbackTimer);
        finishLeave();
      });
      return;
    }
    navigate('/');
  }

  if (!preJoinConfig) {
    return (
      <PreJoinScreen
        roomId={roomId}
        token={token}
        defaultName={user?.name || 'Guest'}
        onBack={() => navigate('/')}
        onJoin={(config) => setPreJoinConfig(config)}
      />
    );
  }

  if (status === 'waiting') {
    return (
      <div className="center-screen">
        <div className="card auth-card stack" style={{ textAlign: 'center', alignItems: 'center' }}>
          <span className="brand-badge" style={{ width: 52, height: 52 }}>
            <Clock size={24} />
          </span>
          <h1 className="card-title">{roomInfo?.title || 'Waiting Room'}</h1>
          <p className="card-subtitle" style={{ marginBottom: 8 }}>
            Waiting for the host to approve your request to join <code>{roomId}</code>...
          </p>
          <button type="button" className="btn btn-secondary" onClick={handleLeave}>
            <ArrowLeft size={16} />
            <span>Leave Waiting Room</span>
          </button>
        </div>
      </div>
    );
  }

  if (status === 'rejected') {
    return (
      <div className="center-screen">
        <div className="card auth-card stack">
          <div className="alert alert-error">
            <AlertCircle size={20} style={{ flexShrink: 0 }} />
            <div>
              <strong>Meeting closed or access denied</strong>
              <div style={{ marginTop: 4 }}>{error}</div>
            </div>
          </div>

          <button type="button" className="btn btn-primary" onClick={() => navigate('/')}>
            <ArrowLeft size={17} />
            <span>Back to Lobby</span>
          </button>
        </div>
      </div>
    );
  }

  const gridCountClass =
    participants.length <= 1
      ? 'count-1'
      : participants.length === 2
        ? 'count-2'
        : 'count-many';

  const isModerator = selfRole === 'host' || selfRole === 'co-host';

  return (
    <div className="meeting-shell">
      <header className="topbar">
        <div className="row">
          <span className="brand-badge">
            <Video size={18} />
          </span>
          <div>
            <div style={{ fontWeight: 700 }}>
              {roomInfo?.title || 'Joining Meeting...'}
            </div>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              Room: <code>{roomId}</code>
            </div>
          </div>
        </div>

        <div className="row">
          {roomInfo?.isLocked && (
            <span className="badge badge-host">
              <Lock size={12} />
              <span>Locked</span>
            </span>
          )}

          <span className={`badge ${status === 'joined' ? 'badge-live' : ''}`}>
            <Wifi size={13} />
            <span>{status === 'joined' ? 'SFU Connected' : 'Connecting...'}</span>
          </span>

          <span className="badge">
            <Users size={13} />
            <span>
              {participants.length} / {roomInfo?.maxParticipants || 10}
            </span>
          </span>

          <button type="button" className="btn btn-secondary" onClick={handleCopyLink}>
            {copied ? <Check size={16} /> : <Copy size={16} />}
            <span>{copied ? 'Link Copied' : 'Copy Link'}</span>
          </button>
        </div>
      </header>

      <div className="meeting-workspace">
        <main className="meeting-stage">
          {(error || notice) && (
            <div
              className={`alert ${error ? 'alert-error' : 'alert-warn'}`}
              style={{ position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 15 }}
            >
              <AlertCircle size={18} />
              <span>{error || notice}</span>
            </div>
          )}

          <div className={`video-grid ${gridCountClass}`}>
            {participants.map((participant) => {
              const isSelf = participant.socketId === selfSocketId;
              const stream = isSelf
                ? localStreamRef.current
                : remoteStreams[participant.socketId];

              return (
                <VideoTile
                  key={participant.socketId}
                  participant={participant}
                  stream={stream}
                  isSelf={isSelf}
                  speakerDeviceId={selectedDevices.speakerDeviceId}
                  reactions={reactionsBySocket[participant.socketId] || []}
                />
              );
            })}
          </div>
        </main>

        {sideTab && (
          <SidePanel
            activeTab={sideTab}
            onTabChange={setSideTab}
            onClose={() => setSideTab(null)}
            messages={messages}
            onSendMessage={handleSendMessage}
            participants={participants}
            selfSocketId={selfSocketId}
            selfRole={selfRole}
            maxParticipants={roomInfo?.maxParticipants || 10}
            unreadCount={unreadCount}
            isLocked={Boolean(roomInfo?.isLocked)}
            waitingRoomEnabled={Boolean(roomInfo?.waitingRoomEnabled)}
            waitingList={waitingList}
            onMuteParticipant={(targetSocketId) =>
              emitHostAction('host:mute-participant', { targetSocketId })
            }
            onDisableCamera={(targetSocketId) =>
              emitHostAction('host:disable-camera', { targetSocketId })
            }
            onRemoveParticipant={(targetSocketId) =>
              emitHostAction('host:remove-participant', { targetSocketId })
            }
            onSetRole={(targetSocketId, role) =>
              emitHostAction('host:set-role', { targetSocketId, role })
            }
            onToggleLock={(locked) =>
              emitHostAction('host:toggle-lock', { locked })
            }
            onToggleWaitingRoom={(enabled) =>
              emitHostAction('host:toggle-waiting-room', { enabled })
            }
            onAdmitWaiting={(targetSocketId) =>
              emitHostAction('host:admit-waiting', { targetSocketId })
            }
            onDenyWaiting={(targetSocketId) =>
              emitHostAction('host:deny-waiting', { targetSocketId })
            }
            onEndMeeting={() => emitHostAction('host:end-meeting', {})}
          />
        )}
      </div>

      <footer className="call-dock">
        <button
          type="button"
          className={`dock-btn ${audioMuted ? 'off' : ''}`}
          onClick={handleToggleMic}
        >
          {audioMuted ? <MicOff size={18} /> : <Mic size={18} />}
          <span>{audioMuted ? 'Unmute' : 'Mute'}</span>
        </button>

        <button
          type="button"
          className={`dock-btn ${videoOff ? 'off' : ''}`}
          onClick={handleToggleCamera}
        >
          {videoOff ? <VideoOff size={18} /> : <Video size={18} />}
          <span>{videoOff ? 'Start Video' : 'Stop Video'}</span>
        </button>

        <button
          type="button"
          className={`dock-btn ${showReactions ? 'active' : ''}`}
          onClick={() => {
            setShowDevices(false);
            setShowReactions((prev) => !prev);
          }}
        >
          <Smile size={18} />
          <span>React</span>
        </button>

        <button
          type="button"
          className={`dock-btn ${handRaised ? 'hand-active' : ''}`}
          onClick={handleToggleHand}
        >
          <Hand size={18} />
          <span>{handRaised ? 'Lower Hand' : 'Raise Hand'}</span>
        </button>

        <button
          type="button"
          className={`dock-btn ${sideTab === 'chat' ? 'active' : ''}`}
          onClick={() => toggleSideTab('chat')}
        >
          <MessageSquare size={18} />
          <span>Chat</span>
          {unreadCount > 0 && sideTab !== 'chat' && (
            <span className="btn-unread-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>
          )}
        </button>

        <button
          type="button"
          className={`dock-btn ${sideTab === 'people' ? 'active' : ''}`}
          onClick={() => toggleSideTab('people')}
        >
          <Users size={18} />
          <span>People ({participants.length})</span>
          {isModerator && waitingList.length > 0 && (
            <span className="btn-unread-badge warn">{waitingList.length}</span>
          )}
        </button>

        <button
          type="button"
          className={`dock-btn ${showDevices ? 'active' : ''}`}
          onClick={async () => {
            setShowReactions(false);
            if (!showDevices) {
              setDeviceLists(await listMediaDevices());
            }
            setShowDevices((prev) => !prev);
          }}
        >
          <SlidersHorizontal size={18} />
          <span>Devices</span>
        </button>

        <button type="button" className="dock-btn leave" onClick={handleLeave}>
          <PhoneOff size={18} />
          <span>Leave</span>
        </button>

        {showReactions && (
          <div className="reactions-popover" role="menu" aria-label="Quick reactions">
            {QUICK_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="reaction-choice-btn"
                onClick={() => handleSendReaction(emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}

        {showDevices && (
          <div className="device-popover stack">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <strong>Audio & Video Devices</strong>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: '4px 8px' }}
                onClick={() => setShowDevices(false)}
              >
                <X size={15} />
              </button>
            </div>

            <div className="field">
              <label htmlFor="call-mic">Microphone</label>
              <select
                id="call-mic"
                className="input"
                value={selectedDevices.audioDeviceId}
                onChange={(e) => handleSwitchDevice('mic', e.target.value)}
              >
                {deviceLists.microphones.map((mic, idx) => (
                  <option key={mic.deviceId || idx} value={mic.deviceId}>
                    {mic.label || `Microphone ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="call-cam">Camera</label>
              <select
                id="call-cam"
                className="input"
                value={selectedDevices.videoDeviceId}
                onChange={(e) => handleSwitchDevice('cam', e.target.value)}
              >
                {deviceLists.cameras.map((cam, idx) => (
                  <option key={cam.deviceId || idx} value={cam.deviceId}>
                    {cam.label || `Camera ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="call-spk">Speaker</label>
              <select
                id="call-spk"
                className="input"
                value={selectedDevices.speakerDeviceId}
                onChange={(e) => handleSwitchDevice('speaker', e.target.value)}
              >
                {deviceLists.speakers.map((spk, idx) => (
                  <option key={spk.deviceId || idx} value={spk.deviceId}>
                    {spk.label || `Speaker ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </footer>
    </div>
  );
}
