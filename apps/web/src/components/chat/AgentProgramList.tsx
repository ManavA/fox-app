import type { AgentProgram } from "@t3tools/contracts/agentPrograms";
import { T, Var } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import { formatDateTimeTimestamp } from "../../timestampFormat";

/** Every program that a "stop" would end, so nobody agrees to one they did not see. */
export function AgentProgramList({ programs }: { readonly programs: ReadonlyArray<AgentProgram> }) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <ul className="flex flex-col gap-3 text-sm">
      {programs.map(({ pid, startedAt, name, command, chat, since }) => (
        <li key={`${pid}:${startedAt}`} className="flex flex-col gap-0.5">
          <span className="font-medium">{name}</span>
          <code className="break-all text-xs text-muted-foreground">{command}</code>
          <span className="text-xs text-muted-foreground">
            <T>
              Chat “<Var>{chat}</Var>”, since{" "}
              <Var>{formatDateTimeTimestamp(since, timestampFormat)}</Var>
            </T>
          </span>
        </li>
      ))}
    </ul>
  );
}
