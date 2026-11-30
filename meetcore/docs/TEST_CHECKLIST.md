# MeetCore Test Checklist

## Phase 1 (Setup, Auth, Rooms, Limits, One-Command Start)
- [ ] `npm run install:all` completes cleanly on Windows 11 + Node.js LTS without C++ compilers.
- [ ] `npm run dev` starts both `SERVER` (`http://localhost:4000`) and `CLIENT` (`http://localhost:5173`) concurrently.
- [ ] Starting the server on a busy port prints the clear `EADDRINUSE` PowerShell free-port command.
- [ ] `npm run test:all` passes TypeScript typechecks, Vite build, and `scripts/test-phase1.ts`:
  - [ ] Standalone signup/login works and first user gets `admin` role.
  - [ ] Django SimpleJWT (`user_id`, `token_type: "access"`) signed with `DJANGO_JWT_SECRET` authenticates via `/api/auth/me`.
  - [ ] Default 20-user room rejects the 21st participant with `ROOM_FULL`.
  - [ ] Per-room 10-user limit rejects the 11th participant with `ROOM_FULL`.
  - [ ] Unlimited room (`maxParticipants = 0`) allows 22+ participants.
  - [ ] Host leaving auto-promotes the next participant.
  - [ ] Empty room stays valid and rejoinable until permanently closed.
  - [ ] Invalid Socket.IO payloads are rejected by `zod`.
