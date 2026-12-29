import {
  LINK_ALERT_TEXTS,
  LINK_CLOCK_WINDOW_MS,
  LINK_CLOSE,
  LINK_MAX_MESSAGE_BYTES,
  LINK_MAX_SEALED_LENGTH,
  LINK_RATE,
  type LinkAlertBody,
  type LinkPhoneBody,
} from "@t3tools/shared/foxLink/protocol";

import type { AlertSender } from "./apns.ts";
import type { Decision, Spend } from "./budget.ts";
import type { Caller, Refusal } from "./gate.ts";
import {
  CODE_LEASE,
  CODE_ROOM_LIFE_MS,
  ENDED_ROOM_LIFE_MS,
  LEASE,
  MAX_UNANSWERED_BYTES,
  UNUSED_ROOM_LIFE_MS,
  dayOf,
} from "./limits.ts";
import type { Store } from "./store.ts";

type Slot = 0 | 1;

/** What the relay knows about one connection. It must survive the room being put to sleep. */
export interface Seat {
  readonly room: string;
  readonly slot: Slot;
  readonly key: string;
  readonly tag: string;
  readonly renews: boolean;
  day: number;
  /** Left of what was taken from the day. Below zero while more is being asked for. */
  messages: number;
  bytes: number;
  /** What may still pass right now. */
  burst: { at: number; messages: number; bytes: number };
  /** Bytes sent to this device since it last said anything. */
  unanswered: number;
}

export interface RoomSocket {
  readonly seat: Seat;
  readonly save: () => void;
  readonly send: (data: string | ArrayBuffer) => void;
  readonly close: (code: number, reason: string) => void;
}

/** What a room needs from the machine it runs on. */
export interface RoomHost {
  readonly store: Store;
  readonly now: () => number;
  readonly on: () => boolean;
  readonly sockets: () => ReadonlyArray<RoomSocket>;
  readonly spend: (input: Spend) => Promise<Decision>;
  readonly alerts: AlertSender | null;
  /** Calls `wake` at that time, instead of any earlier wish. */
  readonly wakeAt: (time: number) => void;
  /** Forgets everything about this room. */
  readonly erase: () => Promise<void>;
}

export interface Answer {
  readonly status: number;
  readonly body: Record<string, string>;
}

interface Lease {
  readonly messages: number;
  readonly bytes: number;
}
interface Entered extends Lease {
  readonly slot: Slot;
  readonly tag: string;
}

const NOTHING: Lease = { messages: 0, bytes: 0 };

const TABLES = [
  "room (one INTEGER PRIMARY KEY, used INTEGER, ends INTEGER, ended INTEGER)",
  "member (slot INTEGER PRIMARY KEY, key TEXT)",
  "nonce (value TEXT PRIMARY KEY, until INTEGER) WITHOUT ROWID",
  "rest (slot INTEGER PRIMARY KEY, day INTEGER, messages INTEGER, bytes INTEGER)",
  "phone (slot INTEGER PRIMARY KEY, token TEXT, environment TEXT)",
];

interface RoomRow {
  readonly used: number;
  readonly ends: number | null;
  readonly ended: number | null;
}

const answer = (status: number, body: Record<string, string> = {}): Answer => ({ status, body });

const readPhone = (body: Partial<LinkPhoneBody>): LinkPhoneBody | null => {
  const { token, environment } = body;
  return typeof token === "string" &&
    /^[0-9a-f]{64,200}$/.test(token) &&
    (environment === "production" || environment === "sandbox")
    ? { token, environment }
    : null;
};

const readAlert = (body: Partial<LinkAlertBody>): LinkAlertBody | null => {
  const { text, sealed } = body;
  if (typeof text !== "string" || !Object.hasOwn(LINK_ALERT_TEXTS, text)) return null;
  if (sealed === undefined) return { text };
  return typeof sealed === "string" &&
    sealed.length <= LINK_MAX_SEALED_LENGTH &&
    /^[A-Za-z0-9_-]+$/.test(sealed)
    ? { text, sealed }
    : null;
};

/** Two devices and the wire between them. It passes messages on unread. */
export class Room {
  readonly #host: RoomHost;
  readonly #renewing = new Set<RoomSocket>();
  #last: Promise<unknown> = Promise.resolve();

  constructor(host: RoomHost) {
    this.#host = host;
  }

