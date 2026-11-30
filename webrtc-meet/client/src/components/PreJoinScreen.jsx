import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Mic,
  MicOff,
  RefreshCw,
  Users,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react';
import { apiRequest } from '../api/client.js';
import {
  acquireLocalMedia,
  attachAudioLevelMonitor,
  listMediaDevices,
} from '../utils/mediaDevices.js';

function getInitials(name) {
  return (name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('');
}

export default function PreJoinScreen({
  roomId,
  token,
  defaultName,
  onBack,
  onJoin,
}) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const handedOffRef = useRef(false);

  const [roomSummary, setRoomSummary] = useState(null);
  const [roomError, setRoomError] = useState('');
  const [displayName, setDisplayName] = useState(defaultName || '');
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoOff, setVideoOff] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [mediaWarning, setMediaWarning] = useState('');

  const [devices, setDevices] = useState({ cameras: [], microphones: [], speakers: [] });
  const [selectedMic, setSelectedMic] = useState('');
  const [selectedCam, setSelectedCam] = useState('');
  const [selectedSpeaker, setSelectedSpeaker] = useState('');
  const [loadingMedia, setLoadingMedia] = useState(true);

  useEffect(() => {
    let cancelled = false;
    apiRequest(`/api/rooms/${encodeURIComponent(roomId)}`, { token })
      .then((data) => {
        if (!cancelled) {
          setRoomSummary(data.room);
          if (data.room?.isFull) {
            setRoomError(`Room is full (maximum ${data.room.maxParticipants} participants allowed).`);
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setRoomError(err.message || 'Room could not be loaded.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [roomId, token]);

  async function refreshPreview(nextMic = selectedMic, nextCam = selectedCam) {
    setLoadingMedia(true);

    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }

    const { stream, warning } = await acquireLocalMedia({
      audioDeviceId: nextMic,
      videoDeviceId: nextCam,
      audioMuted,
      videoOff,
    });

    streamRef.current = stream;
    setMediaWarning(warning);

    if (videoRef.current) {
      videoRef.current.srcObject = stream;
    }

    const deviceLists = await listMediaDevices();
    setDevices(deviceLists);

    const activeAudio = stream.getAudioTracks()[0]?.getSettings()?.deviceId;
    const activeVideo = stream.getVideoTracks()[0]?.getSettings()?.deviceId;
    if (!nextMic && activeAudio) setSelectedMic(activeAudio);
    if (!nextCam && activeVideo) setSelectedCam(activeVideo);
    if (!selectedSpeaker && deviceLists.speakers[0]?.deviceId) {
      setSelectedSpeaker(deviceLists.speakers[0].deviceId);
    }

    setLoadingMedia(false);
    return stream;
  }

  useEffect(() => {
    let stopMonitor = () => {};
    let active = true;

    refreshPreview('', '').then((stream) => {
      if (!active || !stream) return;
      stopMonitor = attachAudioLevelMonitor(stream, ({ level }) => {
        setAudioLevel(level);
      });
    });

    const handleDeviceChange = async () => {
      const updated = await listMediaDevices();
      if (active) setDevices(updated);
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);

    return () => {
      active = false;
      stopMonitor();
      navigator.mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
      if (!handedOffRef.current && streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }
    };
    // Initial preview setup on mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggleAudio() {
    const nextMuted = !audioMuted;
    setAudioMuted(nextMuted);
    if (streamRef.current) {
      for (const track of streamRef.current.getAudioTracks()) {
        track.enabled = !nextMuted;
      }
    }
  }

  function toggleVideo() {
    const nextOff = !videoOff;
    setVideoOff(nextOff);
    if (streamRef.current) {
      for (const track of streamRef.current.getVideoTracks()) {
        track.enabled = !nextOff;
      }
    }
  }

  async function handleDeviceSelect(kind, deviceId) {
    if (kind === 'mic') {
      setSelectedMic(deviceId);
      await refreshPreview(deviceId, selectedCam);
    } else if (kind === 'cam') {
      setSelectedCam(deviceId);
      await refreshPreview(selectedMic, deviceId);
    } else {
      setSelectedSpeaker(deviceId);
    }
  }

  function handleJoinSubmit(event) {
    event.preventDefault();
    if (roomError) return;

    handedOffRef.current = true;
    onJoin({
      displayName: displayName.trim() || defaultName,
      audioMuted,
      videoOff,
      stream: streamRef.current || new MediaStream(),
      selectedDevices: {
        audioDeviceId: selectedMic,
        videoDeviceId: selectedCam,
        speakerDeviceId: selectedSpeaker,
      },
    });
  }

  const hasLiveVideo =
    !videoOff && Boolean(streamRef.current?.getVideoTracks()?.some((t) => t.readyState === 'live'));

  return (
    <div className="center-screen">
      <div className="card prejoin-card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 18 }}>
          <button type="button" className="btn btn-secondary" onClick={onBack}>
            <ArrowLeft size={16} />
            <span>Back</span>
          </button>

          {roomSummary && (
            <span className="badge">
              <Users size={13} />
              <span>
                {roomSummary.participantCount} / {roomSummary.maxParticipants} in room
              </span>
            </span>
          )}
        </div>

        <div className="prejoin-grid">
          <div className="stack">
            <div className="preview-stage">
              <video
                ref={videoRef}
                className={`preview-video ${hasLiveVideo ? '' : 'hidden'}`}
                autoPlay
                playsInline
                muted
              />
              {!hasLiveVideo && (
                <div className="preview-placeholder">
                  <span className="participant-avatar" style={{ width: 68, height: 68, fontSize: '1.4rem' }}>
                    {getInitials(displayName || defaultName)}
                  </span>
                  <span style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
                    {loadingMedia ? 'Checking camera...' : 'Camera is off'}
                  </span>
                </div>
              )}

              <div className="preview-controls">
                <button
                  type="button"
                  className={`control-btn ${audioMuted ? 'off' : ''}`}
                  onClick={toggleAudio}
                  title={audioMuted ? 'Unmute microphone' : 'Mute microphone'}
                >
                  {audioMuted ? <MicOff size={18} /> : <Mic size={18} />}
                </button>
                <button
                  type="button"
                  className={`control-btn ${videoOff ? 'off' : ''}`}
                  onClick={toggleVideo}
                  title={videoOff ? 'Turn camera on' : 'Turn camera off'}
                >
                  {videoOff ? <VideoOff size={18} /> : <Video size={18} />}
                </button>
              </div>
            </div>

            <div className="mic-meter-row">
              <Mic size={15} color={audioMuted ? 'var(--danger)' : 'var(--success)'} />
              <div className="mic-meter-track">
                <div
                  className="mic-meter-fill"
                  style={{ width: `${Math.round((audioMuted ? 0 : audioLevel) * 100)}%` }}
                />
              </div>
              <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                {audioMuted ? 'Muted' : 'Mic check'}
              </span>
            </div>
          </div>

          <form className="stack" onSubmit={handleJoinSubmit}>
            <div>
              <h1 className="card-title" style={{ marginBottom: 4 }}>
                {roomSummary?.title || 'Ready to join?'}
              </h1>
              <p className="card-subtitle" style={{ marginBottom: 0 }}>
                Room: <code>{roomId}</code>
              </p>
            </div>

            {roomError && (
              <div className="alert alert-error">
                <AlertCircle size={18} style={{ flexShrink: 0 }} />
                <span>{roomError}</span>
              </div>
            )}

            {mediaWarning && !roomError && (
              <div className="alert alert-warn">
                <AlertCircle size={18} style={{ flexShrink: 0 }} />
                <span>{mediaWarning}</span>
              </div>
            )}

            <div className="field">
              <label htmlFor="prejoin-name">Display Name</label>
              <input
                id="prejoin-name"
                className="input"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                minLength={1}
                maxLength={60}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="prejoin-mic">Microphone</label>
              <select
                id="prejoin-mic"
                className="input"
                value={selectedMic}
                onChange={(e) => handleDeviceSelect('mic', e.target.value)}
              >
                {devices.microphones.length === 0 && <option value="">Default microphone</option>}
                {devices.microphones.map((mic, idx) => (
                  <option key={mic.deviceId || idx} value={mic.deviceId}>
                    {mic.label || `Microphone ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="prejoin-cam">Camera</label>
              <select
                id="prejoin-cam"
                className="input"
                value={selectedCam}
                onChange={(e) => handleDeviceSelect('cam', e.target.value)}
              >
                {devices.cameras.length === 0 && <option value="">Default camera</option>}
                {devices.cameras.map((cam, idx) => (
                  <option key={cam.deviceId || idx} value={cam.deviceId}>
                    {cam.label || `Camera ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="prejoin-spk">
                <span className="row" style={{ gap: 6 }}>
                  <Volume2 size={14} />
                  <span>Speaker</span>
                </span>
              </label>
              <select
                id="prejoin-spk"
                className="input"
                value={selectedSpeaker}
                onChange={(e) => handleDeviceSelect('speaker', e.target.value)}
              >
                {devices.speakers.length === 0 && <option value="">Default speaker</option>}
                {devices.speakers.map((spk, idx) => (
                  <option key={spk.deviceId || idx} value={spk.deviceId}>
                    {spk.label || `Speaker ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="row" style={{ marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => refreshPreview(selectedMic, selectedCam)}
                disabled={loadingMedia}
              >
                <RefreshCw size={15} />
                <span>Recheck</span>
              </button>

              <button
                type="submit"
                className="btn btn-primary"
                style={{ flex: 1 }}
                disabled={Boolean(roomError)}
              >
                <Video size={17} />
                <span>Join Meeting</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
