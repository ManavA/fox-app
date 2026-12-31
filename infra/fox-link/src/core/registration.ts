import { LINK_CLOCK_WINDOW_MS, linkBodyHash, toBase64Url } from "@t3tools/shared/foxLink/protocol";
import type { Refusal } from "./gate.ts";
import { dayOf, nextDayAt, UTC_DAY_MS } from "./limits.ts";
import type { Store } from "./store.ts";

const ADMISSIONS = { key: 24, network: 100, global: 5_000 };

export type RegistrationDecision = Refusal | { readonly expiresAt: number };
export type RegistrationAdmission =
  | Refusal
  | { readonly expiresAt: number; readonly dayEndsAt: number };

interface Lease {
  readonly day: number;
  readonly expires: number;
}

export class Registration {
  readonly #store: Store;

  constructor(store: Store) {
    this.#store = store;
    store.run(
      "CREATE TABLE IF NOT EXISTS enrolled (key TEXT PRIMARY KEY, day INTEGER, expires INTEGER) WITHOUT ROWID",
    );
    store.run(
      "CREATE TABLE IF NOT EXISTS registration_usage (day INTEGER, subject TEXT, used INTEGER, PRIMARY KEY (day, subject)) WITHOUT ROWID",
    );
    store.run("CREATE TABLE IF NOT EXISTS registration_salt (day INTEGER PRIMARY KEY, value TEXT)");
  }

  admit(key: string, network: string, now: number): RegistrationAdmission {
    const day = dayOf(now);
    const lease = this.#lease(key);
    if (lease === undefined || lease.expires <= now) return { reason: "refused" };
    const salt = this.#salt(day);
    const subjects = [
      ["relay", ADMISSIONS.global],
      [`key:${key}`, ADMISSIONS.key],
      [`network:${linkBodyHash(`${salt}\n${network}`)}`, ADMISSIONS.network],
    ] as const;
    if (subjects.some(([subject, limit]) => this.#used(day, subject) >= limit)) {
      return { reason: "limit", until: nextDayAt(now) };
    }
    for (const [subject] of subjects) this.#add(day, subject);
    return { expiresAt: lease.expires, dayEndsAt: nextDayAt(now) };
  }

  grant(
    claim: { readonly key: string; readonly at: number },
    network: string,
    now: number,
    allowNew: boolean,
    limits: { readonly global: number; readonly network: number },
  ): RegistrationDecision {
    const day = dayOf(now);
    if (dayOf(claim.at) !== day || Math.abs(claim.at - now) > LINK_CLOCK_WINDOW_MS)
      return { reason: "clock", until: now };
    const previous = this.#lease(claim.key);
    if (!allowNew && (previous === undefined || previous.expires <= now)) {
      return { reason: "refused" };
    }
    if (previous?.day === day) return { expiresAt: previous.expires };
    if (this.#used(day, "all") >= limits.global) return { reason: "limit", until: nextDayAt(now) };
    const subject = linkBodyHash(`${this.#salt(day)}\n${network}`);
    if (this.#used(day, subject) >= limits.network) {
      return { reason: "limit", until: nextDayAt(now) };
    }
    this.#add(day, "all");
    this.#add(day, subject);
    const expiresAt = nextDayAt(now) + 29 * UTC_DAY_MS;
    this.#store.run("INSERT OR REPLACE INTO enrolled VALUES (?, ?, ?)", claim.key, day, expiresAt);
    return { expiresAt };
  }

  forgetBefore(now: number): boolean {
    this.#store.run("DELETE FROM enrolled WHERE expires <= ?", now);
    this.#store.run("DELETE FROM registration_usage WHERE day < ?", dayOf(now));
    this.#store.run("DELETE FROM registration_salt WHERE day < ?", dayOf(now));
    return this.#store.run("SELECT 1 FROM enrolled LIMIT 1").length > 0;
  }

  #lease(key: string) {
    return this.#store.run<Lease>("SELECT day, expires FROM enrolled WHERE key = ?", key)[0];
  }

  #salt(day: number) {
    const [existing] = this.#store.run<{ value: string }>(
      "SELECT value FROM registration_salt WHERE day = ?",
      day,
    );
    if (existing !== undefined) return existing.value;
    const salt = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    this.#store.run("INSERT INTO registration_salt VALUES (?, ?)", day, salt);
    return salt;
  }

  #add(day: number, subject: string) {
    this.#store.run(
      "INSERT INTO registration_usage VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET used = used + 1",
      day,
      subject,
    );
  }

  #used(day: number, subject: string) {
    return (
      this.#store.run<{ used: number }>(
        "SELECT used FROM registration_usage WHERE day = ? AND subject = ?",
        day,
        subject,
      )[0]?.used ?? 0
    );
  }
}
