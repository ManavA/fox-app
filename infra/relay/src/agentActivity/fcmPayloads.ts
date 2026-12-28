import type { RelayAgentActivityAggregateState } from "@t3tools/contracts/relay";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";
import { activityPhasePriority, aggregateExpiresAt } from "./agentActivityAggregate.ts";

/**
 * Lets the device ignore pushes for an account it no longer has without FCM
 * seeing the account id. Builds before 2.4.0 only match the raw `user_id`.
 */
export function androidRecipientData(userId: string, deviceId: string, appVersion: string | null) {
  const readsHash =
    appVersion !== null &&
    parseSemver(appVersion) !== null &&
    compareSemverVersions(appVersion, "2.4.0") >= 0;
  return {
    device_id: deviceId,
    user_hash: hashTelemetryId(`${userId}:${deviceId}`),
    ...(readsHash ? {} : { user_id: userId }),
  };
}

export function androidActivityData(aggregate: RelayAgentActivityAggregateState | null) {
  const rows = [...(aggregate?.activities ?? [])].sort(
    (a, b) => activityPhasePriority(a.phase) - activityPhasePriority(b.phase),
  );
  const activeCount = aggregate?.activeCount ?? 0;
  const attentionCount = rows.filter((row) => activityPhasePriority(row.phase) === 0).length;
  const failed = rows.some((row) => row.phase === "failed");
  const clean = (value: string) => value.replace(/\s+/g, " ").trim();
  const lines = rows.map((row) =>
    [row.status, clean(row.threadTitle), clean(row.projectTitle)].join("\t"),
  );
  const hero = rows[0];
  const title =
    activeCount > 0
      ? `${activeCount} active agent${activeCount === 1 ? "" : "s"}${attentionCount ? ` · ${attentionCount} need${attentionCount === 1 ? "s" : ""} attention` : ""}`
      : failed
        ? "Agent work failed"
        : "Agent work completed";
  const expiresAt = aggregate ? aggregateExpiresAt(aggregate) : 0;
  return {
    active: String(activeCount > 0),
    activity_chip: activeCount > 0 ? (attentionCount > 0 ? "Review" : "Active") : "",
    activity_title: title,
    activity_phase: hero?.phase ?? "",
    activity_active_count: String(activeCount),
    activity_attention_count: String(attentionCount),
    activity_body: hero
      ? `${hero.status}: ${clean(hero.threadTitle)} · ${clean(hero.projectTitle)}`
      : "",
    ...Object.fromEntries(lines.map((line, index) => [`activity_line_${index}`, line])),
    activity_path: rows[0]?.deepLink ?? "/",
    activity_expires_at: String(expiresAt),
  };
}

const fcmEncoder = new TextEncoder();
const oversized = (data: Readonly<Record<string, string>>) =>
  fcmEncoder.encode(JSON.stringify(data)).length > 3800;

function trimFcmText(input: Readonly<Record<string, string>>): Record<string, string> {
  const data = { ...input };
  const textKeys = Object.keys(data).filter(
    (key) => key.endsWith("_body") || key.endsWith("_title") || key.startsWith("activity_line_"),
  );
  while (oversized(data)) {
    const key = textKeys.sort(
      (a, b) => fcmEncoder.encode(data[b]!).length - fcmEncoder.encode(data[a]!).length,
    )[0];
    if (!key) break;
    if (data[key]!.length <= 8) {
      textKeys.splice(textKeys.indexOf(key), 1);
      continue;
    }
    const parts = key.startsWith("activity_line_") ? data[key]!.split("\t") : [data[key]!];
    const part = parts.length === 3 ? (parts[1]!.length > parts[2]!.length ? 1 : 2) : 0;
    const characters = Array.from(parts[part]!);
    // Five characters would become four plus the ellipsis and never shrink.
    if (characters.length <= 5) {
      textKeys.splice(textKeys.indexOf(key), 1);
      continue;
    }
    parts[part] =
      characters
        .slice(0, Math.floor(characters.length * 0.8))
        .join("")
        .trimEnd() + "…";
    data[key] = parts.join("\t");
  }
  return data;
}

/** Fit grouped alerts without truncating routes or losing any member that fits on its own. */
export function fitFcmPayloads(
  input: Readonly<Record<string, string>>,
): ReadonlyArray<Record<string, string>> {
  const prefix = input.alert_attention_paths ? "alert_attention" : "alert_group";
  const pathsKey = `${prefix}_paths`;
  const titlesKey = `${prefix}_titles`;
  const fitSingle = (data: Record<string, string>) => {
    if (oversized(data)) {
      for (const key of Object.keys(data)) {
        if (key.startsWith("activity_")) delete data[key];
      }
      data.active = "false";
    }
    if (oversized(data)) {
      for (const key of Object.keys(data)) {
        if (key.startsWith("alert_")) delete data[key];
      }
    }
    if (oversized(data)) {
      delete data.clear_attention_group;
      delete data.clear_attention_path;
    }
    return data;
  };
  if (!input[pathsKey] || !input[titlesKey]) return [fitSingle(trimFcmText(input))];

  const paths: string[] = JSON.parse(input[pathsKey]);
  const titles: string[] = JSON.parse(input[titlesKey]);
  const members = paths.map((path, index) => ({ path, name: titles[index]! }));
  const pack = (rows: typeof members): ReadonlyArray<Record<string, string>> => {
    const targets = rows.map(({ path }) => path);
    const names = rows.map(({ name }) => name);
    const split = targets.length !== paths.length;
    const title =
      targets.length === 1
        ? names[0]!
        : `${targets.length} agents ${prefix === "alert_attention" ? "need attention" : "finished"}`;
    const data: Record<string, string> = {
      ...input,
      ...(split
        ? {
            alert_id: hashTelemetryId(JSON.stringify([input.alert_id, ...targets])),
            alert_title: title,
          }
        : {}),

      alert_path: targets[0]!,
      alert_body: split ? (targets.length === 1 ? "" : names.join(", ")) : input.alert_body!,
      [pathsKey]: JSON.stringify(targets),
      [titlesKey]: JSON.stringify(names),
    };
    for (const limit of [24, 12, 6, 1]) {
      if (!oversized(data)) break;
      const shortened = names.map((name) => {
        const chars = Array.from(name);
        return chars.length <= limit ? name : `${chars.slice(0, limit).join("")}…`;
      });
      data[titlesKey] = JSON.stringify(shortened);
    }
    const fitted = trimFcmText(data);
    if (!oversized(fitted)) return [fitted];
    if (rows.length === 1) return [fitSingle(fitted)];
    const ordered = split ? rows : rows.toSorted((a, b) => a.path.localeCompare(b.path));
    const middle = Math.ceil(ordered.length / 2);
    return [...pack(ordered.slice(0, middle)), ...pack(ordered.slice(middle))];
  };
  return pack(members);
}
