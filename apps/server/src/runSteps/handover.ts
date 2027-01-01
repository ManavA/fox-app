import type { RunStep } from "@t3tools/contracts/runSteps";

const HANDOVER_MAX_CHARS = 12_000;
const REQUEST_MAX_CHARS = 4_000;
const SAID_MAX_CHARS = 4_000;

const cut = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max)}\n[shortened]`;

/** The first message of a chat that starts at a step: the person's words, then what came before. */
export function handoverMessage(input: {
  readonly instructions: string;
  readonly step: number;
  readonly steps: ReadonlyArray<RunStep>;
  readonly conversation: ReadonlyArray<{
    readonly type: "user_message" | "assistant_message";
    readonly text: string;
  }>;
}): string {
  const requests = input.conversation.filter((entry) => entry.type === "user_message");
  const said = input.conversation.filter((entry) => entry.type === "assistant_message");
  const before = input.steps.filter((step) => step.number <= input.step);
  const head = [
    input.instructions.trim(),
    "---",
    `This chat starts from step ${input.step} of an earlier run. The files here are as they were after that step; anything the run did later is gone. The following is a record of that run up to there, not a new request.`,
    `Request then:\n${cut(requests.map((entry) => entry.text).join("\n\n"), REQUEST_MAX_CHARS)}`,
    ...(said.length === 0
      ? []
      : [
          `Said along the way (newest last):\n${said
            .map((entry) => entry.text.trim())
            .join("\n\n")
            .slice(-SAID_MAX_CHARS)}`,
        ]),
  ].join("\n\n");
  const lines: Array<string> = [];
  let room =
    HANDOVER_MAX_CHARS - Math.min(head.length - input.instructions.length, HANDOVER_MAX_CHARS);
  for (const step of before.toReversed()) {
    const line = `${step.number}. ${step.label || step.kind}${step.failed ? " (failed)" : ""}${
      step.permanent === undefined ? "" : ` (${step.permanent}, not undone)`
    }`;
    room -= line.length + 1;
    if (room < 0) break;
    lines.unshift(line);
  }
  const left = before.length - lines.length;
  return `${head}\n\nSteps:\n${left > 0 ? `[${left} earlier steps left out]\n` : ""}${lines.join("\n")}`;
}
