import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Check,
  Copy,
  Link2,
  LogOut,
  Plus,
  Users,
  Video,
} from 'lucide-react';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

function extractRoomId(input) {
  const trimmed = input.trim();
  if (!trimmed) {
    return '';
  }

  try {
    if (trimmed.includes('://')) {
      const parsed = new URL(trimmed);
      const parts = parsed.pathname.split('/').filter(Boolean);
      return (parts[parts.length - 1] || '').toLowerCase();
    }
  } catch {
    // Fall back to raw slug parsing below.
  }

  const segments = trimmed.split('/').filter(Boolean);
  return (segments[segments.length - 1] || '').toLowerCase();
}

export default function LobbyPage() {
  const { user, token, logout } = useAuth();
  const navigate = useNavigate();

  const [roomTitle, setRoomTitle] = useState('');
  const [waitingRoomEnabled, setWaitingRoomEnabled] = useState(false);
  const [createdRoom, setCreatedRoom] = useState(null);
  const [copied, setCopied] = useState(false);
  const [createLoading, setCreateLoading] = useState(false);
  const [createError, setCreateError] = useState('');

  const [joinInput, setJoinInput] = useState('');
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinError, setJoinError] = useState('');

  const shareUrl = createdRoom
    ? `${window.location.origin}/room/${createdRoom.id}`
    : '';

  async function handleCreateRoom(event) {
    event.preventDefault();
    setCreateError('');
    setCreateLoading(true);
    setCopied(false);

    try {
      const data = await apiRequest('/api/rooms', {
        method: 'POST',
        token,
        body: { title: roomTitle, waitingRoomEnabled },
      });
      setCreatedRoom(data.room);
      setRoomTitle('');
      setWaitingRoomEnabled(false);
    } catch (err) {
      setCreateError(err.message || 'Could not create room.');
    } finally {
      setCreateLoading(false);
    }
  }

  async function handleCopyLink() {
    if (!shareUrl) {
      return;
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCreateError('Clipboard permission denied. Copy the link manually.');
    }
  }

  async function handleJoinRoom(event) {
    event.preventDefault();
    setJoinError('');

    const roomId = extractRoomId(joinInput);
    if (!roomId) {
      setJoinError('Enter a room ID or shareable link.');
      return;
    }

    setJoinLoading(true);
    try {
      const data = await apiRequest(`/api/rooms/${encodeURIComponent(roomId)}`, {
        token,
      });

      if (data.room?.isFull) {
        setJoinError('Room is full (maximum 10 participants allowed).');
        return;
      }

      navigate(`/room/${roomId}`);
    } catch (err) {
      setJoinError(err.message || 'Could not find that room.');
    } finally {
      setJoinLoading(false);
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-badge">
            <Video size={18} />
          </span>
          <span>MeetCore</span>
        </div>

        <div className="user-pill">
          <span>{user?.name}</span>
          <button type="button" className="btn btn-secondary" onClick={logout}>
            <LogOut size={16} />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      <main className="container">
        <div style={{ marginBottom: 24 }}>
          <h1 style={{ margin: '0 0 6px', fontSize: '1.75rem' }}>
            Start or Join a Meeting
          </h1>
          <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
            Phase 1: Authenticated rooms with shareable links and a server-enforced 10-participant cap.
          </p>
        </div>

        <div className="grid-2">
          <section className="card">
            <h2 className="card-title">Create a Room</h2>
            <p className="card-subtitle">
              Generate a unique meeting room and share the link with up to 9 other participants.
            </p>

            {createError && (
              <div className="alert alert-error" style={{ marginBottom: 14 }}>
                <AlertCircle size={18} style={{ flexShrink: 0 }} />
                <span>{createError}</span>
              </div>
            )}

            <form className="stack" onSubmit={handleCreateRoom}>
              <div className="field">
                <label htmlFor="room-title">Meeting Title (optional)</label>
                <input
                  id="room-title"
                  className="input"
                  type="text"
                  placeholder="Weekly Team Sync"
                  value={roomTitle}
                  onChange={(e) => setRoomTitle(e.target.value)}
                  maxLength={80}
                />
              </div>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={waitingRoomEnabled}
                  onChange={(e) => setWaitingRoomEnabled(e.target.checked)}
                />
                <span>Enable waiting room (host approves join requests)</span>
              </label>

              <button type="submit" className="btn btn-primary" disabled={createLoading}>
                <Plus size={17} />
                <span>{createLoading ? 'Creating...' : 'Create Meeting Room'}</span>
              </button>
            </form>

            {createdRoom && (
              <div className="share-box stack">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>{createdRoom.title}</strong>
                  <span className="badge">
                    <Users size={13} />
                    <span>Max {createdRoom.maxParticipants}</span>
                  </span>
                </div>

                <div className="share-link">{shareUrl}</div>

                <div className="row">
                  <button type="button" className="btn btn-secondary" onClick={handleCopyLink}>
                    {copied ? <Check size={16} /> : <Copy size={16} />}
                    <span>{copied ? 'Copied!' : 'Copy Link'}</span>
                  </button>

                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => navigate(`/room/${createdRoom.id}`)}
                  >
                    <span>Join Now</span>
                    <ArrowRight size={16} />
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className="card">
            <h2 className="card-title">Join via Link or Code</h2>
            <p className="card-subtitle">
              Paste a full shareable meeting URL or enter a room code like <code>abc-defg-hij</code>.
            </p>

            {joinError && (
              <div className="alert alert-error" style={{ marginBottom: 14 }}>
                <AlertCircle size={18} style={{ flexShrink: 0 }} />
                <span>{joinError}</span>
              </div>
            )}

            <form className="stack" onSubmit={handleJoinRoom}>
              <div className="field">
                <label htmlFor="room-link">Room Link or Code</label>
                <input
                  id="room-link"
                  className="input"
                  type="text"
                  placeholder="http://localhost:5173/room/abc-defg-hij"
                  value={joinInput}
                  onChange={(e) => setJoinInput(e.target.value)}
                  required
                />
              </div>

              <button type="submit" className="btn btn-primary" disabled={joinLoading}>
                <Link2 size={17} />
                <span>{joinLoading ? 'Checking room...' : 'Join Room'}</span>
              </button>
            </form>
          </section>
        </div>
      </main>
    </div>
  );
}
