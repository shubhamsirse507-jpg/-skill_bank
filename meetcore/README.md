# MeetCore — Self-Hosted WebRTC Video Conferencing

A self-hosted alternative to Zoom / Google Meet built with TypeScript, Node.js, Express, Socket.IO, `mediasoup`, React, Vite, Tailwind CSS, and Zustand.

## Windows 11 Prerequisites
- **Node.js v22 LTS** (or v24/v26 — uses built-in `node:sqlite`, zero compiler required for Phase 1)
- **Python 3.11+** (needed in Phase 3+ if `mediasoup` builds from source; prebuilt binaries are used when available)
- Ensure `C:\Program Files\nodejs` is on your Windows `PATH`.

## Folder Structure
```text
meetcore/
├── server/          # Node.js + TypeScript backend (auth, rooms, signaling, sfu, db, utils)
├── client/          # React + Vite + TypeScript + Tailwind + Zustand frontend
├── deploy/          # Docker, nginx, coturn configs (Phase 11)
├── docs/            # Architecture Mermaid diagram, API docs, test checklist
└── package.json     # One-command root dev & test:all scripts
```

## Phase 1 Setup & Run (Windows PowerShell)

1. **Install dependencies (root, server, client):**
   ```powershell
   cd "C:\Users\Umair Ansari\Downloads\-skill_bank-main (1)\-skill_bank-main\meetcore"
   npm install
   npm run install:all
   ```
   *(If npm 11 skips `esbuild` install scripts in `client`, run `node client/node_modules/esbuild/install.js` once.)*

2. **Start both server (`:4000`) and client (`:5173`) with ONE command:**
   ```powershell
   npm run dev
   ```
   Open `http://localhost:5173` in your browser.

3. **Run all Phase 1 checks & 10/20/unlimited simulations** (while `npm run dev` or the server is running on `:4000`):
   ```powershell
   npm run test:all
   ```

## Network / LAN / Production IP Note
- Localhost testing uses `MEDIASOUP_ANNOUNCED_IP=127.0.0.1` in `server/.env`.
- To test from phones or other PCs on your Wi-Fi, set `MEDIASOUP_ANNOUNCED_IP` to your PC's LAN IPv4 address.
- In production, set `MEDIASOUP_ANNOUNCED_IP` to your VPS public IP.
