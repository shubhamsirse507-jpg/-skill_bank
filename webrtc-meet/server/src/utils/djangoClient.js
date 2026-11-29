import { env } from '../config/env.js';

/**
 * Fetch live user profile and server-enforced calling permissions from Django
 * by forwarding the user's SimpleJWT access token.
 */
export async function fetchDjangoUserPermissions(rawAccessToken) {
  const response = await fetch(`${env.djangoApiUrl}/api/v1/calling/permissions/`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${rawAccessToken}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    const err = new Error(errBody?.detail || errBody?.error || 'Django permission check failed.');
    err.status = response.status;
    throw err;
  }

  return response.json();
}

/**
 * Fetch platform-wide calling settings from Django using the shared internal secret.
 */
export async function fetchDjangoCallSettings() {
  const response = await fetch(`${env.djangoApiUrl}/api/v1/calling/settings/`, {
    method: 'GET',
    headers: {
      'X-Internal-Secret': env.internalCallingSecret,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) {
    throw new Error(`Django settings fetch failed (${response.status})`);
  }

  const data = await response.json();
  return data.settings;
}
