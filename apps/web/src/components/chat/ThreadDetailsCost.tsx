import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { useGT, useLocale } from "gt-react";
import { useEffect, useRef } from "react";

import { chatUsage, useCostWords } from "../../state/chatUsage";
import { useQuietThreadShellSelector } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

/** What this chat used so far, from Fox's own counts. */
export function ThreadDetailsCost({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const locale = useLocale();
  const costWords = useCostWords();
  const known = useAtomValue(
    serverEnvironment.configValueAtom(threadRef.environmentId),
    (config) => config?.environment.capabilities.chatUsage === true,
  );
  const usage = useEnvironmentQuery(
    known
      ? chatUsage({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const { refresh } = usage;
  const finishedAt = useQuietThreadShellSelector(
    threadRef,
    (shell) => shell?.latestRun?.completedAt ?? null,
  );
  const askedFor = useRef(finishedAt);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server again when an answer ends
  useEffect(() => {
    if (askedFor.current === finishedAt) return;
    askedFor.current = finishedAt;
    refresh();
  }, [finishedAt, refresh]);
  const chat = usage.data?.chats[0];
  if (!chat) return null;
  const cost = costWords(chat, locale);
  const tokens = formatTokens(chat.inputTokens + chat.outputTokens, locale);
  return (
    <ThreadDetailsSection
      headingId="thread-details-cost-heading"
      title={gt`Used by this chat`}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <SharedTooltipTrigger
        render={<dl className="flex h-6 items-center justify-between gap-3 px-2.5 text-xs" />}
        label={gt`${{ input: formatTokens(chat.inputTokens, locale) }} read, ${{ output: formatTokens(chat.outputTokens, locale) }} written`}
      >
        <dt className="text-muted-foreground">{gt`This chat`}</dt>
        <dd className="tabular-nums">
          {cost === null ? gt`${{ tokens }} tokens` : gt`${{ tokens }} tokens, ${{ cost }}`}
        </dd>
      </SharedTooltipTrigger>
    </ThreadDetailsSection>
  );
}
