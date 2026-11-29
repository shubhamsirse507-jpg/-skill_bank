import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { getDatabase } from '../db/database.js';

const SLUG_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/**
 * Generate a readable, shareable room slug formatted as xxx-yyyy-zzz.
 */
function generateRoomSlug() {
  const pickChars = (length) => {
    const bytes = crypto.randomBytes(length);
    let out = '';
    for (let i = 0; i < length; i += 1) {
      out += SLUG_ALPHABET[bytes[i] % SLUG_ALPHABET.length];
    }
    return out;
  };

  return `${pickChars(3)}-${pickChars(4)}-${pickChars(3)}`;
}

/**
 * Manage persistent room metadata (SQLite) and live room state (in-memory).
 */
class RoomManager {
  constructor() {
    this.liveRooms = new Map();
  }

  /**
   * Create a new meeting room in SQLite and return its serialized metadata.
   */
  createRoom({ title, hostUserId, waitingRoomEnabled = false, maxParticipants: requestedMax }) {
    const db = getDatabase();
    const createdAt = new Date().toISOString();
    const parsedMax = Number.parseInt(requestedMax || env.maxParticipants, 10);
    const maxParticipants =
      Number.isFinite(parsedMax) && parsedMax >= 2
        ? Math.min(parsedMax, env.maxParticipants, 10)
        : env.maxParticipants;

    let roomId = generateRoomSlug();
    while (db.prepare('SELECT id FROM rooms WHERE id = ?').get(roomId)) {
      roomId = generateRoomSlug();
    }

    db.prepare(
      `INSERT INTO rooms (id, title, host_user_id, max_participants, is_locked, waiting_room_enabled, created_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`
    ).run(roomId, title, hostUserId, maxParticipants, waitingRoomEnabled ? 1 : 0, createdAt);

    return {
      id: roomId,
      title,
      hostUserId,
      maxParticipants,
      isLocked: false,
      waitingRoomEnabled: Boolean(waitingRoomEnabled),
      participantCount: 0,
      isFull: false,
      createdAt,
    };
  }

