// Microphone and camera for calls, and plain-language messages when the browser says no.

const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' };

// Audio for every call; video calls also ask for the front camera at 1280×720. When a video call finds no
// usable camera, it carries on with the microphone only (the screen then says so), like WhatsApp.
export async function getMedia(type) {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    const err = new Error('insecure');
    err.name = 'Insecure';
    throw err;
  }
  if (type !== 'video') return navigator.mediaDevices.getUserMedia({ audio: AUDIO });
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: VIDEO });
  } catch (err) {
    if (!['NotFoundError', 'NotReadableError', 'OverconstrainedError', 'DevicesNotFoundError'].includes(err?.name)) throw err;
    return navigator.mediaDevices.getUserMedia({ audio: AUDIO });
  }
}

export function openCamera(deviceId) {
  return navigator.mediaDevices
    .getUserMedia({ video: { deviceId: { exact: deviceId }, width: VIDEO.width, height: VIDEO.height } })
    .then((s) => s.getVideoTracks()[0]);
}

export function countCameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return Promise.resolve(0);
  return navigator.mediaDevices
    .enumerateDevices()
    .then((list) => list.filter((d) => d.kind === 'videoinput').length)
    .catch(() => 0);
}

export function stopStream(stream) {
  stream?.getTracks().forEach((t) => t.stop());
}

export function mediaError(err, type) {
  const what = type === 'video' ? 'microphone and camera' : 'microphone';
  switch (err?.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return `Chat needs your ${what} for this call. Allow it in your browser's site settings, then try again.`;
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return 'No microphone was found on this device. Connect one and try again.';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return `Your ${what} is being used by another app. Close it and try again.`;
    case 'Insecure':
    case 'SecurityError':
      return 'Calls need a secure (https) connection to this site.';
    default:
      return `Your ${what} could not be started. Check your device and try again.`;
  }
}
