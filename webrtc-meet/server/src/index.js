import http from 'node:http';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { Server as SocketIOServer } from 'socket.io';
import { env } from './config/env.js';
import { checkDatabaseHealth, closeDatabase, getDatabase } from './db/database.js';
import { mediasoupManager } from './media/mediasoupManager.js';
import { authenticateSocket, requireAuth } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import authRoutes from './routes/auth.js';
import roomRoutes from './routes/rooms.js';
import { registerHostHandlers } from './socket/hostHandlers.js';
import { registerInteractionHandlers } from './socket/interactionHandlers.js';
import { registerRoomHandlers } from './socket/roomHandlers.js';
import { registerSfuHandlers } from './socket/sfuHandlers.js';
import { registerWebrtcHandlers } from './socket/webrtcHandlers.js';
import { logger } from './utils/logger.js';

getDatabase();

const app = express();
const httpServer = http.createServer(app);

// Trust nginx reverse proxy so req.secure and client IP headers work over HTTPS.
app.set('trust proxy', 1);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || env.clientOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`Origin ${origin} is not allowed by CORS.`));
  },
  credentials: true,
};

app.use(cors(corsOptions));
app.use(express.json({ limit: '64kb' }));

function buildHealthPayload() {
  const dbOk = checkDatabaseHealth();
  return {
    ok: dbOk && mediasoupManager.workers.length > 0,
    status: dbOk ? 'healthy' : 'degraded',
    service: 'webrtc-meet-server',
    env: env.nodeEnv,
    uptimeSeconds: Math.floor(process.uptime()),
    dbOk,
    maxParticipants: env.maxParticipants,
    mediasoupWorkers: mediasoupManager.workers.length,
  };
}

app.get('/health', (_req, res) => {
  const payload = buildHealthPayload();
  return res.status(payload.ok ? 200 : 503).json(payload);
});

app.get('/api/health', (_req, res) => {
  const payload = buildHealthPayload();
  return res.status(payload.ok ? 200 : 503).json(payload);
});

app.get('/api/ice-servers', requireAuth, (_req, res) => {
  return res.status(200).json({ iceServers: env.iceServers });
});

app.use('/api/auth', authRoutes);
app.use('/api/rooms', roomRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

const io = new SocketIOServer(httpServer, {
  cors: corsOptions,
});

io.use(authenticateSocket);

io.on('connection', (socket) => {
  logger.debug('Socket connected', { socketId: socket.id, userId: socket.data.user?.id });
  registerRoomHandlers(io, socket);
  registerWebrtcHandlers(io, socket);
  registerSfuHandlers(io, socket);
  registerInteractionHandlers(io, socket);
  registerHostHandlers(io, socket);
});

httpServer.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    logger.error(`Port ${env.port} is already in use. Free it before starting the server.`);
    process.exit(1);
  }
  throw err;
});

async function start() {
  await mediasoupManager.init();

  httpServer.listen(env.port, () => {
    logger.info(
      `Server listening on port ${env.port} (${env.nodeEnv}, announcedIp=${env.mediasoup.announcedIp}, max=${env.maxParticipants})`
    );
  });
}

start().catch((err) => {
  logger.error('Startup failed', err.message);
  process.exit(1);
});

async function shutdown(signal) {
  logger.info(`Received ${signal}, shutting down gracefully...`);
  httpServer.closeAllConnections?.();
  io.close();
  httpServer.close(async () => {
    await mediasoupManager.shutdown();
    closeDatabase();
    process.exit(0);
  });
  setTimeout(async () => {
    await mediasoupManager.shutdown();
    closeDatabase();
    process.exit(1);
  }, 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
