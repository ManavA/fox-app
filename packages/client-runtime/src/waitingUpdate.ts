import type { RunningWork } from "@t3tools/contracts/desktopBootstrap";
import { mSource, msg, type M } from "gt-i18n";

import { formatConjunctionList } from "./listFormat.ts";

const NAMED_WORK = 3;
const NOTICE_AFTER_MS = 24 * 60 * 60 * 1000;

/** Settings shows a waiting update at once. Everywhere else it stays quiet for a day. */
export const waitingUpdateNoticeAt = (since: string) => Date.parse(since) + NOTICE_AFTER_MS;

/** The work a restart would stop: "pnpm dev, Fix login, and 2 more". */
export function runningWorkText(
  blockers: ReadonlyArray<RunningWork>,
  locale: string,
  m: M = mSource,
): string {
  const named = blockers.filter(({ title }) => title !== "").map(({ title }) => title);
  if (named.length === 0) return m(msg("running work"));
  const shown = named.slice(0, NAMED_WORK);
  const more = blockers.length - shown.length;
  return formatConjunctionList(
    more > 0 ? [...shown, m(msg`${{ count: more }} more`)] : shown,
    locale,
    m,
  );
}

export const waitingUpdateText = (
  waiting: { readonly blockers: ReadonlyArray<RunningWork>; readonly problem?: string },
  locale: string,
  m: M = mSource,
): string =>
  waiting.problem ??
  m(msg`Update ready. Waits for ${{ work: runningWorkText(waiting.blockers, locale, m) }}.`);

export const updateNowQuestion = (
  blockers: ReadonlyArray<RunningWork>,
  locale: string,
  m: M = mSource,
): string => m(msg`Update now? This stops ${{ work: runningWorkText(blockers, locale, m) }}.`);
