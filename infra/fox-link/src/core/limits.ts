export interface Allowance {
  readonly connections: number;
  readonly rooms: number;
  readonly messages: number;
  readonly bytes: number;
  readonly alerts: number;
}

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** Per UTC day. `all` is what keeps the whole service inside Cloudflare's free plan. */
export interface DailyLimits {
  readonly all: Allowance;
  readonly room: Allowance;
  readonly key: Allowance;
  readonly address: Allowance;
}
export const DAILY_LIMITS: DailyLimits = {
  all: { connections: 8_000, rooms: 500, messages: 1_000_000, bytes: 50 * GIB, alerts: 2_000 },
  room: { connections: 300, rooms: 1, messages: 200_000, bytes: 5 * GIB, alerts: 200 },
  key: { connections: 600, rooms: 10, messages: 300_000, bytes: 10 * GIB, alerts: 300 },
  address: { connections: 1_000, rooms: 20, messages: 500_000, bytes: 20 * GIB, alerts: 500 },
};

/** A connection takes its messages and bytes from the day in portions, so most messages cost no lookup. */
export const LEASE = { messages: 512, bytes: 16 * MIB };
/** All that two devices need to pair, for each of them. It is not renewed. */
export const CODE_LEASE = { messages: 512, bytes: 2 * MIB };

/** A reader answers at least every 256 KiB per stream; one that stays silent for this long is not reading. */
export const MAX_UNANSWERED_BYTES = 24 * MIB;

const DAY_MS = 86_400_000;
export const CODE_ROOM_LIFE_MS = 10 * 60_000;
export const UNUSED_ROOM_LIFE_MS = 30 * DAY_MS;
export const ENDED_ROOM_LIFE_MS = 30 * DAY_MS;

export const dayOf = (now: number) => Math.floor(now / DAY_MS);
export const nextDayAt = (now: number) => (dayOf(now) + 1) * DAY_MS;
