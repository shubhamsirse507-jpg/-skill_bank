import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  Check,
  Copy,
  Link2,
  LogOut,
  Moon,
  Plus,
  Settings,
  Shield,
  Sun,
  Trash2,
  Users,
  Video,
} from 'lucide-react';
import { apiRequest } from '../lib/api.js';
import { useAuthStore } from '../store/useAuthStore.js';

interface RoomItem {
  id: string;
  code: string;
  title: string;
  maxParticipants: number;
  scheduledAt: string | null;
  participantCount: number;
  isFull: boolean;
  isClosed: boolean;
}

interface PlatformSettings {
  callingEnabled: boolean;
  defaultMaxParticipants: number;
  defaultMaxDurationMinutes: number;
}

function extractRoomCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  try {
    if (trimmed.includes('://')) {
      const url = new URL(trimmed);
      const parts = url.pathname.split('/').filter(Boolean);
      return (parts[parts.length - 1] || '').toLowerCase();
    }
  } catch {
    // Fall back to segment parsing.
  }
  const segments = trimmed.split('/').filter(Boolean);
  return (segments[segments.length - 1] || '').toLowerCase();
}

export default function LobbyPage() {
  const { user, token, logout, theme, toggleTheme } = useAuthStore();
  const navigate = useNavigate();

  const [rooms, setRooms] = useState<RoomItem[]>([]);
  const [settings, setSettings] = useState<PlatformSettings | null>(null);

  const [title, setTitle] = useState('');
  const [customLimit, setCustomLimit] = useState('20');
  const [scheduledAt, setScheduledAt] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [copiedCode, setCopiedCode] = useState('');

  const [joinInput, setJoinInput] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState('');

  const [adminMaxParticipants, setAdminMaxParticipants] = useState('20');
  const [adminCallingEnabled, setAdminCallingEnabled] = useState(true);
  const [adminSavedMsg, setAdminSavedMsg] = useState('');

  const loadLobbyData = useCallback(async () => {
    if (!token) return;
    try {
      const [roomsRes, settingsRes] = await Promise.all([
        apiRequest<{ rooms: RoomItem[] }>('/api/rooms/mine', { token }),
        apiRequest<{ settings: PlatformSettings }>('/api/rooms/settings', { token }),
      ]);
      setRooms(roomsRes.rooms);
      setSettings(settingsRes.settings);
      setCustomLimit(String(settingsRes.settings.defaultMaxParticipants));
      setAdminMaxParticipants(String(settingsRes.settings.defaultMaxParticipants));
      setAdminCallingEnabled(settingsRes.settings.callingEnabled);
    } catch {
      // Errors handled on explicit actions.
    }
  }, [token]);

  useEffect(() => {
    loadLobbyData();
  }, [loadLobbyData]);

  async function handleInstantStart() {
    setCreateError('');
    setCreating(true);
    try {
      const data = await apiRequest<{ room: RoomItem }>('/api/rooms', {
        method: 'POST',
        token,
        body: { title: 'Instant Meeting' },
      });
      navigate(`/room/${data.room.code}`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Could not start meeting.');
    } finally {
      setCreating(false);
    }
  }

  async function handleCreateScheduled(event: FormEvent) {
    event.preventDefault();
    setCreateError('');
    setCreating(true);

    const parsedLimit = Number.parseInt(customLimit, 10);
    try {
      const data = await apiRequest<{ room: RoomItem }>('/api/rooms', {
        method: 'POST',
        token,
        body: {
          title: title.trim() || 'Scheduled Meeting',
          maxParticipants: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
          scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : null,
        },
      });
      setTitle('');
      setScheduledAt('');
      setRooms((prev) => [data.room, ...prev]);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Could not create room.');
    } finally {
      setCreating(false);
    }
  }

  async function handleJoin(event: FormEvent) {
    event.preventDefault();
    setJoinError('');
    const code = extractRoomCode(joinInput);
    if (!code) {
      setJoinError('Enter a valid room code or meeting link.');
      return;
    }

    setJoining(true);
    try {
      const data = await apiRequest<{ room: RoomItem }>(`/api/rooms/${encodeURIComponent(code)}`, {
        token,
      });
      if (data.room.isClosed) {
        setJoinError('This room has been permanently closed by the host.');
        return;
      }
      if (data.room.isFull) {
        setJoinError(`Room is full (maximum ${data.room.maxParticipants} participants allowed).`);
        return;
      }
      navigate(`/room/${code}`);
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : 'Could not find that room.');
    } finally {
      setJoining(false);
    }
  }

  async function handleCopy(code: string) {
    const shareUrl = `${window.location.origin}/room/${code}`;
    await navigator.clipboard.writeText(shareUrl);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(''), 2000);
  }

  async function handleCloseRoom(code: string) {
    await apiRequest(`/api/rooms/${encodeURIComponent(code)}/close`, {
      method: 'POST',
      token,
    });
    setRooms((prev) => prev.filter((r) => r.code !== code));
  }

  async function handleSaveAdminSettings(event: FormEvent) {
    event.preventDefault();
    setAdminSavedMsg('');
    const parsedMax = Number.parseInt(adminMaxParticipants, 10);
    const data = await apiRequest<{ settings: PlatformSettings }>('/api/rooms/settings', {
      method: 'PATCH',
      token,
      body: {
        callingEnabled: adminCallingEnabled,
        defaultMaxParticipants: Number.isFinite(parsedMax) ? parsedMax : 20,
      },
    });
    setSettings(data.settings);
    setCustomLimit(String(data.settings.defaultMaxParticipants));
    setAdminSavedMsg('Platform limits saved.');
    setTimeout(() => setAdminSavedMsg(''), 2500);
  }

  return (
    <div className="min-h-screen bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 py-3.5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600/15 text-blue-500">
            <Video size={18} />
          </span>
          <span className="font-bold text-lg">MeetCore</span>
          {user?.role === 'admin' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/30 px-2.5 py-0.5 text-xs font-semibold text-amber-600 dark:text-amber-300">
              <Shield size={12} /> Admin
            </span>
          )}
        </div>

        <div className="flex items-center gap-3">
          <span className="text-sm text-slate-600 dark:text-slate-300 hidden sm:inline">
            {user?.name}
          </span>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle theme"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button
            type="button"
            onClick={logout}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <LogOut size={15} />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-8 space-y-6">
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold mb-1">Self-Hosted Video Conferencing</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Instant or scheduled meetings with no time limits. Default room cap:{' '}
              <strong>
                {settings?.defaultMaxParticipants === 0
                  ? 'Unlimited'
                  : `${settings?.defaultMaxParticipants ?? 20} participants`}
              </strong>.
            </p>
          </div>

          <button
            type="button"
            onClick={handleInstantStart}
            disabled={creating || settings?.callingEnabled === false}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition shrink-0"
          >
            <Video size={18} />
            <span>Start Meeting</span>
          </button>
        </section>

        <div className="grid md:grid-cols-2 gap-6">
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm">
            <h2 className="text-lg font-bold mb-1">Join Meeting</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-4">
              Enter a room code like <code>abc-defg-hij</code> or paste a full invite URL.
            </p>

            {joinError && (
              <div className="mb-4 flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-500 dark:text-red-300">
                <AlertCircle size={17} className="shrink-0 mt-0.5" />
                <span>{joinError}</span>
              </div>
            )}

            <form onSubmit={handleJoin} className="space-y-3">
              <input
                type="text"
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value)}
                placeholder="http://localhost:5173/room/abc-defg-hij"
                required
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm outline-none focus:border-blue-500"
              />
              <button
                type="submit"
                disabled={joining}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-white transition"
              >
                <Link2 size={17} />
                <span>{joining ? 'Checking...' : 'Join Meeting'}</span>
              </button>
            </form>
          </section>

          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm">
            <h2 className="text-lg font-bold mb-1">Create or Schedule Room</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-4">
              Set a custom participant limit (0 = unlimited). Empty rooms remain open to rejoin.
            </p>

            {createError && (
              <div className="mb-4 flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-500 dark:text-red-300">
                <AlertCircle size={17} className="shrink-0 mt-0.5" />
                <span>{createError}</span>
              </div>
            )}

            <form onSubmit={handleCreateScheduled} className="space-y-3">
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Team Architecture Review"
                maxLength={100}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm outline-none focus:border-blue-500"
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                    Max Participants (0 = unlimited)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    value={customLimit}
                    onChange={(e) => setCustomLimit(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                    Schedule (optional)
                  </label>
                  <input
                    type="datetime-local"
                    value={scheduledAt}
                    onChange={(e) => setScheduledAt(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm outline-none focus:border-blue-500"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={creating}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 px-4 py-2.5 text-sm font-semibold transition"
              >
                <Plus size={17} />
                <span>Create Room Link</span>
              </button>
            </form>
          </section>
        </div>

        {rooms.length > 0 && (
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm">
            <h2 className="text-lg font-bold mb-4">Your Open Rooms</h2>
            <div className="space-y-3">
              {rooms.map((room) => (
                <div
                  key={room.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4"
                >
                  <div>
                    <div className="font-semibold flex items-center gap-2 flex-wrap">
                      <span>{room.title}</span>
                      <code className="text-xs px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800">
                        {room.code}
                      </code>
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-3 mt-1 flex-wrap">
                      <span className="inline-flex items-center gap-1">
                        <Users size={13} />
                        {room.participantCount} /{' '}
                        {room.maxParticipants === 0 ? 'Unlimited' : room.maxParticipants}
                      </span>
                      {room.scheduledAt && (
                        <span className="inline-flex items-center gap-1">
                          <Calendar size={13} />
                          {new Date(room.scheduledAt).toLocaleString()}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopy(room.code)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-200 dark:hover:bg-slate-800"
                    >
                      {copiedCode === room.code ? <Check size={14} /> : <Copy size={14} />}
                      <span>{copiedCode === room.code ? 'Copied' : 'Copy Link'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate(`/room/${room.code}`)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      <span>Enter</span>
                      <ArrowRight size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCloseRoom(room.code)}
                      title="Permanently close room"
                      className="inline-flex items-center rounded-lg border border-red-500/40 px-2.5 py-1.5 text-xs text-red-500 hover:bg-red-500/10"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {user?.role === 'admin' && (
          <section className="rounded-2xl border border-amber-500/30 bg-white dark:bg-slate-900 p-6 shadow-sm">
            <div className="flex items-center gap-2 mb-3">
              <Settings size={18} className="text-amber-500" />
              <h2 className="text-lg font-bold">Admin Platform Settings (Phase 1)</h2>
            </div>

            <form onSubmit={handleSaveAdminSettings} className="flex flex-wrap items-end gap-4">
              <div>
                <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                  Default Max Participants (0 = unlimited)
                </label>
                <input
                  type="number"
                  min={0}
                  max={500}
                  value={adminMaxParticipants}
                  onChange={(e) => setAdminMaxParticipants(e.target.value)}
                  className="w-48 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-sm py-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adminCallingEnabled}
                  onChange={(e) => setAdminCallingEnabled(e.target.checked)}
                  className="h-4 w-4 accent-blue-600"
                />
                <span>Calling Enabled Platform-Wide</span>
              </label>

              <button
                type="submit"
                className="rounded-xl bg-amber-600 hover:bg-amber-500 px-4 py-2 text-sm font-semibold text-white"
              >
                Save Limits
              </button>

              {adminSavedMsg && (
                <span className="text-sm text-emerald-500 font-medium">{adminSavedMsg}</span>
              )}
            </form>
          </section>
        )}
      </main>
    </div>
  );
}
