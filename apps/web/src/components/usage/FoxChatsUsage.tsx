import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { Link } from "@tanstack/react-router";
import { T, useGT, useLocale } from "gt-react";

import { bareReason } from "../../lib/bareReason";
import { chatUsage, useCostWords } from "../../state/chatUsage";
import { useEnvironmentQuery } from "../../state/query";

const SHOWN_CHATS = 50;

/** The chats of one computer with what each used, without the history of any agent. */
export function FoxChatsUsage({
  environmentId,
  since,
}: {
  readonly environmentId: EnvironmentId;
  readonly since: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const costWords = useCostWords();
  const usage = useEnvironmentQuery(chatUsage({ environmentId, input: { since } }));
  if (usage.data === null) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {usage.error
          ? gt`This computer could not say what its chats used: ${{ reason: bareReason(usage.error) }}.`
          : gt`Loading…`}
      </p>
    );
  }
  const { chats } = usage.data;
  if (chats.length === 0) {
    return (
      <p role="status" className="py-8 text-center text-sm text-muted-foreground">
        <T>No chat worked in this time.</T>
      </p>
    );
  }
  const priced = chats.filter((chat) => chat.costUsd !== null);
  const total = costWords(
    {
      costUsd:
        priced.length === 0 ? null : priced.reduce((sum, chat) => sum + (chat.costUsd ?? 0), 0),
      partial: chats.some((chat) => chat.partial),
    },
    locale,
  );
  const tokens = chats.reduce((sum, chat) => sum + chat.inputTokens + chat.outputTokens, 0);
  return (
    <table className="w-full table-fixed text-sm">
      <thead className="text-xs text-muted-foreground">
        <tr className="border-b">
          <th scope="col" className="py-2 text-start font-medium">
            <T>Chat</T>
          </th>
          <th scope="col" className="w-20 py-2 text-end font-medium">
            <T>Tokens</T>
          </th>
          <th scope="col" className="w-32 py-2 text-end font-medium">
            <T>Cost</T>
          </th>
        </tr>
      </thead>
      <tbody className="tabular-nums">
        <tr className="border-b font-medium">
          <th scope="row" className="py-2 text-start font-medium">
            <T>All chats</T>
          </th>
          <td className="py-2 text-end">{formatTokens(tokens, locale)}</td>
          <td className="py-2 text-end">{total}</td>
        </tr>
        {chats.slice(0, SHOWN_CHATS).map((chat) => (
          <tr key={chat.threadId} className="border-b border-border/60">
            <td className="truncate py-2 pe-3">
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: chat.threadId }}
                className="underline-offset-2 hover:underline"
              >
                {chat.title}
              </Link>
            </td>
            <td className="py-2 text-end">
              {formatTokens(chat.inputTokens + chat.outputTokens, locale)}
            </td>
            <td className="py-2 text-end">{costWords(chat, locale)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
