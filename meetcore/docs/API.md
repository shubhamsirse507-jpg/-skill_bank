# MeetCore API Reference (Phase 1)

## Authentication
- `POST /api/auth/signup` — Register a standalone user (`name`, `email`, `password`). First user becomes `admin`.
- `POST /api/auth/login` — Authenticate standalone user and return `{ token, user }`.
- `GET /api/auth/me` — Validate either a MeetCore JWT or a Django SimpleJWT access token (`Authorization: Bearer <token>`).

## Rooms & Limits
- `GET /api/rooms/settings` — Return platform limits (`callingEnabled`, `defaultMaxParticipants`, `defaultMaxDurationMinutes`).
- `PATCH /api/rooms/settings` — Admin-only update of platform limits (`0 = unlimited`).
- `GET /api/rooms/mine` — List open rooms owned by the current user.
- `POST /api/rooms` — Create an instant or scheduled room (`title`, `maxParticipants`, `scheduledAt`).
- `GET /api/rooms/:code` — Fetch room metadata and live occupancy (`participantCount`, `isFull`, `isClosed`).
- `PATCH /api/rooms/:code/limit` — Host/Admin update per-room `maxParticipants` (`0 = unlimited`).
- `POST /api/rooms/:code/close` — Host/Admin permanently close a room link.

## Socket.IO Events (Zod-Validated)
- `room:join` `{ roomCode, displayName? }` — Join room; enforces `"Room is full"`, `ROOM_LOCKED`, `ROOM_CLOSED`, `CALLING_DISABLED`.
- `room:leave` `{ roomCode? }` — Leave room; auto-promotes co-host or longest-present participant if host leaves; preserves room link when empty.
- `room:end` `{ roomCode? }` — Host/Admin ends active session for all participants.
