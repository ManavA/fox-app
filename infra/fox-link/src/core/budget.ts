import { dayOf, nextDayAt, type Allowance, type DailyLimits } from "./limits.ts";
import type { Store } from "./store.ts";

export interface Spend extends Partial<Allowance> {
  readonly room: string;
  readonly key: string;
  /** The caller's address on a new connection; afterwards the tag that came back for it. */
  readonly from: { readonly address: string } | { readonly tag: string };
}
export type Decision =
  | { readonly ok: true; readonly tag: string }
  | { readonly ok: false; readonly scope: keyof DailyLimits; readonly until: number };

const KINDS = ["connections", "rooms", "messages", "bytes", "alerts"] as const;

/** The first half of an IPv6 address is one customer; the rest changes at will. */
const network = (full: string) => {
  const address = full.toLowerCase().replace(/^::ffff:(?=\d+\.)/, "");
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.split("::");
  const front = head.split(":").filter(Boolean);
  const back = tail?.split(":").filter(Boolean) ?? [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - front.length - back.length);
  return [...front, ...Array.from({ length: zeros }, () => "0"), ...back]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":");
};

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
       messages INTEGER, bytes INTEGER, alerts INTEGER, PRIMARY KEY (day, subject)) WITHOUT ROWID`,
    );
    store.run("CREATE TABLE IF NOT EXISTS salt (day INTEGER PRIMARY KEY, value TEXT)");
  }

  async spend(input: Spend, now: number): Promise<Decision> {
    const tag = "tag" in input.from ? input.from.tag : await this.#tag(input.from.address, now);
    const day = dayOf(now);
    const subjects = [
      ["all", "all"],
      ["room", `room:${input.room}`],
      ["key", `key:${input.key}`],
      ["address", `address:${tag}`],
    ] as const;
    for (const [scope, subject] of subjects) {
      const [row] = this.#store.run<Allowance>(
        "SELECT * FROM spent WHERE day = ? AND subject = ?",
        day,
        subject,
      );
      const over = KINDS.some((kind) => {
        const wanted = input[kind] ?? 0;
        return wanted > 0 && (row?.[kind] ?? 0) + wanted > this.#limits[scope][kind];
      });
      if (over) return { ok: false, scope, until: nextDayAt(now) };
    }
    for (const [, subject] of subjects) {
      this.#store.run(
        `INSERT INTO spent VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET
         connections = connections + excluded.connections, rooms = rooms + excluded.rooms,
         messages = messages + excluded.messages, bytes = bytes + excluded.bytes,
         alerts = alerts + excluded.alerts`,
        day,
        subject,
        ...KINDS.map((kind) => input[kind] ?? 0),
      );
    }
    return { ok: true, tag };
  }

  forgetBefore(now: number) {
    this.#store.run("DELETE FROM spent WHERE day < ?", dayOf(now));
    this.#store.run("DELETE FROM salt WHERE day < ?", dayOf(now));
  }

  async #tag(address: string, now: number) {
    const day = dayOf(now);
    this.#store.run(
      "INSERT INTO salt VALUES (?, ?) ON CONFLICT DO NOTHING",
      day,
      hex(crypto.getRandomValues(new Uint8Array(32))),
    );
    const [salt] = this.#store.run<{ value: string }>("SELECT value FROM salt WHERE day = ?", day);
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${salt!.value} ${network(address)}`),
    );
    return hex(new Uint8Array(digest).subarray(0, 12));
  }
}
