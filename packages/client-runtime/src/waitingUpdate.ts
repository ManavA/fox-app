import type { RunningWork } from "@t3tools/contracts/desktopBootstrap";
import { updateHolderTitle } from "@t3tools/shared/updateHolders";
import { mSource, msg, type M } from "gt-i18n";

import { formatConjunctionList } from "./listFormat.ts";

const NAMED_WORK = 3;
const NOTICE_AFTER_MS = 24 * 60 * 60 * 1000;

const titleOf = ({ holder, subject, title }: RunningWork, m: M) =>
  holder === undefined ? title : updateHolderTitle(holder, subject, title, m);

/** Settings shows a waiting update at once. Everywhere else it stays quiet for a day. */
export const waitingUpdateNoticeAt = (since: string) => Date.parse(since) + NOTICE_AFTER_MS;

/** The work a restart would stop: "pnpm dev, Fix login, and 2 more". */
export function runningWorkText(
  blockers: ReadonlyArray<RunningWork>,
  locale: string,
  m: M = mSource,
): string {
  const named = blockers.filter(({ title }) => title !== "").map((work) => titleOf(work, m));
  if (named.length === 0) return m(msg("running work"));
  const shown = named.slice(0, NAMED_WORK);
  const more = blockers.length - shown.length;
  return formatConjunctionList(
    more > 0 ? [...shown, m(msg`${{ count: more }} more`)] : shown,
    locale,
    m,
  );
}

function workingFor(since: string, now: number, m: M): string {
  const minutes = Math.max(1, Math.floor((now - Date.parse(since)) / 60_000));
  return minutes < 60
    ? m(msg`${{ minutes }} min`)
    : m(msg`${{ hours: Math.floor(minutes / 60) }} h ${{ minutes: minutes % 60 }} min`);
}

/** With `now`, names the work that runs longest and for how long. */
export function waitingUpdateText(
  waiting: { readonly blockers: ReadonlyArray<RunningWork>; readonly problem?: string },
  locale: string,
  m: M = mSource,
  now?: number,
): string {
  if (waiting.problem !== undefined) return waiting.problem;
  const longest = waiting.blockers.find(({ title, since }) => title !== "" && since !== undefined);
  if (now === undefined || longest?.since === undefined) {
    return m(
      msg`Update ready. Waits for ${{ work: runningWorkText(waiting.blockers, locale, m) }}.`,
    );
  }
  const time = workingFor(longest.since, now, m);
  const more = waiting.blockers.length - 1;
  return more === 0
    ? m(msg`Waits for: ${{ work: titleOf(longest, m) }}, working for ${{ time }}`)
    : m(
        msg`Waits for: ${{ work: titleOf(longest, m) }}, working for ${{ time }}, and ${{ count: more }} more`,
      );
}

export const updateNowQuestion = (
  blockers: ReadonlyArray<RunningWork>,
  locale: string,
  m: M = mSource,
): string => m(msg`Update now? This stops ${{ work: runningWorkText(blockers, locale, m) }}.`);
