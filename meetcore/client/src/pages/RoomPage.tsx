import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  Crown,
  PhoneOff,
  Power,
  Users,
  Video,
  Wifi,
} from 'lucide-react';
import { SOCKET_URL } from '../lib/api.js';
import { useAuthStore } from '../store/useAuthStore.js';

interface Participant {
  socketId: string;
  userId: string;
  name: string;
  role: 'host' | 'co-host' | 'participant';
  joinedAt: string;
}

interface RoomDetails {
  code: string;
  title: string;
  maxParticipants: number;
}

function getInitials(name: string): string {
  return (name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('');
}

export default function RoomPage() {
  const { roomCode } = useParams<{ roomCode: string }>();
  const navigate = useNavigate();
  const { token, user } = useAuthStore();

  const socketRef = useRef<Socket | null>(null);

  const [status, setStatus] = useState<'connecting' | 'joined' | 'rejected'>('connecting');
  const [error, setError] = useState('');
  const [roomInfo, setRoomInfo] = useState<RoomDetails | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [selfSocketId, setSelfSocketId] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);

  const shareUrl = `${window.location.origin}/room/${roomCode}`;

  useEffect(() => {
    if (!token || !roomCode) return undefined;

    setStatus('connecting');
    setError('');

    const socket = io(SOCKET_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      socket.emit('room:join', { roomCode }, (ack: any) => {
        if (!ack?.ok) {
          setStatus('rejected');
          setError(ack?.error || 'Unable to join meeting.');
          socket.disconnect();
          return;
        }

        setRoomInfo({
          code: ack.room.code,
          title: ack.room.title,
          maxParticipants: ack.room.maxParticipants,
        });
        setParticipants(ack.room.participants || []);
        setSelfSocketId(ack.self?.socketId || socket.id || '');
        setStatus('joined');
      });
    });

    socket.on('connect_error', (err) => {
      setStatus('rejected');
      setError(err.message || 'Socket connection failed.');
    });

    socket.on('room:participant-joined', ({ participant }: { participant: Participant }) => {
      if (!participant) return;
      setParticipants((prev) =>
        prev.some((p) => p.socketId === participant.socketId) ? prev : [...prev, participant]
      );
    });

    socket.on('room:participant-left', ({ socketId }: { socketId: string }) => {
      setParticipants((prev) => prev.filter((p) => p.socketId !== socketId));
    });

    socket.on('room:host-changed', ({ newHostSocketId }: { newHostSocketId: string }) => {
      setParticipants((prev) =>
        prev.map((p) => (p.socketId === newHostSocketId ? { ...p, role: 'host' } : p))
      );
    });

    socket.on('room:ended', ({ reason }: { reason?: string }) => {
      setStatus('rejected');
      setError(reason || 'The meeting was ended by the host.');
      socket.disconnect();
    });

    return () => {
      if (socket.connected) {
        socket.emit('room:leave');
      }
      socket.disconnect();
      socketRef.current = null;
    };
  }, [roomCode, token]);

  async function handleCopy() {
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function handleLeaveOnlyMe() {
    if (socketRef.current?.connected) {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        socketRef.current?.disconnect();
        navigate('/');
      };
      const timer = setTimeout(finish, 300);
      socketRef.current.emit('room:leave', {}, () => {
        clearTimeout(timer);
        finish();
      });
      return;
    }
    navigate('/');
  }

  function handleEndForAll() {
    setConfirmEndOpen(false);
    socketRef.current?.emit('room:end', { roomCode }, (ack: any) => {
      if (!ack?.ok && ack?.error) {
        setError(ack.error);
      }
    });
  }

  const selfParticipant = participants.find((p) => p.socketId === selfSocketId);
  const canEndForAll = selfParticipant?.role === 'host' || user?.role === 'admin';

  if (status === 'rejected') {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-slate-100 dark:bg-slate-950">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-xl">
          <div className="flex items-start gap-3 rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-500 dark:text-red-300">
            <AlertCircle size={20} className="shrink-0 mt-0.5" />
            <div>
              <div className="font-bold">Unable to stay in room</div>
              <div className="mt-1">{error}</div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => navigate('/')}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 px-4 py-2.5 text-sm font-semibold text-white"
          >
            <ArrowLeft size={16} />
            <span>Back to Lobby</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 py-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600/15 text-blue-500">
            <Video size={18} />
          </span>
          <div>
            <div className="font-bold">{roomInfo?.title || 'Joining meeting...'}</div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Room: <code>{roomCode}</code>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-500">
            <Wifi size={13} />
            <span>{status === 'joined' ? 'Connected' : 'Connecting...'}</span>
          </span>

          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 dark:border-slate-700 px-3 py-1 text-xs font-semibold">
            <Users size={13} />
            <span>
              {participants.length} /{' '}
              {roomInfo?.maxParticipants === 0 ? 'Unlimited' : roomInfo?.maxParticipants ?? 20}
            </span>
          </span>

          <button
            type="button"
            onClick={handleCopy}
            title="Copy invite link"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span>{copied ? 'Copied' : 'Copy Link'}</span>
          </button>

          <button
            type="button"
            onClick={handleLeaveOnlyMe}
            title="Leave meeting (only me)"
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 px-3 py-1.5 text-xs font-semibold text-white"
          >
            <PhoneOff size={14} />
            <span>Leave Meeting</span>
          </button>

          {canEndForAll && (
            <button
              type="button"
              onClick={() => setConfirmEndOpen(true)}
              title="End meeting for all participants"
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-500 px-3 py-1.5 text-xs font-semibold text-white"
            >
              <Power size={14} />
              <span>End for All</span>
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 py-8">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm">
          <h2 className="text-lg font-bold mb-1">Active Meeting Roster (Phase 1)</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mb-5">
            Signed in as <strong>{user?.name}</strong>. No time limit is enforced on this room. WebRTC video/audio connects in Phase 2–3.
          </p>

          <div className="grid sm:grid-cols-2 md:grid-cols-3 gap-4">
            {participants.map((p) => {
              const isSelf = p.socketId === selfSocketId;
              return (
                <div
                  key={p.socketId}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 flex flex-col justify-between gap-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-blue-600/20 text-blue-500 font-bold">
                      {getInitials(p.name)}
                    </span>
                    {p.role === 'host' && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/40 px-2.5 py-0.5 text-xs font-semibold text-amber-500">
                        <Crown size={12} /> Host
                      </span>
                    )}
                  </div>
                  <div>
                    <div className="font-semibold text-sm">
                      {p.name} {isSelf ? '(You)' : ''}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 capitalize">
                      {p.role}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </main>

      {confirmEndOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <h3 className="text-lg font-bold">End Meeting for Everyone?</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              All participants will be disconnected from the active session. Use <strong>Leave Meeting</strong> if you only want to exit yourself.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmEndOpen(false)}
                className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleEndForAll}
                className="rounded-xl bg-red-600 hover:bg-red-500 px-4 py-2 text-sm font-semibold text-white"
              >
                End for All
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
