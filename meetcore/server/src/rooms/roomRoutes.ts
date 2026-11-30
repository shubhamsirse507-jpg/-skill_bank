import { NextFunction, Response, Router } from 'express';
import { AuthenticatedRequest, requireAdmin, requireAuth } from '../auth/authRoutes.js';
import { rateLimiter } from '../utils/rateLimiter.js';
import {
  createRoomSchema,
  roomCodeParamSchema,
  updatePlatformLimitsSchema,
  updateRoomLimitSchema,
} from '../utils/schemas.js';
import { roomManager } from './roomManager.js';

export function createRoomRouter(): Router {
  const router = Router();

  router.get('/settings', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
    const settings = roomManager.getPlatformSettings();
    res.status(200).json({ settings });
  });

  router.patch('/settings', requireAuth, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
    const parsed = updatePlatformLimitsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings payload.' });
      return;
    }

    const settings = roomManager.updatePlatformSettings(parsed.data);
    res.status(200).json({ settings });
  });

  router.get('/mine', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const rooms = roomManager.listUserRooms(req.user!.id);
    res.status(200).json({ rooms });
  });

  router.post('/', requireAuth, (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const rate = rateLimiter.consume(`room-create:${req.user!.id}`, 30, 60_000);
      if (!rate.allowed) {
        res.status(429).json({ error: 'Too many room creation requests. Please wait.' });
        return;
      }

      const settings = roomManager.getPlatformSettings();
      if (!settings.callingEnabled) {
        res.status(403).json({ error: 'Calling is currently disabled by the platform administrator.' });
        return;
      }

      const parsed = createRoomSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room input.' });
        return;
      }

      const room = roomManager.createRoom({
        title: parsed.data.title,
        hostUserId: req.user!.id,
        maxParticipants: parsed.data.maxParticipants,
        scheduledAt: parsed.data.scheduledAt,
        waitingRoomEnabled: parsed.data.waitingRoomEnabled,
      });

      res.status(201).json({
        room: {
          ...room,
          sharePath: `/room/${room.code}`,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:code', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const parsed = roomCodeParamSchema.safeParse(req.params.code);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room code.' });
      return;
    }

    const summary = roomManager.getRoomSummary(parsed.data);
    if (!summary) {
      res.status(404).json({ error: 'Meeting room not found.' });
      return;
    }

    res.status(200).json({
      room: {
        ...summary,
        sharePath: `/room/${summary.code}`,
      },
    });
  });

  router.patch('/:code/limit', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const codeCheck = roomCodeParamSchema.safeParse(req.params.code);
    if (!codeCheck.success) {
      res.status(400).json({ error: 'Invalid room code.' });
      return;
    }

    const summary = roomManager.getRoomSummary(codeCheck.data);
    if (!summary) {
      res.status(404).json({ error: 'Meeting room not found.' });
      return;
    }

    if (summary.hostUserId !== req.user!.id && req.user!.role !== 'admin') {
      res.status(403).json({ error: 'Only the room owner or admin can update room limits.' });
      return;
    }

    const bodyCheck = updateRoomLimitSchema.safeParse(req.body);
    if (!bodyCheck.success) {
      res.status(400).json({ error: bodyCheck.error.issues[0]?.message || 'Invalid room limit.' });
      return;
    }

    const updated = roomManager.updateRoomLimit(codeCheck.data, bodyCheck.data.maxParticipants);
    res.status(200).json({ room: updated });
  });

  router.post('/:code/close', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const codeCheck = roomCodeParamSchema.safeParse(req.params.code);
    if (!codeCheck.success) {
      res.status(400).json({ error: 'Invalid room code.' });
      return;
    }

    const summary = roomManager.getRoomSummary(codeCheck.data);
    if (!summary) {
      res.status(404).json({ error: 'Meeting room not found.' });
      return;
    }

    if (summary.hostUserId !== req.user!.id && req.user!.role !== 'admin') {
      res.status(403).json({ error: 'Only the room owner or admin can permanently close this room.' });
      return;
    }

    const result = roomManager.closeRoomPermanently(codeCheck.data);
    res.status(200).json({ ok: result.closed, roomCode: codeCheck.data });
  });

  return router;
}
