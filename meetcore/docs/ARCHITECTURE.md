# MeetCore Architecture

```mermaid
flowchart LR
  Browser["React + Vite + Tailwind Client (Port 5173)"]
  Django["Django Platform (-skill_bank, SimpleJWT)"]
  Server["Node.js + TypeScript Server (Port 4000)"]
  SQLite["SQLite (node:sqlite) / Postgres"]
  SFU["mediasoup SFU Workers (UDP/TCP 40000-40100)"]
  Turn["coturn STUN/TURN (443/TCP + 3478)"]

  Browser <-->|"HTTPS / REST + Socket.IO"| Server
  Browser <-->|"WebRTC RTP/RTCP"| SFU
  Browser <-->|"TURN/STUN"| Turn
  Django -->|"Shared SimpleJWT Secret + Settings API"| Server
  Server <--> SQLite
  Server --> SFU
```
