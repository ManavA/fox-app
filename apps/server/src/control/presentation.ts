import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { hostedThreadLink } from "@t3tools/shared/threadLinks";
import type {
  ControlOverviewItem,
  ControlOverviewResult,
  ControlOverviewSection,
} from "@t3tools/contracts/controlOverview";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { dashboardCopy, sectionKeys } from "./copy.ts";

type Copy = ReturnType<typeof dashboardCopy>["copy"];

const terminalLine = (value: string) =>
  // Escape codes and direction marks in a title must not affect surrounding terminal output.
  value.replace(/\s+/gu, " ").replace(/[\p{Cc}\p{Cf}]/gu, "");

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function outcome(status: string, copy: Copy): string | undefined {
  switch (status) {
    case "failed":
    case "error":
      return copy.failed;
    case "cancelled":
    case "interrupted":
    case "rolled_back":
    case "stopped":
      return copy.stopped;
    case "waiting":
      return copy.waiting;
    default:
      return undefined;
  }
}

function itemDetails(
  item: ControlOverviewItem,
  section: ControlOverviewSection,
  copy: Copy,
  language: string,
): ReadonlyArray<string> {
  const details: string[] = [];
  const state = outcome(item.status, copy);
  if (state !== undefined && section !== "needsPerson") details.push(state);
  if (section === "upcoming") {
    const kind = ["queue", "plan", "scheduledTask"].indexOf(item.kind);
    const label = copy.kinds[kind];
    if (label !== undefined) details.push(label);
  }
  if (item.progress !== undefined) {
    const sequence = item.progress.sequence;
    if (sequence?.position !== undefined)
      details.push(`${sequence.position}/${sequence.names.length}`);
    if (sequence !== undefined && sequence.running.length > 0) {
      details.push(sequence.running.join(", "));
    } else if (item.progress.step !== null) {
      details.push(item.progress.step.name);
    }
    if (sequence?.next !== undefined) details.push(`${copy.next} ${sequence.next}`);
    details.push(`${copy.done} ${item.progress.done}`);
    if (item.progress.failed > 0) details.push(`${copy.failed} ${item.progress.failed}`);
  }
  if (item.nextAt !== undefined) {
    const time = DateTime.make(item.nextAt);
    if (Option.isSome(time))
      details.push(
        DateTime.format(time.value, {
          locale: language,
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "UTC",
        }) + " UTC",
      );
  }
  return details;
}

export function formatControlOverview(overview: ControlOverviewResult): string {
  const { copy, language } = dashboardCopy("en");
  const lines = ["Fox"];
  if (!overview.changed) return "Fox\nNo changes";
  for (const [index, key] of sectionKeys.entries()) {
    if (!overview.changedSections.includes(key)) continue;
    const section = overview.sections[key];
    lines.push(`${copy.sections[index]} (${section.total})`);
    for (const item of section.items) {
      const details = itemDetails(item, key, copy, language).map(terminalLine).join(" · ");
      lines.push(`  ${terminalLine(item.title)}${details ? ` (${details})` : ""}`);
    }
    const hidden = section.total - section.items.length;
    if (hidden > 0) lines.push(`  +${hidden}`);
  }
  return lines.join("\n");
}

const styles = `
:root{color-scheme:light dark;--bg:#f8f9fa;--panel:#fff;--ink:#1b2026;--dim:#505a66;--edge:#d9dfe5}
@media(prefers-color-scheme:dark){:root{--bg:#16191d;--panel:#202429;--ink:#edf0f4;--dim:#b1bcc7;--edge:#3a424b}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:1rem/1.5 system-ui,sans-serif}
main{max-width:65rem;margin:auto;padding:clamp(1rem,4vw,2.5rem)}
header{display:flex;align-items:baseline;justify-content:space-between;gap:1rem;margin-bottom:1.25rem}
h1,h2,p{margin:0}
h1{font-size:1.7rem}
header p,.count,.detail{color:var(--dim);font-size:.875rem}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.75rem;align-items:start}
section[aria-labelledby=needsPerson]{grid-column:1/-1}
section{padding:.8rem 1rem;border:1px solid var(--edge);border-radius:.55rem;background:var(--panel);min-width:0}
h2{display:flex;gap:.7rem;justify-content:space-between;align-items:baseline;font-size:1rem;font-weight:650}
.count{font-variant-numeric:tabular-nums}
ul{margin:.4rem 0 0;padding:0;list-style:none}
li{border-top:1px solid var(--edge);padding:.45rem 0;overflow-wrap:anywhere}
li:last-child{padding-bottom:0}
.detail{display:block}
.steps{margin:.3rem 0 0;padding-inline-start:1.5rem;font-size:.875rem;color:var(--dim)}
.steps li{border:0;padding:0}
.steps [aria-current=step]{font-weight:650;color:var(--ink)}
a{color:inherit}
li a{display:block;text-underline-offset:.15em}
li a:hover{color:var(--dim)}
@media(max-width:39rem){.grid{grid-template-columns:1fr}}
`;

