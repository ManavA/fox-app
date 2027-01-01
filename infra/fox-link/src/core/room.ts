import {
  LINK_ALERT_TEXTS,
  LINK_CLOCK_WINDOW_MS,
  LINK_CLOSE,
  LINK_MAX_MESSAGE_BYTES,
  LINK_MAX_SEALED_LENGTH,
  LINK_RATE,
  linkMarkAnswer,
  toBase64Url,
  type LinkAlertBody,
  type LinkPhoneBody,
} from "@t3tools/shared/foxLink/protocol";

import type { AlertSender } from "./apns.ts";
import type { Decision, Spend } from "./budget.ts";
import type { Caller, Refusal } from "./gate.ts";
import {
  CODE_ROOM_LIFE_MS,
  ENDED_ROOM_LIFE_MS,
  MARK_BYTES,
  MAX_HELD_BYTES,
  MAX_UNREAD_BYTES,
  MAX_UNREAD_IN_ALL_BYTES,
  PORTION,
  DOOR_LIFE_MS,
  REGISTERED_RATE,
  REPLACED_COUNTS_MS,
  SAME_LINE_MS,
  UNUSED_ROOM_LIFE_MS,
  dayOf,
  type Allowance,
} from "./limits.ts";
import type { Store } from "./store.ts";

type Slot = 0 | 1;

/** What the relay knows about one connection. It must survive the room being put to sleep. */
export interface Seat {
  readonly room: string;
  readonly slot: Slot;
  readonly key: string;
  readonly code: boolean;
  readonly invite: string | null;
  readonly registration?: { readonly expiresAt: number };
  /** In by the word of the other device. */
  readonly guest?: true;
  /** The device that gave that word. */
  readonly voucher?: string;
  /** Kept with the connection only, so that each day can count it under its own hash. */
  readonly network: string;
  /** Not yet reported to the budget. */
  used: { messages: number; bytes: number };
  /** What may still pass right now. */
  burst: { at: number; messages: number; bytes: number };
  /** Bytes sent to this device that it has not shown to have read. */
  unread: number;
  /** When it was closed from here. */
  leftAt: number | null;
  /** The question that is out: once answered, it has read `bytes` more. */
  mark: { readonly value: string; readonly bytes: number } | null;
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
  /** Whether a connection that came with this invite may go on. */
  readonly invited: (invite: string | null) => boolean;
  readonly registrationOn?: () => boolean;
  readonly sockets: () => ReadonlyArray<RoomSocket>;
  /** Closed from here, but the device has not answered that. What it has not read is still in memory. */
  readonly leaving: () => ReadonlyArray<RoomSocket>;
  /** Drops all connections and what is in memory for them. Devices connect again by themselves. */
  readonly restart: () => void;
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

const TABLES = [
  "room (one INTEGER PRIMARY KEY, since INTEGER, used INTEGER, ends INTEGER, ended INTEGER)",
  "member (slot INTEGER PRIMARY KEY, key TEXT)",
  "nonce (value TEXT PRIMARY KEY, until INTEGER) WITHOUT ROWID",
  "phone (slot INTEGER PRIMARY KEY, token TEXT, environment TEXT)",
];

const VOUCH = "vouch (key TEXT PRIMARY KEY, invite TEXT, expires INTEGER) WITHOUT ROWID";

const SEEN = "seen (key TEXT PRIMARY KEY, at INTEGER) WITHOUT ROWID";

type Access = Pick<Seat, "invite" | "registration" | "voucher">;

interface RoomRow {
  /** The day it was made. */
  readonly since: number;
  readonly used: number;
  readonly ends: number | null;
  readonly ended: number | null;
}

const limited = ({ until, what, everybody }: Extract<Decision, { ok: false }>): Refusal => ({
  reason: "limit",
  until,
  what,
  ...(everybody ? { everybody } : {}),
});

/** A device without an invite of its own has less of everything. */
const hasLess = ({ registration, guest }: Pick<Seat, "registration" | "guest">) =>
  registration !== undefined || guest === true;
const rateOf = (seat: Pick<Seat, "registration" | "guest">) =>
  hasLess(seat) ? REGISTERED_RATE : LINK_RATE;

const answer = (status: number, body: Record<string, string> = {}): Answer => ({ status, body });

const fieldsOf = (body: unknown) =>
  (typeof body === "object" && body !== null ? body : {}) as object;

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

/** A code's room has a small total, so it reports sooner. */
const hasPortion = ({ code, used }: Seat) => {
  const share = code ? 8 : 1;
  return used.messages >= PORTION.messages / share || used.bytes >= PORTION.bytes / share;
};

/** Two devices and the wire between them. It passes messages on unread. */
export class Room {
  readonly #host: RoomHost;
  readonly #reporting = new Set<RoomSocket>();
  readonly #left = new WeakSet<RoomSocket>();
  #last: Promise<unknown> = Promise.resolve();

