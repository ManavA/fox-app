import * as NodeSqlite from "node:sqlite";

import { Budget } from "../src/core/budget.ts";
import type { Caller } from "../src/core/gate.ts";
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
  const service = { on: true };
  const budget = new Budget(memoryStore(), options.limits ?? DAILY_LIMITS);
  let nonce = 0;

  const makeRoom = () => {
    const sockets = new Set<FakeSocket>();
    const store = memoryStore();
    const wake = { at: null as number | null };
    const host: RoomHost = {
      store,
      now: () => clock.now,
      on: () => service.on,
      sockets: () => [...sockets],
      spend: (input) => budget.spend(input, clock.now),
      alerts: options.alerts ?? null,
      wakeAt: (time) => void (wake.at = time),
      erase: async () => store.clear(),
    };
    const room = new Room(host);
    return {
      room,
      store,
      wake,
      open: async (caller: Caller, address = "203.0.113.7") => {
        const seat = await room.open(caller, address);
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
          get closed() {
            return closed;
          },
          send: (data) => void socket.got.push(data),
          close: (code, reason) => {
            closed ??= { code, reason };
            end(closed);
            sockets.delete(socket);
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
  });

  return { clock, service, budget, makeRoom, caller };
};
