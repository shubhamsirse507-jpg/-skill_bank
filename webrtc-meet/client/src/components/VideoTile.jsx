import { useEffect, useRef, useState } from 'react';
import { Crown, Hand, MicOff, VideoOff } from 'lucide-react';
import { attachAudioLevelMonitor } from '../utils/mediaDevices.js';

function getInitials(name) {
  return (name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('');
}

export default function VideoTile({
  participant,
  stream,
  isSelf,
  speakerDeviceId,
  reactions = [],
}) {
  const videoRef = useRef(null);
  const audioRef = useRef(null);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const hasVideoTrack = Boolean(
    stream?.getVideoTracks?.().some((track) => track.readyState === 'live')
  );
  const showVideo = hasVideoTrack && !participant.videoOff;

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = stream || null;
    }
    if (!isSelf && audioRef.current) {
      audioRef.current.srcObject = stream || null;
    }
  }, [stream, isSelf]);

  useEffect(() => {
    if (isSelf || !audioRef.current || !speakerDeviceId) {
      return;
    }
    if (typeof audioRef.current.setSinkId === 'function') {
      audioRef.current.setSinkId(speakerDeviceId).catch(() => {});
    }
  }, [isSelf, speakerDeviceId]);

  useEffect(() => {
    if (!stream || participant.audioMuted) {
      setIsSpeaking(false);
      return undefined;
    }

    return attachAudioLevelMonitor(stream, ({ isSpeaking: speaking }) => {
      setIsSpeaking(speaking);
    });
  }, [stream, participant.audioMuted]);

  return (
    <div
      className={`video-tile ${isSpeaking && !participant.audioMuted ? 'speaking' : ''}`}
    >
      <video
        ref={videoRef}
        className={`tile-video ${isSelf ? 'mirrored' : ''} ${showVideo ? '' : 'hidden'}`}
        autoPlay
        playsInline
        muted
      />

      {!isSelf && <audio ref={audioRef} autoPlay playsInline />}

      {!showVideo && (
        <div className="tile-avatar-fallback">
          <span className="participant-avatar" style={{ width: 64, height: 64, fontSize: '1.35rem' }}>
            {getInitials(participant.name)}
          </span>
        </div>
      )}

      <div className="tile-top-badges">
        {participant.role === 'host' && (
          <span className="badge badge-host">
            <Crown size={12} />
            <span>Host</span>
          </span>
        )}
        {participant.role === 'co-host' && (
          <span className="badge">
            <span>Co-Host</span>
          </span>
        )}
        {participant.handRaised && (
          <span className="badge badge-hand">
            <Hand size={12} />
            <span>Hand Raised</span>
          </span>
        )}
      </div>

      {reactions.length > 0 && (
        <div className="floating-reactions-layer" aria-hidden="true">
          {reactions.map((item) => (
            <span key={item.id} className="floating-reaction">
              {item.emoji}
            </span>
          ))}
        </div>
      )}

      <div className="tile-bottom-bar">
        <span className="tile-name">
          {participant.name} {isSelf ? '(You)' : ''}
        </span>

        <div className="row" style={{ gap: 6 }}>
          {participant.audioMuted && (
            <span className="tile-status-icon muted" title="Microphone muted">
              <MicOff size={14} />
            </span>
          )}
          {participant.videoOff && (
            <span className="tile-status-icon" title="Camera off">
              <VideoOff size={14} />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
