import crypto from 'node:crypto';
import { AuthenticatedUser } from '../auth/jwtService.js';
import { env } from '../config/env.js';
import { getDatabase } from '../db/database.js';

const SLUG_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

function generateRoomCode(): string {
  const pick = (len: number) => {
    const bytes = crypto.randomBytes(len);
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += SLUG_ALPHABET[bytes[i] % SLUG_ALPHABET.length];
    }
    return out;
  };
  return `${pick(3)}-${pick(4)}-${pick(3)}`;
}

export interface PlatformSettings {
  callingEnabled: boolean;
  defaultMaxParticipants: number; // 0 = unlimited
  defaultMaxDurationMinutes: number; // 0 = unlimited (no time limit)
  updatedAt: string;
}

export interface RoomParticipant {
  socketId: string;
  userId: string;
  name: string;
  role: 'host' | 'co-host' | 'participant';
  joinedAt: string;
}

export interface RoomSummary {
  id: string;
  code: string;
  title: string;
  hostUserId: string;
  maxParticipants: number; // 0 = unlimited
  maxDurationMinutes: number; // 0 = unlimited
  scheduledAt: string | null;
  isLocked: boolean;
  waitingRoomEnabled: boolean;
  isClosed: boolean;
  participantCount: number;
  isFull: boolean;
  createdAt: string;
}

interface LiveRoom {
  code: string;
  title: string;
  ownerUserId: string;
  maxParticipants: number;
  maxDurationMinutes: number;
  isLocked: boolean;
  waitingRoomEnabled: boolean;
  participants: Map<string, RoomParticipant>;
}

class RoomManager {
  private liveRooms = new Map<string, LiveRoom>();

  getPlatformSettings(): PlatformSettings {
    const db = getDatabase();
    const row = db
      .prepare(
        `SELECT calling_enabled, default_max_participants, default_max_duration_minutes, updated_at
         FROM platform_settings WHERE id = 1`
      )
      .get();

    if (!row) {
      return {
        callingEnabled: true,
        defaultMaxParticipants: env.defaultMaxParticipants,
        defaultMaxDurationMinutes: env.defaultMaxDurationMinutes,
        updatedAt: new Date().toISOString(),
      };
    }

    return {
      callingEnabled: Boolean(row.calling_enabled),
      defaultMaxParticipants: Number(row.default_max_participants),
      defaultMaxDurationMinutes: Number(row.default_max_duration_minutes),
      updatedAt: String(row.updated_at),
    };
  }

  updatePlatformSettings(patch: {
    callingEnabled?: boolean;
    defaultMaxParticipants?: number;
    defaultMaxDurationMinutes?: number;
  }): PlatformSettings {
    const current = this.getPlatformSettings();
    const next: PlatformSettings = {
      callingEnabled:
        typeof patch.callingEnabled === 'boolean' ? patch.callingEnabled : current.callingEnabled,
      defaultMaxParticipants:
        typeof patch.defaultMaxParticipants === 'number'
          ? patch.defaultMaxParticipants
          : current.defaultMaxParticipants,
      defaultMaxDurationMinutes:
        typeof patch.defaultMaxDurationMinutes === 'number'
          ? patch.defaultMaxDurationMinutes
          : current.defaultMaxDurationMinutes,
      updatedAt: new Date().toISOString(),
    };

    const db = getDatabase();
    db.prepare(
      `UPDATE platform_settings
       SET calling_enabled = ?, default_max_participants = ?, default_max_duration_minutes = ?, updated_at = ?
       WHERE id = 1`
    ).run(
      next.callingEnabled ? 1 : 0,
      next.defaultMaxParticipants,
      next.defaultMaxDurationMinutes,
      next.updatedAt
    );

    return next;
  }

