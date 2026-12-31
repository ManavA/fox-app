import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { EXAMPLE_AGENT_INSTANCE_ID } from "@t3tools/contracts/sampleProject";
import { T } from "gt-react";

import { useConnectAgent } from "../../hooks/useConnectAgent";
import { Button } from "../ui/button";
import { useExampleWords } from "./useExampleWords";

/** After a question of the person that no recorded run answers: the way to a real agent. */
export function ExampleOnly({
  environmentId,
  instanceId,
  message,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId | undefined;
  readonly message: string | null;
}) {
  const { fix, note } = useExampleWords();
  const connectAgent = useConnectAgent();
  if (instanceId !== EXAMPLE_AGENT_INSTANCE_ID || message === null) return null;
  if ([fix, note].includes(message.trim())) return null;
  return (
    <div
      role="status"
      className="pointer-events-auto mx-auto flex w-fit max-w-[calc(100%-2rem)] flex-wrap items-center gap-3 pt-3 text-sm"
    >
      <T>Your own questions need an agent.</T>
      <Button size="xs" onClick={() => connectAgent(environmentId)}>
        <T>Connect an agent</T>
      </Button>
    </div>
  );
}
