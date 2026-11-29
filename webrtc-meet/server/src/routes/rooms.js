import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { roomManager } from '../rooms/roomManager.js';
import { callRateLimiter } from '../utils/rateLimiter.js';
import { validateCreateRoomInput, validateRoomId } from '../utils/validation.js';

const router = Router();

/**
 * POST /api/rooms
 * Create a new room owned by the authenticated user and return shareable link info.
 * Enforces Django calling permissions and rate limits on the server.
 */
router.post('/', requireAuth, (req, res, next) => {
  try {
    const rate = callRateLimiter.consume(`create:${req.user.id}`, 20, 60_000);
    if (!rate.allowed) {
      return res.status(429).json({ error: 'Too many room creation requests. Please wait a moment.' });
    }

    const perms = req.user.callPermissions;
    if (perms) {
      if (!perms.calling_enabled) {
        return res.status(403).json({ error: 'Calling is currently disabled by the platform admin.' });
      }
      if (perms.is_blocked || !perms.can_call) {
        return res.status(403).json({
          error: perms.block_reason || 'You do not have permission to start calls.',
        });
      }
      if (!perms.can_host) {
        return res.status(403).json({ error: 'Your role does not permit hosting new call rooms.' });
      }
    }

    const validation = validateCreateRoomInput(req.body);
    if (!validation.ok) {
      return res.status(400).json({ error: validation.error });
    }

    const room = roomManager.createRoom({
      title: validation.data.title,
      hostUserId: req.user.id,
      waitingRoomEnabled: validation.data.waitingRoomEnabled,
      maxParticipants: perms?.max_participants,
    });

    return res.status(201).json({
      room: {
        ...room,
        sharePath: `/room/${room.id}`,
      },
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/rooms/:roomId
 * Fetch room details and current live participant count.
 */
router.get('/:roomId', requireAuth, (req, res, next) => {
  try {
    const roomCheck = validateRoomId(req.params.roomId);
    if (!roomCheck.ok) {
      return res.status(400).json({ error: roomCheck.error });
    }

    const summary = roomManager.getRoomSummary(roomCheck.roomId);
    if (!summary) {
      return res.status(404).json({ error: 'Room not found.' });
    }

    return res.status(200).json({
      room: {
        ...summary,
        sharePath: `/room/${summary.id}`,
      },
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