  constructor(host: RoomHost) {
    this.#host = host;
  }

  /** Decides about a new connection. The seat goes with the socket into `joined`. */
  open(caller: Caller, network: string): Promise<Seat | Refusal> {
    return this.#inTurn(async () => {
      const entered = await this.#enter(caller, network, { connections: 1 });
      if ("reason" in entered) return entered;
      const { registration, invite, voucher } = entered.access;
      const rate = rateOf({ ...caller, ...entered.access });
      return {
        room: caller.roomId,
        slot: entered.slot,
        key: caller.key,
        code: "code" in caller.room,
        invite,
        ...(registration === undefined ? {} : { registration }),
        ...(caller.guest === undefined ? {} : { guest: caller.guest }),
        ...(voucher === undefined ? {} : { voucher }),
        network,
        used: { messages: 0, bytes: 0 },
        burst: {
          at: this.#host.now(),
          messages: rate.messagesAtOnce,
          bytes: rate.bytesAtOnce,
        },
        unread: 0,
        leftAt: null,
        mark: null,
      };
    });
  }

  joined(socket: RoomSocket) {
    if (!this.#keepRegistration(socket)) return;
    for (const other of this.#host.sockets()) {
      if (other === socket || !this.#keepRegistration(other)) continue;
      if (other.seat.slot === socket.seat.slot) this.#leave(other, LINK_CLOSE.replaced, "replaced");
    }
    const partner = this.#partner(socket);
    const { registration } = socket.seat;
    socket.send(
      JSON.stringify({
        peer: partner !== undefined,
        ...(registration === undefined ? {} : { expiresAt: registration.expiresAt }),
        ...(hasLess(socket.seat) ? { rate: REGISTERED_RATE } : {}),
      }),
    );
    partner?.send(JSON.stringify({ peer: true }));
  }

  message(socket: RoomSocket, data: string | ArrayBuffer) {
    if (!this.#host.on()) return this.#closeAll(LINK_CLOSE.off, "off");
    // All of them, so that a computer whose time is over notices and comes back with its new lease.
    for (const each of this.#host.sockets()) {
      if (!this.#keepRegistration(each)) continue;
      if (each.seat.registration === undefined && !this.#host.invited(each.seat.invite)) {
        this.#leave(each, LINK_CLOSE.refused, "refused");
      }
    }
    if (this.#left.has(socket)) return;
    const { seat } = socket;
    if (seat.registration === undefined && !this.#host.invited(seat.invite)) return;
    const size = typeof data === "string" ? data.length : data.byteLength;
    if (size > LINK_MAX_MESSAGE_BYTES) return this.#leave(socket, LINK_CLOSE.bad, "bad");
    if (!this.#count(socket, size)) return;
    if (typeof data === "string") {
      if (data === "ping") return socket.send("pong");
      if (seat.mark === null || data !== linkMarkAnswer(seat.mark.value)) {
        return this.#leave(socket, LINK_CLOSE.bad, "bad");
      }
      seat.unread -= seat.mark.bytes;
      seat.mark = null;
      this.#askForMark(socket);
      return socket.save();
    }
    const partner = this.#partner(socket);
    if (partner === undefined) return socket.send(JSON.stringify({ peer: false }));
    const unreadOf = (all: ReadonlyArray<RoomSocket>) =>
      all.reduce((sum, { seat }) => sum + seat.unread, 0);
    const leaving = this.#host.leaving();
    if (unreadOf(leaving) + unreadOf(this.#host.sockets()) > MAX_HELD_BYTES) {
      return this.#restart();
    }
    partner.seat.unread += size;
    const since = this.#host.now() - REPLACED_COUNTS_MS;
    const held =
      partner.seat.unread +
      unreadOf(
        leaving.filter(
          ({ seat }) => seat.slot === partner.seat.slot && (seat.leftAt ?? since) > since,
        ),
      );
    if (partner.seat.unread > MAX_UNREAD_BYTES || held > MAX_UNREAD_IN_ALL_BYTES) {
      return this.#leave(partner, LINK_CLOSE.limit, this.#soon());
    }
    partner.send(data);
    this.#askForMark(partner);
    partner.save();
  }

  /** The connection is gone. Safe to call for one the room itself has closed. */
  gone(socket: RoomSocket) {
    this.#left.add(socket);
    void this.#report(socket);
    this.#noteSeen(socket.seat.key);
    const { slot } = socket.seat;
    const replaced = this.#host
      .sockets()
      .some((other) => other !== socket && other.seat.slot === slot);
    if (!replaced) this.#partner(socket)?.send(JSON.stringify({ peer: false }));
  }

  /** Requests other than a connection. */
  act(caller: Caller, network: string, body: unknown): Promise<Answer | Refusal> {
    if (caller.action === "alert") return this.#alert(caller, network, readAlert(fieldsOf(body)));
    return this.#inTurn(async () => {
      switch (caller.action) {
        case "end":
          return this.#end(caller, network);
        case "alerts-on": {
          const phone = readPhone(fieldsOf(body));
          if (phone === null || "code" in caller.room) return { reason: "bad" };
          const entered = await this.#enter(caller, network, { connections: 1 });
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
          const entered = await this.#enter(caller, network, { connections: 1 });
          if ("reason" in entered) return entered;
          this.#host.store.run("DELETE FROM phone WHERE slot = ?", entered.slot);
          return answer(200);
        }
        case "alert":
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
    return this.#host.store.run<RoomRow>("SELECT since, used, ends, ended FROM room")[0];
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
    network: string,
    wanted: { readonly connections?: 1; readonly alerts?: 1 },
  ): Promise<{ readonly slot: Slot; readonly access: Access } | Refusal> {
    const { store } = this.#host;
    const now = this.#host.now();
    const row = this.#row();
    if (row !== undefined) {
      if (row.ended !== null || this.#due(row) <= now) return { reason: "ended" };
      store.run("DELETE FROM nonce WHERE until < ?", now);
      if (store.run("SELECT 1 FROM nonce WHERE value = ?", caller.nonce).length > 0) {
        return { reason: "refused" };
      }
    }
    if (caller.guest) this.#host.sockets().forEach((each) => this.#keepRegistration(each));
    const access: Access | null = caller.guest ? this.#vouchedFor(caller, row) : caller;
    if (access === null) return { reason: "refused" };
    const code = "code" in caller.room;
    const slot = row === undefined && code ? 0 : this.#slotOf(caller);
    if (slot === null) return { reason: "refused" };
    const decision = await this.#spend({ ...caller, ...access }, network, {
      ...wanted,
      ...(row === undefined ? { rooms: 1 } : { again: this.#wasHere(caller.key) }),
    });
    if (!decision.ok) return limited(decision);
    if (row === undefined) {
      const ends = code ? now + (caller.vouch ? DOOR_LIFE_MS : CODE_ROOM_LIFE_MS) : null;
      this.#make({ since: dayOf(now), used: now, ends, ended: null });
    } else if (dayOf(row.used) !== dayOf(now)) {
      store.run("UPDATE room SET used = ?", now);
    }
    store.run("INSERT INTO nonce VALUES (?, ?)", caller.nonce, caller.at + LINK_CLOCK_WINDOW_MS);
    if (code) store.run("INSERT OR REPLACE INTO member VALUES (?, ?)", slot, caller.key);
    if (caller.action === "open" && !caller.guest) this.#noteVouch(caller);
    return { slot, access };
  }

  /** The other device's own access, if it asked for this room and vouches for whoever fits in it. */
  #vouchedFor({ key }: Caller, row: RoomRow | undefined): Access | null {
    if (row === undefined) return null;
    const { store, now, invited, registrationOn } = this.#host;
    store.run(`CREATE TABLE IF NOT EXISTS ${VOUCH}`);
    const [vouch] = store.run<{ key: string; invite: string | null; expires: number | null }>(
      "SELECT key, invite, expires FROM vouch WHERE key <> ?",
      key,
    );
    if (vouch === undefined) return null;
    const { invite, expires, key: voucher } = vouch;
    if (expires === null) return invited(invite) ? { invite, voucher } : null;
    return registrationOn?.() === true && expires > now()
      ? { invite, voucher, registration: { expiresAt: expires } }
      : null;
  }

  #noteVouch({ key, vouch, invite, registration }: Caller) {
    const { store } = this.#host;
    store.run(`CREATE TABLE IF NOT EXISTS ${VOUCH}`);
    if (vouch) {
      const expires = registration?.expiresAt ?? null;
      store.run("INSERT OR REPLACE INTO vouch VALUES (?, ?, ?)", key, invite, expires);
    } else store.run("DELETE FROM vouch WHERE key = ?", key);
  }

  #noteSeen(key: string) {
    if (this.#row()?.ended !== null) return;
    this.#host.store.run(`CREATE TABLE IF NOT EXISTS ${SEEN}`);
    this.#host.store.run("INSERT OR REPLACE INTO seen VALUES (?, ?)", key, this.#host.now());
  }

  /** It is still here, or its line was lost a moment ago. */
  #wasHere(key: string) {
    if (this.#host.sockets().some(({ seat }) => seat.key === key)) return true;
    this.#host.store.run(`CREATE TABLE IF NOT EXISTS ${SEEN}`);
    const [seen] = this.#host.store.run<{ at: number }>("SELECT at FROM seen WHERE key = ?", key);
    return seen !== undefined && this.#host.now() - seen.at < SAME_LINE_MS;
  }

  #make(row: RoomRow) {
    for (const table of TABLES) this.#host.store.run(`CREATE TABLE ${table}`);
    const { since, used, ends, ended } = row;
    this.#host.store.run("INSERT INTO room VALUES (1, ?, ?, ?, ?)", since, used, ends, ended);
    this.#host.wakeAt(this.#due(row));
  }

  #spend(
    who: Pick<Seat, "key" | "invite" | "registration" | "guest" | "voucher"> &
      ({ roomId: string; room: Caller["room"] } | Seat),
    network: string,
    amount: Partial<Allowance> & { readonly used?: boolean; readonly again?: boolean },
  ) {
    const since = this.#row()?.since;
    return this.#host.spend({
      room: "roomId" in who ? who.roomId : who.room,
      code: "roomId" in who ? "code" in who.room : who.code,
      key: who.key,
      invite: who.invite,
      network,
      registered: hasLess(who),
      ...(who.voucher === undefined
        ? {}
        : { voucher: { key: who.voucher, registered: who.registration !== undefined } }),
      known: since !== undefined && since < dayOf(this.#host.now()),
      ...amount,
    });
  }

  /**
   * In a pair's room the name already fixes both keys. In a code's room the first two keys stay,
   * unless the first one vouches: then each new device takes the place of the one before.
   */
  #slotOf({ key, room }: Caller): Slot | null {
    if ("peer" in room) return key < room.peer ? 0 : 1;
    const members = this.#host.store.run<{ slot: Slot; key: string }>(
      "SELECT slot, key FROM member",
    );
    const own = members.find((member) => member.key === key);
    if (own !== undefined) return own.slot;
    if (members.length < 2) return members.length === 0 ? 0 : 1;
    const host = members.find(({ slot }) => slot === 0)!;
    this.#host.store.run(`CREATE TABLE IF NOT EXISTS ${VOUCH}`);
    return this.#host.store.run("SELECT 1 FROM vouch WHERE key = ?", host.key).length > 0
      ? 1
      : null;
  }

  async #end(caller: Caller, network: string): Promise<Answer | Refusal> {
    const row = this.#row();
    const now = this.#host.now();
    if (row === undefined) {
      if ("code" in caller.room) return answer(200);
      // The removed device must not be able to make the room later.
      const decision = await this.#spend(caller, network, { ends: 1 });
      if (!decision.ok) return limited(decision);
      this.#make({ since: dayOf(now), used: now, ends: null, ended: now });
      return answer(200);
    }
    if (this.#slotOf(caller) === null) return { reason: "refused" };
    if (row.ended !== null) return answer(200);
    this.#host.store.run("UPDATE room SET ended = ?", now);
    this.#host.store.run("DROP TABLE IF EXISTS vouch");
    this.#host.store.run("DROP TABLE IF EXISTS seen");
    for (const table of ["member", "nonce", "phone"]) {
      this.#host.store.run(`DELETE FROM ${table}`);
    }
    this.#closeAll(LINK_CLOSE.ended, "ended");
    this.#host.wakeAt(now + ENDED_ROOM_LIFE_MS);
    return answer(200);
  }

  async #alert(
    caller: Caller,
    network: string,
    alert: LinkAlertBody | null,
  ): Promise<Answer | Refusal> {
    const { alerts, store, now } = this.#host;
    if (alert === null) return { reason: "bad" };
    if (alerts === null) return answer(501, { error: "alerts-not-set-up" });
    const phone = await this.#inTurn(async () => {
      if (this.#row() === undefined) return undefined;
      const [found] = store.run<LinkPhoneBody>(
        "SELECT token, environment FROM phone WHERE slot = ?",
        this.#slotOf(caller) === 0 ? 1 : 0,
      );
      if (found === undefined) return undefined;
      const entered = await this.#enter(caller, network, { alerts: 1 });
      return "reason" in entered ? entered : found;
    });
    if (phone === undefined) return answer(404, { error: "no-phone" });
    if ("reason" in phone) return phone;
    // Apple may take seconds; connections do not wait for it.
    const sent = await alerts(phone, alert, now());
    if (sent.gone && this.#row() !== undefined) {
      store.run("DELETE FROM phone WHERE token = ?", phone.token);
    }
    return sent.reason === null
      ? answer(200)
      : answer(502, { error: "apple-refused", reason: sent.reason });
  }

  #keepRegistration(socket: RoomSocket): boolean {
    const { registration } = socket.seat;
    if (registration === undefined) return true;
    if (this.#host.registrationOn?.() !== true) {
      this.#leave(socket, LINK_CLOSE.refused, "refused");
      return false;
    }
    if (registration.expiresAt <= this.#host.now()) {
      this.#leave(socket, LINK_CLOSE.refused, "refused");
      return false;
    }
    return true;
  }

  #partner(socket: RoomSocket) {
    return this.#host.sockets().find((other) => other.seat.slot !== socket.seat.slot);
  }

  #leave(socket: RoomSocket, code: number, reason: string) {
    socket.seat.leftAt = this.#host.now();
    socket.save();
    this.gone(socket);
    socket.close(code, reason);
  }

  #restarting = false;
  #restart() {
    if (this.#restarting) return;
    this.#restarting = true;
    const reports = this.#host.sockets().map((socket) => this.#report(socket));
    void Promise.allSettled(reports).then(() => this.#host.restart());
  }

  #closeAll(code: number, reason: string) {
    for (const socket of this.#host.sockets()) socket.close(code, reason);
  }

  #soon = () => String(this.#host.now() + 60_000);

  /** Counts one message, or ends a connection that sends too fast. */
  #count(socket: RoomSocket, size: number) {
    const { seat } = socket;
    const rate = rateOf(seat);
    const now = this.#host.now();
    const seconds = Math.max(0, now - seat.burst.at) / 1_000;
    seat.burst = {
      at: now,
      messages:
        Math.min(rate.messagesAtOnce, seat.burst.messages + seconds * rate.messagesPerSecond) - 1,
      bytes: Math.min(rate.bytesAtOnce, seat.burst.bytes + seconds * rate.bytesPerSecond) - size,
    };
    seat.used.messages += 1;
    seat.used.bytes += size;
    const { messages, bytes } = seat.used;
    const fast = seat.burst.messages < 0 || seat.burst.bytes < 0;
    if (fast || messages > PORTION.messages * 4 || bytes > PORTION.bytes * 4) {
      this.#leave(socket, LINK_CLOSE.limit, this.#soon());
      return false;
    }
    socket.save();
    if (hasPortion(seat)) void this.#report(socket);
    return true;
  }

  /** Asks a reader that has got much to show that it reads. Only its side of the wire can answer. */
  #askForMark({ seat, send }: RoomSocket) {
    if (seat.mark !== null || seat.unread < MARK_BYTES) return;
    const value = toBase64Url(crypto.getRandomValues(new Uint8Array(12)));
    seat.mark = { value, bytes: seat.unread };
    send(JSON.stringify({ mark: value }));
  }

  async #report(socket: RoomSocket): Promise<void> {
    const { seat } = socket;
    if (seat.used.messages === 0 || this.#reporting.has(socket)) return;
    this.#reporting.add(socket);
    const used = seat.used;
    seat.used = { messages: 0, bytes: 0 };
    socket.save();
    const decision = await this.#spend(seat, seat.network, { ...used, used: true }).catch(
      () => null,
    );
    this.#reporting.delete(socket);
    if (this.#left.has(socket)) return this.#report(socket);
    if (decision?.ok) {
      // More may have passed while the budget was answering.
      return hasPortion(seat) ? this.#report(socket) : undefined;
    }
    this.#leave(
      socket,
      LINK_CLOSE.limit,
      decision === null ? this.#soon() : String(decision.until),
    );
  }
}
