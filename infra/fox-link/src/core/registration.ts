import { LINK_CLOCK_WINDOW_MS, linkBodyHash, toBase64Url } from "@t3tools/shared/foxLink/protocol";
import { siteOf } from "./address.ts";
import type { Refusal } from "./gate.ts";
import { NEWCOMER_SHARE, dayOf, nextDayAt, UTC_DAY_MS } from "./limits.ts";
import type { Store } from "./store.ts";

/** Every try counts here. How many lines a key may have is up to the budget. */
const ADMISSIONS = { key: 600, network: 600, site: 600, global: 5_000 };
/** A renewal costs no more than an admission, and new keys must not be able to use up its share. */
const RENEWALS_PER_NEW_KEY = 10;

export type RegistrationDecision = Refusal | { readonly expiresAt: number };

interface Lease {
  readonly day: number;
  readonly expires: number;
  /** The day of its first grant. */
  readonly since: number;
}

export class Registration {
  readonly #store: Store;

  constructor(store: Store) {
    this.#store = store;
    store.run(
      "CREATE TABLE IF NOT EXISTS enrolled (key TEXT PRIMARY KEY, day INTEGER, expires INTEGER, since INTEGER) WITHOUT ROWID",
    );
    store.run(
      "CREATE TABLE IF NOT EXISTS registration_usage (day INTEGER, subject TEXT, used INTEGER, PRIMARY KEY (day, subject)) WITHOUT ROWID",
    );
    store.run("CREATE TABLE IF NOT EXISTS registration_salt (day INTEGER PRIMARY KEY, value TEXT)");
  }

  admit(key: string, network: string, now: number): RegistrationDecision {
    const day = dayOf(now);
    const lease = this.#lease(key);
    if (lease === undefined || lease.expires <= now) return { reason: "refused" };
    const newcomers = Math.floor(ADMISSIONS.global * NEWCOMER_SHARE);
    const subjects = [
      ["relay", lease.since === day ? newcomers : ADMISSIONS.global],
      [`key:${key}`, ADMISSIONS.key],
      ...this.#networks(day, network, "admit", ADMISSIONS),
    ] as const;
    if (subjects.some(([subject, limit]) => this.#used(day, subject) >= limit)) {
      return { reason: "limit", until: nextDayAt(now) };
    }
    for (const [subject] of subjects) this.#add(day, subject);
    return { expiresAt: lease.expires };
  }

  grant(
    claim: { readonly key: string; readonly at: number },
    network: string,
    now: number,
    allowNew: boolean,
    limits: { readonly global: number; readonly network: number; readonly site: number },
  ): RegistrationDecision {
    const day = dayOf(now);
    if (dayOf(claim.at) !== day || Math.abs(claim.at - now) > LINK_CLOCK_WINDOW_MS)
      return { reason: "clock", until: now };
    const previous = this.#lease(claim.key);
    if (!allowNew && (previous === undefined || previous.expires <= now)) {
      return { reason: "refused" };
    }
    if (previous?.day === day) return { expiresAt: previous.expires };
    const renews = previous !== undefined && previous.expires > now;
    const times = renews ? RENEWALS_PER_NEW_KEY : 1;
    const subjects = [
      [renews ? "renewals" : "all", limits.global * times],
      ...this.#networks(day, network, renews ? "renew" : "grant", {
        network: limits.network * times,
        site: limits.site * times,
      }),
    ] as const;
    if (subjects.some(([subject, limit]) => this.#used(day, subject) >= limit)) {
      return { reason: "limit", until: nextDayAt(now) };
    }
    for (const [subject] of subjects) this.#add(day, subject);
    const expiresAt = nextDayAt(now) + 29 * UTC_DAY_MS;
    this.#store.run(
      "INSERT OR REPLACE INTO enrolled VALUES (?, ?, ?, ?)",
      claim.key,
      day,
      expiresAt,
      previous?.since ?? day,
    );
    return { expiresAt };
  }

  forgetBefore(now: number): boolean {
    this.#store.run("DELETE FROM enrolled WHERE expires <= ?", now);
    this.#store.run("DELETE FROM registration_usage WHERE day < ?", dayOf(now));
    this.#store.run("DELETE FROM registration_salt WHERE day < ?", dayOf(now));
    return this.#store.run("SELECT 1 FROM enrolled LIMIT 1").length > 0;
  }

  #lease(key: string) {
    return this.#store.run<Lease>("SELECT day, expires, since FROM enrolled WHERE key = ?", key)[0];
  }

  /** An IPv6 network counts for itself and for its /48; an IPv4 address only once. */
  #networks(
    day: number,
    network: string,
    use: "admit" | "grant" | "renew",
    limits: { readonly network: number; readonly site: number },
  ) {
    const named = (kind: string, address: string) =>
      `${use}:${kind}:${linkBodyHash(`${this.#salt(day)}\n${address}`)}`;
    const site = siteOf(network);
    const own = [named("network", network), limits.network] as const;
    return site === network ? [own] : [own, [named("site", site), limits.site] as const];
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
