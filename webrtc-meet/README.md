# MeetCore — Self-Hosted WebRTC Video Conferencing

Self-hosted video conferencing built with Node.js, Express, Socket.IO, SQLite (`better-sqlite3`), React (Vite), and `mediasoup` (added in Phases 2–3).

## Current Progress
- **Phase 1 (Complete):** JWT signup/login (`better-sqlite3` / `node:sqlite`), room creation with shareable links, Socket.IO room join/leave, server-enforced 10-participant limit, empty room cleanup, and automated 10-user simulation script.
- **Phase 2 (Complete):** Pre-join camera/mic preview & device check, 2-user end-to-end WebRTC video/audio call with STUN/TURN config, active-speaker highlight, mic/camera mute sync, and live device switching.
- **Phase 3 (Complete):** `mediasoup` SFU worker pool, per-room `Router`, send/recv `WebRtcTransport`, `mediasoup-client` multi-user streaming (up to 10 participants), and SFU verification script.
- **Phase 4 (Complete):** Live room chat (sender name, timestamp, unread badge, emoji picker), quick floating reactions (`👍 ❤️ 😂 👏 🎉`), raise hand indicator, and live participant list panel.
- **Phase 5 (Complete):** Server-enforced Host & Co-Host permissions (remote mute, camera off, remove participant, lock room, promote co-host, end meeting for all) and optional Waiting Room (admit/deny).
- **Upcoming:** Phase 6 (screen share & polish), Phase 7 (Docker, nginx, coturn, VPS SSL guide).

---

## Project Structure (Phase 1)
```text
webrtc-meet/
├── server/
│   ├── scripts/
│   │   └── simulate-10-users.mjs   # Verifies 10-user join + 11th rejection
│   ├── src/
│   │   ├── config/env.js
│   │   ├── db/database.js
│   │   ├── middleware/
│   │   ├── rooms/roomManager.js
│   │   ├── routes/
│   │   ├── socket/roomHandlers.js
│   │   ├── utils/validation.js
│   │   └── index.js
│   ├── .env.example
│   └── package.json
└── client/
    ├── src/
    │   ├── api/client.js
    │   ├── context/AuthContext.jsx
    │   ├── pages/
    │   ├── styles/global.css
    │   ├── App.jsx
    │   └── main.jsx
    ├── .env.example
    └── package.json
```

---

## Environment Configuration

### `server/.env` (see `server/.env.example`)
```env
PORT=4000
NODE_ENV=development
CLIENT_ORIGIN=http://localhost:5173,http://127.0.0.1:5173
JWT_SECRET=replace-with-a-long-random-secret-in-production
JWT_EXPIRES_IN=7d
DB_PATH=./data/meet.sqlite
MAX_PARTICIPANTS=10
```

### `client/.env` (see `client/.env.example`)
```env
VITE_API_URL=http://localhost:4000
VITE_SOCKET_URL=http://localhost:4000
```

---

## Running Locally (Phase 1)

### 1. Install dependencies
```powershell
cd "webrtc-meet\server"
npm install

cd "..\client"
npm install
```

### 2. Start the backend server (Terminal 1)
```powershell
cd "webrtc-meet\server"
npm run dev
```

### 3. Run the 10-user room limit simulation test (Terminal 2)
```powershell
cd "webrtc-meet\server"
npm run test:limit
```

### 4. Start the React frontend (Terminal 3)
```powershell
cd "webrtc-meet\client"
npm run dev
```
Open `http://localhost:5173` in your browser.

---

