import { useEffect, useRef, useState } from 'react';
import {
  Crown,
  Hand,
  Lock,
  Mic,
  MicOff,
  Power,
  Send,
  Shield,
  ShieldCheck,
  Smile,
  Unlock,
  UserCheck,
  UserMinus,
  UserX,
  Video,
  VideoOff,
  X,
} from 'lucide-react';

const CHAT_EMOJIS = [
  '😀', '😂', '😍', '🥳', '👍', '👏',
  '🔥', '❤️', '🎉', '🙌', '🤔', '👀',
  '✅', '🚀', '💡', '🙏',
];

function formatTime(isoString) {
  try {
    return new Date(isoString).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export default function SidePanel({
  activeTab,
  onTabChange,
  onClose,
  messages,
  onSendMessage,
  participants,
  selfSocketId,
  selfRole,
  maxParticipants,
  unreadCount,
  isLocked,
  waitingRoomEnabled,
  waitingList = [],
  onMuteParticipant,
  onDisableCamera,
  onRemoveParticipant,
  onSetRole,
  onToggleLock,
  onToggleWaitingRoom,
  onAdmitWaiting,
  onDenyWaiting,
  onEndMeeting,
}) {
  const [draft, setDraft] = useState('');
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const messagesEndRef = useRef(null);

  const isHost = selfRole === 'host';
  const isModerator = selfRole === 'host' || selfRole === 'co-host';

  useEffect(() => {
    if (activeTab === 'chat') {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, activeTab]);

  function handleSubmit(event) {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed) return;

    onSendMessage(trimmed);
    setDraft('');
    setShowEmojiPicker(false);
  }

  function handleInsertEmoji(emoji) {
    setDraft((prev) => `${prev}${emoji}`);
  }

  return (
    <aside className="side-panel" aria-label="Meeting sidebar">
      <div className="side-panel-header">
        <div className="side-tabs">
          <button
            type="button"
            className={`side-tab-btn ${activeTab === 'chat' ? 'active' : ''}`}
            onClick={() => onTabChange('chat')}
          >
            <span>Chat</span>
            {unreadCount > 0 && activeTab !== 'chat' && (
              <span className="tab-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>
            )}
          </button>
          <button
            type="button"
            className={`side-tab-btn ${activeTab === 'people' ? 'active' : ''}`}
            onClick={() => onTabChange('people')}
          >
            <span>People ({participants.length}/{maxParticipants})</span>
            {isModerator && waitingList.length > 0 && (
              <span className="tab-badge warn">{waitingList.length}</span>
            )}
          </button>
        </div>

        <button
          type="button"
          className="btn btn-secondary"
          style={{ padding: '6px 8px' }}
          onClick={onClose}
          title="Close panel"
        >
          <X size={16} />
        </button>
      </div>

      {activeTab === 'chat' ? (
        <div className="chat-body">
          <div className="chat-messages">
            {messages.length === 0 && (
              <div className="chat-empty">
                No messages yet. Say hello to everyone in the room!
              </div>
            )}

            {messages.map((msg) => {
              const isSelf = msg.senderSocketId === selfSocketId;
              return (
                <div key={msg.id} className={`chat-msg ${isSelf ? 'self' : ''}`}>
                  <div className="chat-msg-meta">
                    <strong>{isSelf ? `${msg.senderName} (You)` : msg.senderName}</strong>
                    <span>{formatTime(msg.timestamp)}</span>
                  </div>
                  <div className="chat-msg-text">{msg.text}</div>
                </div>
              );
            })}
            <div ref={messagesEndRef} />
          </div>

          <div className="chat-composer-wrap">
            {showEmojiPicker && (
              <div className="emoji-picker-popover">
                {CHAT_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    className="emoji-item-btn"
                    onClick={() => handleInsertEmoji(emoji)}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}

            <form className="chat-composer" onSubmit={handleSubmit}>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: '8px 10px' }}
                onClick={() => setShowEmojiPicker((prev) => !prev)}
                title="Insert emoji"
              >
                <Smile size={17} />
              </button>

              <input
                className="input"
                type="text"
                placeholder="Send a message..."
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                maxLength={1000}
              />

              <button
                type="submit"
                className="btn btn-primary"
                style={{ padding: '8px 12px' }}
                disabled={!draft.trim()}
                title="Send message"
              >
                <Send size={16} />
              </button>
            </form>
          </div>
        </div>
      ) : (
        <div className="roster-list">
          {isModerator && (
            <div className="host-controls-card stack">
              <div className="host-section-label">Host Controls</div>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className={`btn ${isLocked ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1, padding: '8px 10px', fontSize: '0.82rem' }}
                  onClick={() => onToggleLock(!isLocked)}
                >
                  {isLocked ? <Lock size={14} /> : <Unlock size={14} />}
                  <span>{isLocked ? 'Unlock Room' : 'Lock Room'}</span>
                </button>

                <button
                  type="button"
                  className={`btn ${waitingRoomEnabled ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1, padding: '8px 10px', fontSize: '0.82rem' }}
                  onClick={() => onToggleWaitingRoom(!waitingRoomEnabled)}
                >
                  <ShieldCheck size={14} />
                  <span>{waitingRoomEnabled ? 'Waiting: On' : 'Waiting: Off'}</span>
                </button>
              </div>

              {isHost && (
                <button
                  type="button"
                  className="btn btn-danger"
                  style={{ padding: '8px 10px', fontSize: '0.82rem' }}
                  onClick={onEndMeeting}
                >
                  <Power size={14} />
                  <span>End Meeting for Everyone</span>
                </button>
              )}
            </div>
          )}

          {isModerator && waitingList.length > 0 && (
            <div className="host-controls-card stack">
              <div className="host-section-label">
                Waiting Room ({waitingList.length})
              </div>
              {waitingList.map((entry) => (
                <div key={entry.socketId} className="waiting-row">
                  <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>
                    {entry.name}
                  </span>
                  <div className="row" style={{ gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                      onClick={() => onAdmitWaiting(entry.socketId)}
                      title="Admit"
                    >
                      <UserCheck size={13} />
                      <span>Admit</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                      onClick={() => onDenyWaiting(entry.socketId)}
                      title="Deny"
                    >
                      <UserX size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {participants.map((participant) => {
            const isSelf = participant.socketId === selfSocketId;
            const canModerateTarget =
              isModerator &&
              !isSelf &&
              (isHost || participant.role === 'participant');

            return (
              <div key={participant.socketId} className="roster-row-card">
                <div className="roster-row-top">
                  <div className="roster-name">
                    <span>
                      {participant.name} {isSelf ? '(You)' : ''}
                    </span>
                    {participant.role === 'host' && (
                      <span className="badge badge-host" style={{ padding: '2px 7px', fontSize: '0.72rem' }}>
                        <Crown size={11} />
                        <span>Host</span>
                      </span>
                    )}
                    {participant.role === 'co-host' && (
                      <span className="badge" style={{ padding: '2px 7px', fontSize: '0.72rem' }}>
                        Co-Host
                      </span>
                    )}
                  </div>

                  <div className="row" style={{ gap: 6 }}>
                    {participant.handRaised && (
                      <span className="tile-status-icon hand" title="Hand raised">
                        <Hand size={13} />
                      </span>
                    )}
                    <span
                      className={`tile-status-icon ${participant.audioMuted ? 'muted' : ''}`}
                      title={participant.audioMuted ? 'Muted' : 'Mic on'}
                    >
                      {participant.audioMuted ? <MicOff size={13} /> : <Mic size={13} />}
                    </span>
                    <span
                      className={`tile-status-icon ${participant.videoOff ? 'muted' : ''}`}
                      title={participant.videoOff ? 'Camera off' : 'Camera on'}
                    >
                      {participant.videoOff ? <VideoOff size={13} /> : <Video size={13} />}
                    </span>
                  </div>
                </div>

                {canModerateTarget && (
                  <div className="roster-actions">
                    {!participant.audioMuted && (
                      <button
                        type="button"
                        className="mod-btn"
                        onClick={() => onMuteParticipant(participant.socketId)}
                        title="Mute participant"
                      >
                        <MicOff size={12} />
                        <span>Mute</span>
                      </button>
                    )}

                    {!participant.videoOff && (
                      <button
                        type="button"
                        className="mod-btn"
                        onClick={() => onDisableCamera(participant.socketId)}
                        title="Turn off participant camera"
                      >
                        <VideoOff size={12} />
                        <span>Cam Off</span>
                      </button>
                    )}

                    {isHost && (
                      <button
                        type="button"
                        className="mod-btn"
                        onClick={() =>
                          onSetRole(
                            participant.socketId,
                            participant.role === 'co-host' ? 'participant' : 'co-host'
                          )
                        }
                        title={participant.role === 'co-host' ? 'Remove Co-Host' : 'Make Co-Host'}
                      >
                        <Shield size={12} />
                        <span>
                          {participant.role === 'co-host' ? 'Unset Co-Host' : 'Co-Host'}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      className="mod-btn danger"
                      onClick={() => onRemoveParticipant(participant.socketId)}
                      title="Remove from room"
                    >
                      <UserMinus size={12} />
                      <span>Remove</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