  /**
   * Fetch persisted room metadata from SQLite.
   */
  getRoomRecord(roomId) {
    const db = getDatabase();
    const row = db
      .prepare(
        `SELECT id, title, host_user_id, max_participants, is_locked, waiting_room_enabled, created_at
         FROM rooms WHERE id = ?`
      )
      .get(roomId);

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      title: row.title,
      hostUserId: row.host_user_id,
      maxParticipants: Math.min(row.max_participants, env.maxParticipants),
      isLocked: Boolean(row.is_locked),
      waitingRoomEnabled: Boolean(row.waiting_room_enabled),
      createdAt: row.created_at,
    };
  }

  /**
   * Return room metadata combined with live participant count.
   */
  getRoomSummary(roomId) {
    const record = this.getRoomRecord(roomId);
    if (!record) {
      return null;
    }

    const liveRoom = this.liveRooms.get(roomId);
    const participantCount = liveRoom ? liveRoom.participants.size : 0;

    return {
      ...record,
      participantCount,
      isFull: participantCount >= record.maxParticipants,
    };
  }

  /**
   * Initialize or retrieve live room state from a persisted DB record.
   */
  ensureLiveRoom(record) {
    let liveRoom = this.liveRooms.get(record.id);
    if (!liveRoom) {
      liveRoom = {
        id: record.id,
        title: record.title,
        creatorUserId: record.hostUserId,
        maxParticipants: record.maxParticipants,
        isLocked: record.isLocked,
        waitingRoomEnabled: record.waitingRoomEnabled,
        participants: new Map(),
        waitingQueue: new Map(),
        messages: [],
      };
      this.liveRooms.set(record.id, liveRoom);
    }
    return liveRoom;
  }

  /**
   * Add a participant to a live room (or place them in the waiting room if enabled),
   * strictly enforcing room locks and the 10-user participant cap on the server.
   */
  joinRoom({ roomId, socketId, user, displayName, audioMuted = false, videoOff = false }) {
    const record = this.getRoomRecord(roomId);
    if (!record) {
      return {
        ok: false,
        code: 'ROOM_NOT_FOUND',
        error: 'Room not found. Check the link and try again.',
      };
    }

    const liveRoom = this.ensureLiveRoom(record);

    if (liveRoom.participants.has(socketId)) {
      return {
        ok: true,
        status: 'joined',
        room: this.serializeLiveRoom(liveRoom),
        participant: liveRoom.participants.get(socketId),
      };
    }

    if (liveRoom.isLocked) {
      return {
        ok: false,
        code: 'ROOM_LOCKED',
        error: 'This room is locked by the host.',
      };
    }

    if (liveRoom.participants.size >= liveRoom.maxParticipants) {
      return {
        ok: false,
        code: 'ROOM_FULL',
        error: `Room is full (maximum ${liveRoom.maxParticipants} participants allowed).`,
      };
    }

    // First active user in the room becomes Host immediately without waiting room.
    const isFirstParticipant = liveRoom.participants.size === 0;

    if (!isFirstParticipant && liveRoom.waitingRoomEnabled) {
      const waitingEntry = {
        socketId,
        userId: user.id,
        name: displayName,
        audioMuted: Boolean(audioMuted),
        videoOff: Boolean(videoOff),
        requestedAt: new Date().toISOString(),
      };
      liveRoom.waitingQueue.set(socketId, waitingEntry);

      return {
        ok: true,
        status: 'waiting',
        room: {
          id: liveRoom.id,
          title: liveRoom.title,
          maxParticipants: liveRoom.maxParticipants,
        },
        waitingEntry,
        waitingList: this.getWaitingList(roomId),
      };
    }

    const participant = {
      socketId,
      userId: user.id,
      name: displayName,
      role: isFirstParticipant ? 'host' : 'participant',
      audioMuted: Boolean(audioMuted),
      videoOff: Boolean(videoOff),
      handRaised: false,
      joinedAt: new Date().toISOString(),
    };

    liveRoom.participants.set(socketId, participant);

    return {
      ok: true,
      status: 'joined',
      room: this.serializeLiveRoom(liveRoom),
      participant,
    };
  }

  /**
   * Admit a waiting-room participant into the live room, enforcing the 10-user cap.
   */
  admitWaitingParticipant({ roomId, targetSocketId }) {
    const liveRoom = this.liveRooms.get(roomId);
    if (!liveRoom) {
      return { ok: false, code: 'ROOM_NOT_FOUND', error: 'Room is no longer active.' };
    }

    const waitingEntry = liveRoom.waitingQueue.get(targetSocketId);
    if (!waitingEntry) {
      return { ok: false, code: 'NOT_WAITING', error: 'User is no longer in the waiting room.' };
    }

    if (liveRoom.participants.size >= liveRoom.maxParticipants) {
      return {
        ok: false,
        code: 'ROOM_FULL',
        error: `Room is full (maximum ${liveRoom.maxParticipants} participants allowed).`,
      };
    }

    liveRoom.waitingQueue.delete(targetSocketId);

    const participant = {
      socketId: waitingEntry.socketId,
      userId: waitingEntry.userId,
      name: waitingEntry.name,
      role: 'participant',
      audioMuted: waitingEntry.audioMuted,
      videoOff: waitingEntry.videoOff,
      handRaised: false,
      joinedAt: new Date().toISOString(),
    };

    liveRoom.participants.set(targetSocketId, participant);

    return {
      ok: true,
      room: this.serializeLiveRoom(liveRoom),
      participant,
      waitingList: this.getWaitingList(roomId),
    };
  }

  /**
   * Remove a user from the waiting queue (on denial or disconnect).
   */
  removeWaitingParticipant(roomId, socketId) {
    const liveRoom = this.liveRooms.get(roomId);
    if (!liveRoom) {
      return null;
    }

    const entry = liveRoom.waitingQueue.get(socketId);
    if (!entry) {
      return null;
    }

    liveRoom.waitingQueue.delete(socketId);

    // Clean up room if nobody is inside and nobody is waiting.
    if (liveRoom.participants.size === 0 && liveRoom.waitingQueue.size === 0) {
      this.liveRooms.delete(roomId);
    }

    return {
      removedEntry: entry,
      waitingList: this.getWaitingList(roomId),
    };
  }

  getWaitingList(roomId) {
    const liveRoom = this.liveRooms.get(roomId);
    if (!liveRoom) {
      return [];
    }
    return Array.from(liveRoom.waitingQueue.values());
  }

  /**
   * Check whether two sockets are active participants in the same live room.
   */
  areInSameRoom(roomId, socketIdA, socketIdB) {
    const liveRoom = this.liveRooms.get(roomId);
    if (!liveRoom) {
      return false;
    }
    return liveRoom.participants.has(socketIdA) && liveRoom.participants.has(socketIdB);
  }

  /**
   * Update a participant's self-controlled media state (audioMuted / videoOff).
   */
  updateParticipantMediaState({ roomId, socketId, audioMuted, videoOff }) {
    const liveRoom = this.liveRooms.get(roomId);
    const participant = liveRoom?.participants.get(socketId);
    if (!participant) {
      return null;
    }

    if (typeof audioMuted === 'boolean') {
      participant.audioMuted = audioMuted;
    }
    if (typeof videoOff === 'boolean') {
      participant.videoOff = videoOff;
    }

    return participant;
  }

  /**
   * Toggle or set a participant's raised-hand state.
   */
  setParticipantHandRaised({ roomId, socketId, raised }) {
    const liveRoom = this.liveRooms.get(roomId);
    const participant = liveRoom?.participants.get(socketId);
    if (!participant) {
      return null;
    }

    participant.handRaised =
      typeof raised === 'boolean' ? raised : !participant.handRaised;
    return participant;
  }

  /**
   * Update participant role ('co-host' | 'participant') when authorized.
   */
  setParticipantRole({ roomId, targetSocketId, role }) {
    const liveRoom = this.liveRooms.get(roomId);
    const target = liveRoom?.participants.get(targetSocketId);
    if (!target) {
      return null;
    }

    target.role = role;
    return target;
  }

  /**
   * Update room lock or waiting-room flags in memory and SQLite.
   */
  updateRoomSettings({ roomId, isLocked, waitingRoomEnabled }) {
    const liveRoom = this.liveRooms.get(roomId);
    if (!liveRoom) {
      return null;
    }

    const db = getDatabase();
    if (typeof isLocked === 'boolean') {
      liveRoom.isLocked = isLocked;
      db.prepare('UPDATE rooms SET is_locked = ? WHERE id = ?').run(isLocked ? 1 : 0, roomId);
    }
    if (typeof waitingRoomEnabled === 'boolean') {
      liveRoom.waitingRoomEnabled = waitingRoomEnabled;
      db.prepare('UPDATE rooms SET waiting_room_enabled = ? WHERE id = ?').run(
        waitingRoomEnabled ? 1 : 0,
        roomId
      );
    }

    return {
      isLocked: liveRoom.isLocked,
      waitingRoomEnabled: liveRoom.waitingRoomEnabled,
    };
  }

  /**
   * Append a validated chat message to the live room history (capped at 100 entries).
   */
  addRoomMessage({ roomId, socketId, text }) {
    const liveRoom = this.liveRooms.get(roomId);
    const participant = liveRoom?.participants.get(socketId);
    if (!liveRoom || !participant) {
      return null;
    }

    const message = {
      id: crypto.randomUUID(),
      senderSocketId: socketId,
      senderUserId: participant.userId,
      senderName: participant.name,
      text,
      timestamp: new Date().toISOString(),
    };

    liveRoom.messages.push(message);
    if (liveRoom.messages.length > 100) {
      liveRoom.messages.shift();
    }

    return message;
  }

  /**
   * Get a participant entry by room and socketId.
   */
  getParticipant(roomId, socketId) {
    return this.liveRooms.get(roomId)?.participants.get(socketId) || null;
  }

  /**
   * Get all socket IDs of hosts and co-hosts in a room.
   */
  getModeratorSocketIds(roomId) {
    const liveRoom = this.liveRooms.get(roomId);
    if (!liveRoom) {
      return [];
    }
    return Array.from(liveRoom.participants.values())
      .filter((p) => p.role === 'host' || p.role === 'co-host')
      .map((p) => p.socketId);
  }

  /**
   * End a live meeting completely and return all participant and waiting socket IDs.
   */
  endRoom(roomId) {
    const liveRoom = this.liveRooms.get(roomId);
    if (!liveRoom) {
      return { participantSocketIds: [], waitingSocketIds: [] };
    }

    const participantSocketIds = Array.from(liveRoom.participants.keys());
    const waitingSocketIds = Array.from(liveRoom.waitingQueue.keys());
    this.liveRooms.delete(roomId);

    return { participantSocketIds, waitingSocketIds };
  }

  /**
   * Remove a participant from a live room, promote a new host if needed,
   * and clean up the room from memory when empty.
   */
  leaveRoom({ roomId, socketId }) {
    const liveRoom = this.liveRooms.get(roomId);
    if (!liveRoom) {
      return null;
    }

    const leavingParticipant = liveRoom.participants.get(socketId);
    if (!leavingParticipant) {
      return null;
    }

    liveRoom.participants.delete(socketId);

    if (liveRoom.participants.size === 0) {
      const remainingWaiting = Array.from(liveRoom.waitingQueue.keys());
      this.liveRooms.delete(roomId);
      return {
        roomId,
        removedParticipant: leavingParticipant,
        promotedHost: null,
        roomCleanedUp: true,
        participantCount: 0,
        orphanedWaitingSocketIds: remainingWaiting,
      };
    }

    let promotedHost = null;
    const hasHost = Array.from(liveRoom.participants.values()).some((p) => p.role === 'host');
    if (!hasHost) {
      const remaining = Array.from(liveRoom.participants.values());
      const nextHost =
        remaining.find((p) => p.role === 'co-host') || remaining[0];
      if (nextHost) {
        nextHost.role = 'host';
        promotedHost = nextHost;
      }
    }

    return {
      roomId,
      removedParticipant: leavingParticipant,
      promotedHost,
      roomCleanedUp: false,
      participantCount: liveRoom.participants.size,
      orphanedWaitingSocketIds: [],
    };
  }

  serializeLiveRoom(liveRoom) {
    return {
      id: liveRoom.id,
      title: liveRoom.title,
      maxParticipants: liveRoom.maxParticipants,
      isLocked: liveRoom.isLocked,
      waitingRoomEnabled: liveRoom.waitingRoomEnabled,
      participantCount: liveRoom.participants.size,
      participants: Array.from(liveRoom.participants.values()),
      messages: liveRoom.messages || [],
    };
  }
}

export const roomManager = new RoomManager();