## Phase 1 Test Checklist
- [ ] `GET http://localhost:4000/api/health` returns `{ "ok": true, "phase": 2, "maxParticipants": 10 }`.
- [ ] Signup creates a user and returns a JWT; duplicate email returns HTTP `409`.
- [ ] Login with wrong password returns HTTP `401`; valid login persists across page refresh via `/api/auth/me`.
- [ ] Creating a room generates a `xxx-yyyy-zzz` slug and a shareable `/room/:roomId` URL.
- [ ] Opening the shareable link in a second browser/incognito window prompts login and redirects straight into the room, assigning the first user `Host` and the second user `Participant`.
- [ ] `npm run test:limit` passes: users 1–10 join successfully, user 11 is rejected by the server with `ROOM_FULL` (`Room is full`), and disconnecting all users resets live room `participantCount` to `0`.

---

## Phase 2 Test Checklist (2-User Video Call)
1. **Automated signaling test:**
   ```powershell
   cd "webrtc-meet\server"
   npm run test:phase2
   ```
   Expected: `PASS: Phase 2 WebRTC signaling verification succeeded.`
2. **Pre-join screen:** Open `http://localhost:5173`, create/join a room, verify camera preview, mic level meter, display name input, and camera/mic/speaker selectors work before clicking **Join Meeting**.
3. **2-user end-to-end call:** Open the shareable room link in a second browser/incognito window (or on a phone on your LAN), join as a second user, and verify:
   - Both video tiles appear in a responsive 2-up layout (stacked on mobile).
   - Audio and video stream live between both peers with active-speaker border highlight.
   - Mute/Unmute and Start/Stop Video buttons update both local tracks and remote tile status icons.
   - Switching devices via the **Devices** popover updates the stream without dropping the call.
   - Clicking **Leave** or closing a tab removes the remote tile immediately.

---

## Phase 3 Test Checklist (`mediasoup` SFU Multi-User)
1. **Install SFU packages:**
   ```powershell
   cd "webrtc-meet\server"; npm install
   cd "..\client"; npm install
   ```
2. **Verify `mediasoup` worker, router, and transport creation:**
   ```powershell
   cd "webrtc-meet\server"
   npm run test:phase3
   ```
   Expected: `PASS: Phase 3 mediasoup SFU verification succeeded.`
3. **Multi-tab / multi-device browser test:**
   - Open the same room link in 3+ browser windows/devices.
   - Verify header shows `SFU Connected` and `3 / 10`.
   - Confirm each participant sends 1 upstream audio/video connection and receives all other participants through `mediasoup`.
   - Close one tab and confirm its tile and remote tracks disappear cleanly.

---

## Phase 4 Test Checklist (Chat, Reactions, Raise Hand, Participant List)
1. **Run Phase 4 automated test:**
   ```powershell
   cd "webrtc-meet\server"
   npm run test:phase4
   ```
   Expected: `PASS: Phase 4 chat, reactions & raise hand verification succeeded.`
2. **Test in browser across 2+ tabs:**
   - Send chat messages with emojis from the emoji picker; verify sender name and timestamp render and the unread badge increments when the Chat panel is closed.
   - Click **React** (`👍 ❤️ 😂 👏 🎉`) and confirm the emoji floats over the sender's video tile for all participants.
   - Click **Raise Hand** and confirm the hand indicator appears on both the video tile and the **People** panel.
   - Open the **People** panel and confirm mic/camera status, Host badge, and raised hands update in real time.

---

## Phase 5 Test Checklist (Host Controls & Waiting Room)
1. **Run Phase 5 automated test:**
   ```powershell
   cd "webrtc-meet\server"
   npm run test:phase5
   ```
   Expected: `PASS: Phase 5 host permissions & waiting room verification succeeded.`
2. **Test in browser:**
   - Join as Host (first user) and open **People** panel: verify **Lock Room**, **Waiting Room**, and **End Meeting for Everyone** controls appear only for Host/Co-Host.
   - Join as a second user: verify they cannot see host controls and test **Mute**, **Cam Off**, **Co-Host**, and **Remove** from the Host tab.
   - Enable **Waiting Room** and join with a third user: verify the waiting screen appears until the Host clicks **Admit** or **Deny**.
   - Click **End Meeting for Everyone** as Host and confirm all participants are exited cleanly.
