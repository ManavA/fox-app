import * as NodeSqlite from "node:sqlite";

import { Budget, type Spend } from "../src/core/budget.ts";
import type { Caller } from "../src/core/gate.ts";
import { networkOf } from "../src/core/address.ts";
import { DAILY_LIMITS, type DailyLimits } from "../src/core/limits.ts";
import { Room, type RoomHost, type RoomSocket, type Seat } from "../src/core/room.ts";
import type { AlertSender } from "../src/core/apns.ts";
import type { Store } from "../src/core/store.ts";

export const memoryStore = (): Store & { readonly clear: () => void } => {
  let database = new NodeSqlite.DatabaseSync(":memory:");
  return {
    run: <Row>(sql: string, ...values: ReadonlyArray<string | number | null>) =>
      database.prepare(sql).all(...values) as unknown as ReadonlyArray<Row>,
    clear: () => {
      database = new NodeSqlite.DatabaseSync(":memory:");
    },
  };
};

export interface FakeSocket extends RoomSocket {
  readonly got: Array<string | ArrayBuffer>;
  readonly closed: { code: number; reason: string } | null;
  /** The device has answered the close, or its connection broke. Until then its buffers stay. */
  readonly vanish: () => void;
  readonly ended: Promise<{ code: number; reason: string }>;
}

/** The relay's rules on plain Node, with a clock the test moves. */
export const makeRelay = (
  options: {
    readonly limits?: DailyLimits;
    readonly alerts?: AlertSender;
    readonly now?: number;
  } = {},
) => {
  const clock = { now: options.now ?? Date.UTC(2027, 0, 5, 12) };
  const service = { on: true, revoked: null as string | null };
  const days = memoryStore();
  const newBudget = () => new Budget(days, options.limits ?? DAILY_LIMITS);
  let budget = newBudget();
  let nonce = 0;

  const makeRoom = () => {
    const sockets = new Set<FakeSocket>();
    const leaving = new Set<FakeSocket>();
    const store = memoryStore();
    const wake = { at: null as number | null };
    let restarts = 0;
    const host: RoomHost = {
      store,
      now: () => clock.now,
      on: () => service.on,
      invited: (invite) => invite === null || invite !== service.revoked,
      registrationOn: () => true,
      sockets: () => [...sockets],
      leaving: () => [...leaving],
      restart: () => {
        restarts++;
        for (const socket of sockets) socket.close(1006, "");
        leaving.clear();
        room = new Room(host);
      },
      spend: (input) => budget.spend(input, clock.now),
      alerts: options.alerts ?? null,
      wakeAt: (time) => void (wake.at = time),
      erase: async () => store.clear(),
    };
    let room = new Room(host);
    return {
      get room() {
        return room;
      },
      get restarts() {
        return restarts;
      },
      /** Bytes in memory for devices that have not read them. */
      held: () => [...sockets, ...leaving].reduce((sum, { seat }) => sum + seat.unread, 0),
      /** The machine puts the room to sleep: only the store and what the sockets carry are left. */
      sleep: () => {
        for (const socket of sockets) {
          Object.assign(socket.seat, structuredClone(socket.seat));
        }
        room = new Room(host);
      },
      store,
      wake,
      open: async (caller: Caller, address = "203.0.113.7") => {
        const seat = await room.open(caller, networkOf(address));
        if ("reason" in seat) return seat;
        let closed: FakeSocket["closed"] = null;
        let end!: (closed: { code: number; reason: string }) => void;
        const socket: FakeSocket = {
          ended: new Promise((resolve) => {
            end = resolve;
          }),
          seat: structuredClone(seat) as Seat,
          save: () => undefined,
          got: [],
          vanish: () => void leaving.delete(socket),
          get closed() {
            return closed;
          },
          send: (data) => void socket.got.push(data),
          close: (code, reason) => {
            closed ??= { code, reason };
            end(closed);
            sockets.delete(socket);
            leaving.add(socket);
          },
        };
        sockets.add(socket);
        room.joined(socket);
        return socket;
      },
    };
  };

  const caller = (
    key: string,
    room: Caller["room"],
    action: Caller["action"] = "open",
  ): Caller => ({
    action,
    key,
    roomId: "room",
    room,
    nonce: `nonce-${nonce++}`,
    at: clock.now,
    invite: null,
    body: null,
  });

  return {
    clock,
    service,
    days,
    spend: (input: Spend) => budget.spend(input, clock.now),
    /** Midnight, as the alarm sees it, on a budget object that was restarted. */
    forget: () => {
      budget = newBudget();
      budget.forgetBefore(clock.now);
    },
    makeRoom,
    caller,
  };
};
