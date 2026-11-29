import { z } from 'zod';

export const ROOM_CODE_REGEX = /^[a-z0-9]{3,4}(?:-[a-z0-9]{3,4}){2}$/;

export const signupSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(60),
  email: z.string().trim().email('Please provide a valid email address.').max(120).transform((v) => v.toLowerCase()),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address.').transform((v) => v.toLowerCase()),
  password: z.string().min(1, 'Password is required.').max(128),
});

export const createRoomSchema = z.object({
  title: z
    .string()
    .trim()
    .max(100, 'Room title must be 100 characters or fewer.')
    .optional()
    .transform((v) => (v && v.length > 0 ? v : 'Instant Meeting')),
  maxParticipants: z
    .number()
    .int()
    .min(0, 'maxParticipants must be 0 (unlimited) or at least 2.')
    .max(500)
    .refine((v) => v === 0 || v >= 2, {
      message: 'maxParticipants must be 0 (unlimited) or at least 2.',
    })
    .optional(),
  scheduledAt: z.string().datetime({ offset: true }).optional().nullable(),
  waitingRoomEnabled: z.boolean().optional().default(false),
});

export const updateRoomLimitSchema = z.object({
  maxParticipants: z
    .number()
    .int()
    .min(0)
    .max(500)
    .refine((v) => v === 0 || v >= 2, {
      message: 'maxParticipants must be 0 (unlimited) or at least 2.',
    }),
});

export const updatePlatformLimitsSchema = z.object({
  callingEnabled: z.boolean().optional(),
  defaultMaxParticipants: z
    .number()
    .int()
    .min(0)
    .max(500)
    .refine((v) => v === 0 || v >= 2, {
      message: 'defaultMaxParticipants must be 0 (unlimited) or at least 2.',
    })
    .optional(),
  defaultMaxDurationMinutes: z.number().int().min(0).max(1440).optional(),
});

export const roomCodeParamSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(ROOM_CODE_REGEX, 'Invalid room code format (expected xxx-yyyy-zzz).');

export const socketRoomJoinSchema = z.object({
  roomCode: roomCodeParamSchema,
  displayName: z.string().trim().min(1).max(60).optional(),
});

export const socketRoomCodeOnlySchema = z.object({
  roomCode: roomCodeParamSchema.optional(),
});
