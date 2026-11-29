// In production (behind nginx), leave VITE_API_URL and VITE_SOCKET_URL empty so the
// browser uses relative paths ("/api/…") which nginx proxies to the Node server.
// In development, Vite's devServer proxy handles /api and /socket.io automatically.
const API_URL = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
const SOCKET_URL = (import.meta.env.VITE_SOCKET_URL ?? API_URL).replace(/\/$/, '');

export { API_URL, SOCKET_URL };

/**
 * Perform a JSON HTTP request against the backend API.
 */
export async function apiRequest(path, { method = 'GET', body, token } = {}) {
  const headers = {
    'Content-Type': 'application/json',
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Request failed with status ${response.status}`);
    error.status = response.status;
    throw error;
  }

  return data;
}
