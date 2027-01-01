import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { ChatUsage } from "@t3tools/contracts/chatUsage";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { useGT } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";

export const chatUsage = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:chat-usage",
  tag: WS_METHODS.serverGetChatUsage,
  staleTimeMs: 0,
});

/** The price of a chat in words. Null when no part of it has a known price. */
export function useCostWords() {
  const gt = useGT();
  return ({ costUsd, partial }: Pick<ChatUsage, "costUsd" | "partial">, locale?: string) => {
    if (costUsd === null) return null;
    if (costUsd === 0 && !partial) return gt({ context: "a price of zero" })`free`;
    if (costUsd < 0.01 && !partial) return gt`under ${{ cost: formatUsd(0.01, locale) }}`;
    const cost = formatUsd(costUsd, locale);
    return partial ? gt`more than ${{ cost }}` : gt`about ${{ cost }}`;
  };
}
