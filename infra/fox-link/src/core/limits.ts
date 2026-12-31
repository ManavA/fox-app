import type { LinkRate } from "@t3tools/shared/foxLink/protocol";

export interface Allowance {
  readonly connections: number;
  readonly rooms: number;
  /** Ends recorded for a room the relay did not know. */
  readonly ends: number;
  readonly messages: number;
  readonly bytes: number;
  readonly alerts: number;
}

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/**
 * What a device without an invite may send: at most 4,000 messages and 136 MiB in any one minute.
 * It is told this when it connects and stays below by itself.
 */
export const REGISTERED_RATE: LinkRate = {
  messagesPerSecond: 50,
  messagesAtOnce: 1_000,
  bytesPerSecond: 2 * MIB,
  bytesAtOnce: 16 * MIB,
};

/** Per UTC day. `all` is what keeps the whole service inside Cloudflare's free plan. */
export interface DailyLimits {
  readonly all: Allowance;
  /** One invite word. A leaked one must not use up the day for the others. */
  readonly invite: Allowance;
  readonly room: Allowance;
  /** A room of two devices that share only a pairing code. */
  readonly codeRoom: Allowance;
  readonly key: Allowance;
  /** In place of `key`: a key that registered itself, or a browser that its computer vouches for. */
  readonly registered: Allowance;
  readonly address: Allowance;
  /** All networks of one IPv6 /48. */
  readonly site: Allowance;
}
const NETWORK: Allowance = {
  connections: 3_000,
  rooms: 20,
  ends: 20,
  messages: 500_000,
  bytes: 20 * GIB,
  alerts: 500,
};
export const DAILY_LIMITS: DailyLimits = {
  all: {
    connections: 6_000,
    rooms: 500,
    ends: 200,
    messages: 1_000_000,
    bytes: 50 * GIB,
    alerts: 1_000,
  },
  invite: {
    connections: 2_000,
    rooms: 50,
    ends: 50,
    messages: 300_000,
    bytes: 15 * GIB,
    alerts: 300,
  },
  room: {
    connections: 1_200,
    rooms: 1,
    ends: 1,
    messages: 200_000,
    bytes: 5 * GIB,
    alerts: 200,
  },
  codeRoom: { connections: 100, rooms: 1, ends: 0, messages: 1_000, bytes: 4 * MIB, alerts: 0 },
  key: {
    connections: 1_800,
    rooms: 10,
    ends: 10,
    messages: 300_000,
    bytes: 10 * GIB,
    alerts: 300,
  },
  registered: {
    connections: 200,
    rooms: 10,
    ends: 10,
    messages: 100_000,
    bytes: 2 * GIB,
    alerts: 100,
  },
  address: NETWORK,
  site: NETWORK,
};
/** Every try of a key without an invite, with those of its guests and the ones after a short break. */
export const DIALS_PER_KEY = 1_000;
/** Of `all`, for pairs that are new today. The rest is kept for pairs that were here before. */
export const NEWCOMER_SHARE = 0.7;

/** A connection reports what it used after so much, and when it closes. */
export const PORTION = { messages: 512, bytes: 16 * MIB };

/** Every so many bytes, a reader is asked to show that it reads. */
export const MARK_BYTES = MIB;
/** More than all windows of an honest client together (16 MiB) with one mark on its way. */
export const MAX_UNREAD_BYTES = 24 * MIB;
/** With what replaced connections of the same device still hold. A device that changed networks fits. */
export const MAX_UNREAD_IN_ALL_BYTES = 48 * MIB;
/** After this, a replaced connection that never closed is not held against its device any more. */
export const REPLACED_COUNTS_MS = 3 * 60_000;
/** Of the 128 MiB a room has. It starts anew before unread bytes of all connections fill that. */
export const MAX_HELD_BYTES = 96 * MIB;

export const UTC_DAY_MS = 86_400_000;
export const CODE_ROOM_LIFE_MS = 10 * 60_000;
/** A computer that vouches uses one room for all codes of a day. */
export const DOOR_LIFE_MS = UTC_DAY_MS;
/** A device that comes back within this time is on the same line as before. */
export const SAME_LINE_MS = 10 * 60_000;
export const UNUSED_ROOM_LIFE_MS = 30 * UTC_DAY_MS;
export const ENDED_ROOM_LIFE_MS = 30 * UTC_DAY_MS;

export const dayOf = (now: number) => Math.floor(now / UTC_DAY_MS);
export const nextDayAt = (now: number) => (dayOf(now) + 1) * UTC_DAY_MS;