  createRoom(input: {
    title: string;
    hostUserId: string;
    maxParticipants?: number;
    scheduledAt?: string | null;
    waitingRoomEnabled?: boolean;
  }): RoomSummary {
    const db = getDatabase();
    const settings = this.getPlatformSettings();
    const maxParticipants =
      typeof input.maxParticipants === 'number'
        ? input.maxParticipants
        : settings.defaultMaxParticipants;
    const maxDurationMinutes = settings.defaultMaxDurationMinutes;
    const createdAt = new Date().toISOString();
    const id = crypto.randomUUID();

    let code = generateRoomCode();
    while (db.prepare('SELECT id FROM rooms WHERE code = ?').get(code)) {
      code = generateRoomCode();
    }

    db.prepare(
      `INSERT INTO rooms (
        id, code, title, host_user_id, max_participants, max_duration_minutes,
        scheduled_at, is_locked, waiting_room_enabled, is_closed, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?)`
    ).run(
      id,
      code,
      input.title,
      input.hostUserId,
      maxParticipants,
      maxDurationMinutes,
      input.scheduledAt || null,
      input.waitingRoomEnabled ? 1 : 0,
      createdAt
    );

    return {
      id,
      code,
      title: input.title,
      hostUserId: input.hostUserId,
      maxParticipants,
      maxDurationMinutes,
      scheduledAt: input.scheduledAt || null,
      isLocked: false,
      waitingRoomEnabled: Boolean(input.waitingRoomEnabled),
      isClosed: false,
      participantCount: 0,
      isFull: false,
      createdAt,
    };
  }

