/**
 * Enumerate available cameras, microphones, and audio output speakers.
 */
export async function listMediaDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return { cameras: [], microphones: [], speakers: [] };
  }

  const devices = await navigator.mediaDevices.enumerateDevices();
  return {
    cameras: devices.filter((d) => d.kind === 'videoinput'),
    microphones: devices.filter((d) => d.kind === 'audioinput'),
    speakers: devices.filter((d) => d.kind === 'audiooutput'),
  };
}

/**
 * Acquire local audio and video tracks with graceful fallback if one device
 * is unavailable or busy (common when testing multiple tabs on one computer).
 */
export async function acquireLocalMedia({
  audioDeviceId = '',
  videoDeviceId = '',
  audioMuted = false,
  videoOff = false,
} = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    return {
      stream: new MediaStream(),
      warning: 'Camera/microphone API is unavailable in this browser context (HTTPS or localhost required).',
    };
  }

  const audioConstraint = audioDeviceId ? { deviceId: { exact: audioDeviceId } } : true;
  const videoConstraint = videoDeviceId
    ? { deviceId: { exact: videoDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
    : { width: { ideal: 1280 }, height: { ideal: 720 } };

  let stream = null;
  let warning = '';

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraint,
      video: videoConstraint,
    });
  } catch (err) {
    // Retry audio-only if webcam is busy or missing.
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraint,
        video: false,
      });
      warning = `Camera unavailable (${err.name || 'device error'}). Joined with audio only.`;
    } catch (audioErr) {
      // Retry video-only if mic is busy or missing.
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: videoConstraint,
        });
        warning = `Microphone unavailable (${audioErr.name || 'device error'}). Joined with video only.`;
      } catch {
        stream = new MediaStream();
        warning = 'No camera or microphone accessible. You can still see and hear other participants.';
      }
    }
  }

  for (const track of stream.getAudioTracks()) {
    track.enabled = !audioMuted;
  }
  for (const track of stream.getVideoTracks()) {
    track.enabled = !videoOff;
  }

  return { stream, warning };
}

/**
 * Monitor audio volume levels from a MediaStream using Web Audio API.
 * Calls onUpdate({ level: 0..1, isSpeaking: boolean }) periodically and returns a cleanup fn.
 */
export function attachAudioLevelMonitor(stream, onUpdate) {
  const audioTracks = stream?.getAudioTracks?.() || [];
  if (audioTracks.length === 0) {
    onUpdate({ level: 0, isSpeaking: false });
    return () => {};
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    return () => {};
  }

  let audioCtx;
  let intervalId;

  try {
    audioCtx = new AudioCtx();
    const source = audioCtx.createMediaStreamSource(new MediaStream([audioTracks[0]]));
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);

    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    intervalId = window.setInterval(() => {
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }

      if (!audioTracks[0].enabled || audioTracks[0].readyState !== 'live') {
        onUpdate({ level: 0, isSpeaking: false });
        return;
      }

      analyser.getByteFrequencyData(dataArray);
      let sum = 0;
      for (let i = 0; i < dataArray.length; i += 1) {
        sum += dataArray[i];
      }
      const average = sum / dataArray.length;
      const level = Math.min(1, average / 90);
      onUpdate({ level, isSpeaking: average > 18 });
    }, 140);
  } catch {
    return () => {};
  }

  return () => {
    if (intervalId) {
      window.clearInterval(intervalId);
    }
    if (audioCtx && audioCtx.state !== 'closed') {
      audioCtx.close().catch(() => {});
    }
  };
}
