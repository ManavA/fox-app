import { siteOf } from "./address.ts";
import {
  DIALS_PER_KEY,
  NEWCOMER_SHARE,
  dayOf,
  nextDayAt,
  type Allowance,
  type DailyLimits,
} from "./limits.ts";
import type { Store } from "./store.ts";

export interface Spend extends Partial<Allowance> {
  readonly room: string;
  readonly key: string;
  /** From `networkOf`. Only a hash of it is stored. */
  readonly network: string;
  /** Null when the relay is open to everybody. */
  readonly invite: string | null;
  readonly code: boolean;
  /** Without an invite of its own on a relay that asks for one. */
  readonly registered?: boolean;
  /** Who vouched for this guest. The guest spends from that device's day too. */
  readonly voucher?: { readonly key: string; readonly registered: boolean };
  /** The same device was in this room a moment ago, so its key pays for no new connection. */
  readonly again?: boolean;
  /** The pair was here before today. */
  readonly known: boolean;
  /** It has happened already, so it counts in any case; the answer says whether more may follow. */
  readonly used?: boolean;
}
export type Decision =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly what: keyof Allowance;
      readonly until: number;
      /** Nobody at all can connect any more today. */
      readonly everybody: boolean;
    };

const KINDS = ["connections", "rooms", "ends", "messages", "bytes", "alerts"] as const;
/** A connection is of no use without these. */
const NEEDED_TO_CONNECT: ReadonlyArray<keyof Allowance> = ["messages", "bytes"];

/** Whose limits apply, whose count it is, and what is counted there. */
type Scope = readonly [keyof DailyLimits, string, Partial<Allowance>];

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Counts one day for everybody, and forgets it when the day is over. */
export class Budget {
  readonly #store: Store;
  readonly #limits: DailyLimits;

  constructor(store: Store, limits: DailyLimits) {
    this.#store = store;
    this.#limits = limits;
    store.run(
      `CREATE TABLE IF NOT EXISTS spent (day INTEGER, subject TEXT, connections INTEGER, rooms INTEGER,
       ends INTEGER, messages INTEGER, bytes INTEGER, alerts INTEGER, PRIMARY KEY (day, subject))
       WITHOUT ROWID`,
    );
    store.run("CREATE TABLE IF NOT EXISTS salt (day INTEGER PRIMARY KEY, value TEXT)");
  }

  async spend(input: Spend, now: number): Promise<Decision> {
    const address = await this.#hashOf(input.network, now);
    const site = siteOf(input.network);
    const { voucher } = input;
    const ofKey = input.again ? { ...input, connections: 0 } : input;
    const payer = voucher ?? { key: input.key, registered: input.registered === true };
    const scopes: ReadonlyArray<Scope> = [
      ["all", "all", input],
      ...(input.invite === null ? [] : ([["invite", `invite:${input.invite}`, input]] as const)),
      [input.code ? "codeRoom" : "room", `room:${input.room}`, input],
      [input.registered ? "registered" : "key", `key:${input.key}`, ofKey],
      ...(voucher === undefined
        ? []
        : ([[voucher.registered ? "registered" : "key", `key:${voucher.key}`, ofKey]] as const)),
      ["address", `address:${address}`, input],
      ...(site === input.network
        ? []
        : ([["site", `site:${await this.#hashOf(site, now)}`, input]] as const)),
    ];
    const dials = payer.registered ? (input.connections ?? 0) : 0;
    const dialed = `dials:${payer.key}`;
    if (dials > 0 && this.#spent(dialed, now).connections + dials > DIALS_PER_KEY) {
      return { ok: false, what: "connections", until: nextDayAt(now), everybody: false };
    }
    if (input.used) this.#add(scopes, now);
    for (const [scope, subject, wants] of scopes) {
      const spent = this.#spent(subject, now);
      const over = (share: number) =>
        KINDS.find((kind) => {
          const wanted = wants[kind] ?? 0;
          const everyoneIsNew = kind === "rooms" || kind === "ends";
          const limit = Math.floor(this.#limits[scope][kind] * (everyoneIsNew ? 1 : share));
          if (input.used) return wanted > 0 && spent[kind] >= limit;
          return wanted > 0
            ? spent[kind] + wanted > limit
            : (input.connections ?? 0) > 0 &&
                NEEDED_TO_CONNECT.includes(kind) &&
                spent[kind] >= limit;
        });
      const what = over(scope === "all" && !input.known ? NEWCOMER_SHARE : 1);
      if (what === undefined) continue;
      const everybody =
        scope === "all" &&
        (what === "connections" || NEEDED_TO_CONNECT.includes(what)) &&
        over(1) === what;
      return { ok: false, what, until: nextDayAt(now), everybody };
    }
    if (!input.used) this.#add(scopes, now);
    if (dials > 0) this.#add([["registered", dialed, { connections: dials }]], now);
    return { ok: true };
  }

  forgetBefore(now: number) {
    this.#store.run("DELETE FROM spent WHERE day < ?", dayOf(now));
    this.#store.run("DELETE FROM salt WHERE day < ?", dayOf(now));
  }

  #spent(subject: string, now: number): Allowance {
    const [row] = this.#store.run<Allowance>(
      "SELECT * FROM spent WHERE day = ? AND subject = ?",
      dayOf(now),
      subject,
    );
    return row ?? { connections: 0, rooms: 0, ends: 0, messages: 0, bytes: 0, alerts: 0 };
  }

  #add(scopes: ReadonlyArray<Scope>, now: number) {
    for (const [, subject, amount] of scopes) {
      this.#store.run(
        `INSERT INTO spent VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET ${KINDS.map(
          (kind) => `${kind} = ${kind} + excluded.${kind}`,
        ).join(", ")}`,
        dayOf(now),
        subject,
        ...KINDS.map((kind) => amount[kind] ?? 0),
      );
    }
  }

  async #hashOf(network: string, now: number) {
    const day = dayOf(now);
    this.#store.run(
      "INSERT INTO salt VALUES (?, ?) ON CONFLICT DO NOTHING",
      day,
      hex(crypto.getRandomValues(new Uint8Array(32))),
    );
    const [salt] = this.#store.run<{ value: string }>("SELECT value FROM salt WHERE day = ?", day);
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${salt!.value} ${network}`),
    );
    return hex(new Uint8Array(digest).subarray(0, 12));
  }
}