  listUserRooms(hostUserId: string): RoomSummary[] {
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT id, code, title, host_user_id, max_participants, max_duration_minutes,
                scheduled_at, is_locked, waiting_room_enabled, is_closed, created_at
         FROM rooms
         WHERE host_user_id = ? AND is_closed = 0
         ORDER BY created_at DESC
         LIMIT 25`
      )
      .all(hostUserId);

    return rows.map((row) => this.mapRowToSummary(row));
  }

  getRoomSummary(roomCode: string): RoomSummary | null {
    const db = getDatabase();
    const row = db
      .prepare(
        `SELECT id, code, title, host_user_id, max_participants, max_duration_minutes,
                scheduled_at, is_locked, waiting_room_enabled, is_closed, created_at
         FROM rooms WHERE code = ?`
      )
      .get(roomCode);

    if (!row) {
      return null;
    }

    return this.mapRowToSummary(row);
  }

  updateRoomLimit(roomCode: string, maxParticipants: number): RoomSummary | null {
    const db = getDatabase();
    const existing = this.getRoomSummary(roomCode);
    if (!existing) {
      return null;
    }

    db.prepare('UPDATE rooms SET max_participants = ? WHERE code = ?').run(
      maxParticipants,
      roomCode
    );

    const live = this.liveRooms.get(roomCode);
    if (live) {
      live.maxParticipants = maxParticipants;
    }

    return this.getRoomSummary(roomCode);
  }

  closeRoomPermanently(roomCode: string): {
    closed: boolean;
    affectedSocketIds: string[];
  } {
    const db = getDatabase();
    const res = db.prepare('UPDATE rooms SET is_closed = 1 WHERE code = ?').run(roomCode);
    const live = this.liveRooms.get(roomCode);
    const affectedSocketIds = live ? Array.from(live.participants.keys()) : [];
    this.liveRooms.delete(roomCode);

    return {
      closed: res.changes > 0,
      affectedSocketIds,
    };
  }

  joinRoom(input: {
    roomCode: string;
    socketId: string;
    user: AuthenticatedUser;
    displayName: string;
  }):
    | {
        ok: true;
        room: RoomSummary & { participants: RoomParticipant[] };
        participant: RoomParticipant;
      }
    | { ok: false; code: string; error: string } {
    const settings = this.getPlatformSettings();
    if (!settings.callingEnabled) {
      return {
        ok: false,
        code: 'CALLING_DISABLED',
        error: 'Calling is currently disabled by the platform administrator.',
      };
    }

    const summary = this.getRoomSummary(input.roomCode);
    if (!summary) {
      return {
        ok: false,
        code: 'ROOM_NOT_FOUND',
        error: 'Meeting room not found. Check the code or link and try again.',
      };
    }

    if (summary.isClosed) {
      return {
        ok: false,
        code: 'ROOM_CLOSED',
        error: 'This room has been permanently closed by the host.',
      };
    }

    let live = this.liveRooms.get(input.roomCode);
    if (!live) {
      live = {
        code: summary.code,
        title: summary.title,
        ownerUserId: summary.hostUserId,
        maxParticipants: summary.maxParticipants,
        maxDurationMinutes: summary.maxDurationMinutes,
        isLocked: summary.isLocked,
        waitingRoomEnabled: summary.waitingRoomEnabled,
        participants: new Map(),
      };
      this.liveRooms.set(input.roomCode, live);
    }

    const alreadyIn = live.participants.get(input.socketId);
    if (alreadyIn) {
      return {
        ok: true,
        room: {
          ...summary,
          participantCount: live.participants.size,
          isFull: live.maxParticipants > 0 && live.participants.size >= live.maxParticipants,
          participants: Array.from(live.participants.values()),
        },
        participant: alreadyIn,
      };
    }

    if (live.isLocked) {
      return {
        ok: false,
        code: 'ROOM_LOCKED',
        error: 'This room is locked by the host.',
      };
    }

    if (live.maxParticipants > 0 && live.participants.size >= live.maxParticipants) {
      return {
        ok: false,
        code: 'ROOM_FULL',
        error: `Room is full (maximum ${live.maxParticipants} participants allowed).`,
      };
    }

    const isFirstParticipant = live.participants.size === 0;
    const participant: RoomParticipant = {
      socketId: input.socketId,
      userId: input.user.id,
      name: input.displayName,
      role: isFirstParticipant ? 'host' : 'participant',
      joinedAt: new Date().toISOString(),
    };

    live.participants.set(input.socketId, participant);

    return {
      ok: true,
      room: {
        ...summary,
        participantCount: live.participants.size,
        isFull: live.maxParticipants > 0 && live.participants.size >= live.maxParticipants,
        participants: Array.from(live.participants.values()),
      },
      participant,
    };
  }

  /**
   * Remove a leaving participant, auto-promote a co-host or longest-present user
   * if the host left, and clean up memory when empty while keeping the room link valid.
   */
  leaveRoom(roomCode: string, socketId: string): {
    removed: RoomParticipant;
    promotedHost: RoomParticipant | null;
    participantCount: number;
    roomEmptied: boolean;
  } | null {
    const live = this.liveRooms.get(roomCode);
    if (!live) {
      return null;
    }

    const removed = live.participants.get(socketId);
    if (!removed) {
      return null;
    }

    live.participants.delete(socketId);

    if (live.participants.size === 0) {
      // Clear live memory; persisted SQLite room remains open so users can rejoin later.
      this.liveRooms.delete(roomCode);
      return {
        removed,
        promotedHost: null,
        participantCount: 0,
        roomEmptied: true,
      };
    }

    let promotedHost: RoomParticipant | null = null;
    const stillHasHost = Array.from(live.participants.values()).some((p) => p.role === 'host');
    if (!stillHasHost) {
      const remaining = Array.from(live.participants.values());
      const nextHost =
        remaining.find((p) => p.role === 'co-host') || remaining[0];
      if (nextHost) {
        nextHost.role = 'host';
        promotedHost = nextHost;
      }
    }

    return {
      removed,
      promotedHost,
      participantCount: live.participants.size,
      roomEmptied: false,
    };
  }

  endMeeting(roomCode: string, actorSocketId: string, actorUser: AuthenticatedUser):
    | { ok: true; affectedSocketIds: string[] }
    | { ok: false; code: string; error: string } {
    const live = this.liveRooms.get(roomCode);
    if (!live) {
      return { ok: false, code: 'ROOM_NOT_ACTIVE', error: 'No active meeting found.' };
    }

    const actor = live.participants.get(actorSocketId);
    const isAuthorized = actor?.role === 'host' || actorUser.role === 'admin';
    if (!isAuthorized) {
      return { ok: false, code: 'FORBIDDEN', error: 'Only the Host or Admin can end the meeting for all.' };
    }

    const affectedSocketIds = Array.from(live.participants.keys());
    this.liveRooms.delete(roomCode);

    return { ok: true, affectedSocketIds };
  }

  getParticipant(roomCode: string, socketId: string): RoomParticipant | null {
    return this.liveRooms.get(roomCode)?.participants.get(socketId) || null;
  }

  private mapRowToSummary(row: Record<string, unknown>): RoomSummary {
    const code = String(row.code);
    const maxParticipants = Number(row.max_participants);
    const live = this.liveRooms.get(code);
    const participantCount = live ? live.participants.size : 0;

    return {
      id: String(row.id),
      code,
      title: String(row.title),
      hostUserId: String(row.host_user_id),
      maxParticipants,
      maxDurationMinutes: Number(row.max_duration_minutes),
      scheduledAt: row.scheduled_at ? String(row.scheduled_at) : null,
      isLocked: live ? live.isLocked : Boolean(row.is_locked),
      waitingRoomEnabled: live ? live.waitingRoomEnabled : Boolean(row.waiting_room_enabled),
      isClosed: Boolean(row.is_closed),
      participantCount,
      isFull: maxParticipants > 0 && participantCount >= maxParticipants,
      createdAt: String(row.created_at),
    };
  }
}

export const roomManager = new RoomManager();