export function dashboardPage(
  overview: ControlOverviewResult | "signIn" | "denied" | "unavailable",
  acceptLanguage: string,
  options: {
    readonly environmentId?: EnvironmentId;
    readonly hidePrivateDetails?: boolean;
    readonly projectLabels?: ReadonlyMap<ProjectId, string>;
  } = {},
): string {
  const { language, copy } = dashboardCopy(acceptLanguage);
  const retry = typeof overview !== "string" || overview === "unavailable";
  const body =
    overview === "signIn"
      ? `<p><a href="/">${escapeHtml(copy.signIn)}</a></p>`
      : typeof overview === "string"
        ? `<p>${escapeHtml(copy[overview])}</p>`
        : `<div class="grid">${(
            ["needsPerson", ...sectionKeys.filter((key) => key !== "needsPerson")] as const
          )
            .map((key) => {
              const { total, items } = overview.sections[key];
              if (total === 0) return "";
              const rows = items.map((item) => {
                const project =
                  item.projectId === undefined || item.kind !== "workflow"
                    ? undefined
                    : options.projectLabels?.get(item.projectId);
                const details = options.hidePrivateDetails
                  ? ""
                  : itemDetails(item, key, copy, language).map(escapeHtml).join(" · ");
                const title = `<bdi>${options.hidePrivateDetails ? "…" : escapeHtml(item.title)}</bdi>`;
                const folder =
                  project === undefined || options.hidePrivateDetails
                    ? ""
                    : `<span class="detail"><bdi>${escapeHtml(project)}</bdi></span>`;
                const label = `${folder}${title}${details ? `<span class="detail"><bdi>${details}</bdi></span>` : ""}`;
                const href =
                  !options.hidePrivateDetails &&
                  options.environmentId !== undefined &&
                  item.threadId !== undefined
                    ? new URL(
                        hostedThreadLink({
                          environmentId: options.environmentId,
                          threadId: item.threadId,
                        }),
                      ).pathname
                    : undefined;
                const sequence = options.hidePrivateDetails ? undefined : item.progress?.sequence;
                const steps =
                  sequence === undefined || sequence.names.length < 2
                    ? ""
                    : `<ol class="steps">${sequence.names.map((name) => `<li${sequence.running.includes(name) ? ' aria-current="step"' : ""}><bdi>${escapeHtml(name)}</bdi></li>`).join("")}</ol>`;
                return `<li>${href === undefined ? label : `<a href="${escapeHtml(href)}">${label}</a>`}${steps}</li>`;
              });
              if (total > items.length)
                rows.push(`<li class="detail">+${total - items.length}</li>`);
              const heading = copy.sections[sectionKeys.indexOf(key)] ?? "";
              return `<section aria-labelledby="${key}"><h2 id="${key}">${escapeHtml(heading)}<span class="count">${total}</span></h2><ul>${rows.join("")}</ul></section>`;
            })
            .join("")}</div>`;
  return `<!doctype html>
<html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${retry ? '<meta http-equiv="refresh" content="15">' : ""}
<title>Fox</title><style>${styles}</style></head>
<body><main><header><h1>Fox</h1><p>${escapeHtml(copy.readOnly)}</p></header>${body}</main></body></html>`;
}