  /** Decides about a new connection. The seat goes with the socket into `joined`. */
  open(caller: Caller, address: string): Promise<Seat | Refusal> {
    return this.#inTurn(async () => {
      const entered = await this.#enter(caller, address, { connections: 1 }, true);
      if ("reason" in entered) return entered;
      const now = this.#host.now();
      return {
        ...entered,
        room: caller.roomId,
        key: caller.key,
        renews: !("code" in caller.room),
        day: dayOf(now),
        burst: { at: now, messages: LINK_RATE.messagesAtOnce, bytes: LINK_RATE.bytesAtOnce },
        unanswered: 0,
      };
    });
  }

  joined(socket: RoomSocket) {
    for (const other of this.#host.sockets()) {
      if (other !== socket && other.seat.slot === socket.seat.slot) {
        this.#leave(other, LINK_CLOSE.replaced, "replaced");
      }
    }
    const partner = this.#partner(socket);
    socket.send(JSON.stringify({ peer: partner !== undefined }));
    partner?.send(JSON.stringify({ peer: true }));
  }

  message(socket: RoomSocket, data: string | ArrayBuffer) {
    if (!this.#host.on()) return this.#closeAll(LINK_CLOSE.off, "off");
    const size = typeof data === "string" ? data.length : data.byteLength;
    if (size > LINK_MAX_MESSAGE_BYTES || (typeof data === "string" && data !== "ping")) {
      return this.#leave(socket, LINK_CLOSE.bad, "bad");
    }
    if (!this.#pay(socket, size)) return;
    socket.seat.unanswered = 0;
    socket.save();
    if (typeof data === "string") return socket.send("pong");
    const partner = this.#partner(socket);
    if (partner === undefined) return socket.send(JSON.stringify({ peer: false }));
    partner.seat.unanswered += size;
    if (partner.seat.unanswered > MAX_UNANSWERED_BYTES) {
      return this.#leave(partner, LINK_CLOSE.limit, this.#soon());
    }
    partner.save();
    partner.send(data);
  }

  /** The connection is gone. Safe to call for one the room itself has closed. */
  gone(socket: RoomSocket) {
    const { slot, day, messages, bytes, renews } = socket.seat;
    if (renews && day === dayOf(this.#host.now()) && messages > 0 && this.#row()?.ended === null) {
      this.#host.store.run(
        "INSERT OR REPLACE INTO rest VALUES (?, ?, ?, ?)",
        slot,
        day,
        messages,
        Math.max(0, bytes),
      );
      socket.seat.messages = 0;
      socket.save();
    }
    const replaced = this.#host
      .sockets()
      .some((other) => other !== socket && other.seat.slot === slot);
    if (!replaced) this.#partner(socket)?.send(JSON.stringify({ peer: false }));
  }

  /** Requests other than a connection. */
  act(caller: Caller, address: string, body: unknown): Promise<Answer | Refusal> {
    return this.#inTurn(async () => {
      const input = (typeof body === "object" && body !== null ? body : {}) as object;
      switch (caller.action) {
        case "end":
          return this.#end(caller);
        case "alerts-on": {
          const phone = readPhone(input);
          if (phone === null || "code" in caller.room) return { reason: "bad" };
          const entered = await this.#enter(caller, address, { connections: 1 });
          if ("reason" in entered) return entered;
          this.#host.store.run(
            "INSERT OR REPLACE INTO phone VALUES (?, ?, ?)",
            entered.slot,
            phone.token,
            phone.environment,
          );
          return answer(200);
        }
        case "alerts-off": {
          if (this.#row() === undefined) return answer(200);
          const entered = await this.#enter(caller, address, { connections: 1 });
          if ("reason" in entered) return entered;
          this.#host.store.run("DELETE FROM phone WHERE slot = ?", entered.slot);
          return answer(200);
        }
        case "alert": {
          const alert = readAlert(input);
          return alert === null ? { reason: "bad" } : this.#alert(caller, address, alert);
        }
        case "open":
          return { reason: "bad" };
      }
    });
  }

  /** The time asked for with `wakeAt` has come. */
  wake(): Promise<void> {
    return this.#inTurn(async () => {
      const row = this.#row();
      const due = row === undefined ? 0 : this.#due(row);
      if (due > this.#host.now()) return this.#host.wakeAt(due);
      if (row?.ends === null && row.ended === null && this.#host.sockets().length > 0) {
        this.#host.store.run("UPDATE room SET used = ?", this.#host.now());
        return this.#host.wakeAt(this.#host.now() + UNUSED_ROOM_LIFE_MS);
      }
      this.#closeAll(LINK_CLOSE.ended, "ended");
      await this.#host.erase();
    });
  }

  /** Undefined for a room nobody has opened. Nothing is written for one before the budget agrees. */
  #row(): RoomRow | undefined {
    const known = this.#host.store.run("SELECT 1 FROM sqlite_master WHERE name = 'room'");
    if (known.length === 0) return undefined;
    return this.#host.store.run<RoomRow>("SELECT used, ends, ended FROM room")[0];
  }

  #due({ used, ends, ended }: RoomRow) {
    return ended !== null ? ended + ENDED_ROOM_LIFE_MS : (ends ?? used + UNUSED_ROOM_LIFE_MS);
  }

  /** One at a time: two requests that wait for the budget must not both take the last place. */
  #inTurn<A>(run: () => Promise<A>): Promise<A> {
    const turn = this.#last.then(run, run);
    this.#last = turn.catch(() => undefined);
    return turn;
  }

  async #enter(
    caller: Caller,
    address: string,
    wanted: { readonly connections?: 1; readonly alerts?: 1 },
    seated = false,
  ): Promise<Entered | Refusal> {
    const { store } = this.#host;
    const now = this.#host.now();
    const row = this.#row();
    if (row !== undefined && (row.ended !== null || this.#due(row) <= now)) {
      return { reason: "ended" };
    }
    if (row !== undefined) {
      store.run("DELETE FROM nonce WHERE until < ?", now);
      if (store.run("SELECT 1 FROM nonce WHERE value = ?", caller.nonce).length > 0) {
        return { reason: "refused" };
      }
    }
    const slot = row === undefined && "code" in caller.room ? 0 : this.#slotOf(caller);
    if (slot === null) return { reason: "refused" };
    const [rest] =
      row === undefined
        ? []
        : store.run<Lease>(
            "SELECT messages, bytes FROM rest WHERE slot = ? AND day = ?",
            slot,
            dayOf(now),
          );
    const enough =
      (rest?.messages ?? 0) > LEASE.messages / 4 && (rest?.bytes ?? 0) > LEASE.bytes / 4;
    const taken = !seated || enough ? NOTHING : "code" in caller.room ? CODE_LEASE : LEASE;
    const decision = await this.#host.spend({
      room: caller.roomId,
      key: caller.key,
      from: { address },
      ...wanted,
      ...taken,
      ...(row === undefined ? { rooms: 1 } : {}),
    });
    if (!decision.ok) {
      return {
        reason: "limit",
        until: decision.until,
        ...(decision.scope === "all" ? { everybody: true } : {}),
      };
    }
    if (row === undefined) for (const table of TABLES) store.run(`CREATE TABLE ${table}`);
    store.run("INSERT INTO nonce VALUES (?, ?)", caller.nonce, caller.at + LINK_CLOCK_WINDOW_MS);
    if ("code" in caller.room)
      store.run("INSERT OR REPLACE INTO member VALUES (?, ?)", slot, caller.key);
    if (row === undefined) {
      const ends = "code" in caller.room ? now + CODE_ROOM_LIFE_MS : null;
      store.run("INSERT INTO room VALUES (1, ?, ?, NULL)", now, ends);
      this.#host.wakeAt(ends ?? now + UNUSED_ROOM_LIFE_MS);
    } else if (dayOf(row.used) !== dayOf(now)) {
      store.run("UPDATE room SET used = ?", now);
    }
    if (seated && rest !== undefined) store.run("DELETE FROM rest WHERE slot = ?", slot);
    return {
      slot,
      tag: decision.tag,
      messages: (rest?.messages ?? 0) + taken.messages,
      bytes: (rest?.bytes ?? 0) + taken.bytes,
    };
  }

  /** In a pair's room the name already fixes both keys. In a code's room the first two keys stay. */
  #slotOf({ key, room }: Caller): Slot | null {
    if ("peer" in room) return key < room.peer ? 0 : 1;
    const members = this.#host.store.run<{ slot: Slot; key: string }>(
      "SELECT slot, key FROM member",
    );
    const own = members.find((member) => member.key === key);
    if (own !== undefined) return own.slot;
    return members.length === 0 ? 0 : members.length === 1 ? 1 : null;
  }

  async #end(caller: Caller): Promise<Answer | Refusal> {
    const row = this.#row();
    if (row === undefined) return answer(200);
    if (this.#slotOf(caller) === null) return { reason: "refused" };
    if (row.ended !== null) return answer(200);
    const { store } = this.#host;
    store.run("UPDATE room SET ended = ?", this.#host.now());
    for (const table of ["member", "nonce", "rest", "phone"]) store.run(`DELETE FROM ${table}`);
    this.#closeAll(LINK_CLOSE.ended, "ended");
    this.#host.wakeAt(this.#host.now() + ENDED_ROOM_LIFE_MS);
    return answer(200);
  }

  async #alert(caller: Caller, address: string, alert: LinkAlertBody): Promise<Answer | Refusal> {
    if (this.#host.alerts === null) return answer(501, { error: "alerts-not-set-up" });
    if (this.#row() === undefined) return answer(404, { error: "no-phone" });
    const other = this.#slotOf(caller) === 0 ? 1 : 0;
    const [phone] = this.#host.store.run<LinkPhoneBody>(
      "SELECT token, environment FROM phone WHERE slot = ?",
      other,
    );
    if (phone === undefined) return answer(404, { error: "no-phone" });
    const entered = await this.#enter(caller, address, { alerts: 1 });
    if ("reason" in entered) return entered;
    const sent = await this.#host.alerts(phone, alert, this.#host.now());
    if (sent.gone) this.#host.store.run("DELETE FROM phone WHERE slot = ?", other);
    return sent.reason === null
      ? answer(200)
      : answer(502, { error: "apple-refused", reason: sent.reason });
  }

  #partner(socket: RoomSocket) {
    return this.#host.sockets().find((other) => other.seat.slot !== socket.seat.slot);
  }

  #leave(socket: RoomSocket, code: number, reason: string) {
    this.gone(socket);
    socket.close(code, reason);
  }

  #closeAll(code: number, reason: string) {
    for (const socket of this.#host.sockets()) socket.close(code, reason);
  }

  #soon = () => String(this.#host.now() + 60_000);

  /** Takes one message out of what its sender may send, or ends the connection. */
  #pay(socket: RoomSocket, size: number) {
    const { seat } = socket;
    const now = this.#host.now();
    const seconds = Math.max(0, now - seat.burst.at) / 1_000;
    seat.burst = {
      at: now,
      messages:
        Math.min(
          LINK_RATE.messagesAtOnce,
          seat.burst.messages + seconds * LINK_RATE.messagesPerSecond,
        ) - 1,
      bytes:
        Math.min(LINK_RATE.bytesAtOnce, seat.burst.bytes + seconds * LINK_RATE.bytesPerSecond) -
        size,
    };
    if (seat.day !== dayOf(now) && seat.renews) {
      Object.assign(seat, { day: dayOf(now), messages: 0, bytes: 0 });
    }
    seat.messages -= 1;
    seat.bytes -= size;
    const overdraft = seat.renews ? LEASE : NOTHING;
    const fast = seat.burst.messages < 0 || seat.burst.bytes < 0;
    if (fast || seat.messages < -overdraft.messages || seat.bytes < -overdraft.bytes) {
      this.#leave(socket, LINK_CLOSE.limit, this.#soon());
      return false;
    }
    if (seat.messages < LEASE.messages / 4 || seat.bytes < LEASE.bytes / 4)
      void this.#renew(socket);
    return true;
  }

  async #renew(socket: RoomSocket) {
    if (!socket.seat.renews || this.#renewing.has(socket)) return;
    this.#renewing.add(socket);
    const { room, key, tag } = socket.seat;
    const decision = await this.#host
      .spend({ room, key, from: { tag }, ...LEASE })
      .catch(() => null);
    this.#renewing.delete(socket);
    if (decision === null) return this.#leave(socket, LINK_CLOSE.limit, this.#soon());
    if (!decision.ok) return this.#leave(socket, LINK_CLOSE.limit, String(decision.until));
    socket.seat.messages += LEASE.messages;
    socket.seat.bytes += LEASE.bytes;
    socket.save();
  }
}
