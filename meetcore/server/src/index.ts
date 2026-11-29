import http from 'node:http';
import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { Server as SocketIOServer } from 'socket.io';
import { createAuthRouter } from './auth/authRoutes.js';
import { verifyAnyAuthToken } from './auth/jwtService.js';
import { env } from './config/env.js';
import { closeDatabase, getDatabase } from './db/database.js';
import { createRoomRouter } from './rooms/roomRoutes.js';
import { roomManager } from './rooms/roomManager.js';
import { registerRoomHandlers } from './signaling/roomHandlers.js';

getDatabase();

const app = express();
const httpServer = http.createServer(app);

// Trust nginx reverse proxy for secure cookies and correct client IP
app.set('trust proxy', 1);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    if (!origin || env.clientOrigins.includes(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error(`Origin ${origin} is not allowed by CORS.`));
  },
  credentials: true,
};

app.use(cors(corsOptions));
app.use(express.json({ limit: '64kb' }));

// ── Health endpoints ─────────────────────────────────────────────────────────
function buildHealth() {
  const settings = roomManager.getPlatformSettings();
  return {
    ok: true,
    service: 'meetcore-server',
    phase: 1,
    env: env.nodeEnv,
    uptimeSeconds: Math.floor(process.uptime()),
    limits: {
      defaultMaxParticipants: settings.defaultMaxParticipants,
      defaultMaxDurationMinutes: settings.defaultMaxDurationMinutes,
      callingEnabled: settings.callingEnabled,
    },
  };
}

app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json(buildHealth());
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.status(200).json(buildHealth());
});

// ICE servers endpoint — client fetches this on startup
app.get('/api/ice-servers', (_req: Request, res: Response) => {
  res.status(200).json({ iceServers: env.iceServers });
});

app.use('/api/auth', createAuthRouter());
app.use('/api/rooms', createRoomRouter());

app.use((req: Request, res: Response) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
  if (err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Malformed JSON body.' });
    return;
  }
  console.error('[HTTP Error]', err);
  res.status(err.status || 500).json({
    error: err.status && err.status < 500 ? err.message : 'Internal server error.',
  });
});

const io = new SocketIOServer(httpServer, {
  cors: corsOptions,
});

io.use(async (socket, next) => {
  const authToken = socket.handshake.auth?.token;
  const headerAuth = socket.handshake.headers?.authorization || '';
  const bearerToken = headerAuth.startsWith('Bearer ') ? headerAuth.slice(7).trim() : '';
  const token = typeof authToken === 'string' && authToken ? authToken : bearerToken;

  const user = await verifyAnyAuthToken(token);
  if (!user) {
    next(new Error('Unauthorized: valid JWT token required.'));
    return;
  }

  socket.data.user = user;
  next();
});

io.on('connection', (socket) => {
  registerRoomHandlers(io, socket);
});

httpServer.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n[ERROR] Port ${env.port} is already in use.`);
    console.error('Free port on Windows PowerShell and retry:');
    console.error(
      `  Get-NetTCPConnection -LocalPort ${env.port} -State Listen -ErrorAction SilentlyContinue | Where-Object OwningProcess -gt 0 | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force }\n`
    );
    process.exit(1);
  }
  throw err;
});

httpServer.listen(env.port, () => {
  const settings = roomManager.getPlatformSettings();
  if (env.isProduction && (env.clientOrigins.length === 0)) {
    console.warn('[WARN] CLIENT_ORIGIN is not set in production. CORS will block all browser requests!');
  }
  console.log(
    `[MeetCore] Server listening on port ${env.port} (${env.nodeEnv}, defaultMaxParticipants=${settings.defaultMaxParticipants})`
  );
});

async function shutdown(signal: string): Promise<void> {
  console.log(`[MeetCore] Received ${signal}, shutting down gracefully...`);
  httpServer.closeAllConnections?.();
  io.close();
  httpServer.close(() => {
    closeDatabase();
    process.exit(0);
  });
  setTimeout(() => {
    closeDatabase();
    process.exit(1);
  }, 3000).unref();
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
