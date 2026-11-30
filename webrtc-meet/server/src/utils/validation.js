const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROOM_ID_REGEX = /^[a-z0-9]{3,4}(?:-[a-z0-9]{3,4}){2}$/;

/**
 * Validate and normalize signup input fields.
 */
export function validateSignupInput(payload) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const name = typeof payload.name === 'string' ? payload.name.trim() : '';
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const password = typeof payload.password === 'string' ? payload.password : '';

  if (name.length < 2 || name.length > 60) {
    return { ok: false, error: 'Name must be between 2 and 60 characters.' };
  }
  if (!EMAIL_REGEX.test(email) || email.length > 120) {
    return { ok: false, error: 'Please provide a valid email address.' };
  }
  if (password.length < 8 || password.length > 128) {
    return { ok: false, error: 'Password must be between 8 and 128 characters.' };
  }

  return { ok: true, data: { name, email, password } };
}

/**
 * Validate and normalize login input fields.
 */
export function validateLoginInput(payload) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const password = typeof payload.password === 'string' ? payload.password : '';

  if (!EMAIL_REGEX.test(email)) {
    return { ok: false, error: 'Please provide a valid email address.' };
  }
  if (!password) {
    return { ok: false, error: 'Password is required.' };
  }

  return { ok: true, data: { email, password } };
}

/**
 * Validate room creation options.
 */
export function validateCreateRoomInput(payload) {
  if (payload !== undefined && payload !== null && typeof payload !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const rawTitle = payload && typeof payload.title === 'string' ? payload.title.trim() : '';
  if (rawTitle.length > 80) {
    return { ok: false, error: 'Room title must be 80 characters or fewer.' };
  }

  const waitingRoomEnabled = Boolean(payload?.waitingRoomEnabled);

  return {
    ok: true,
    data: {
      title: rawTitle || 'Instant Meeting',
      waitingRoomEnabled,
    },
  };
}

/**
 * Validate a shareable room code (e.g., "abc-defg-hij") or extract it safely.
 */
export function validateRoomId(rawRoomId) {
  if (typeof rawRoomId !== 'string') {
    return { ok: false, error: 'Room ID must be a string.' };
  }

  const roomId = rawRoomId.trim().toLowerCase();
  if (!ROOM_ID_REGEX.test(roomId)) {
    return { ok: false, error: 'Invalid room ID format.' };
  }

  return { ok: true, roomId };
}

/**
 * Validate display name passed on socket room join.
 */
export function validateDisplayName(rawName, fallbackName) {
  if (rawName === undefined || rawName === null || rawName === '') {
    return { ok: true, name: fallbackName };
  }
  if (typeof rawName !== 'string') {
    return { ok: false, error: 'Display name must be a string.' };
  }
  const trimmed = rawName.trim();
  if (trimmed.length < 1 || trimmed.length > 60) {
    return { ok: false, error: 'Display name must be between 1 and 60 characters.' };
  }
  return { ok: true, name: trimmed };
}
