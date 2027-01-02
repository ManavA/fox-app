import { readComputerCode, type ScriptCall } from "./computerCode.ts";

const codeOf = (input: unknown): string =>
  typeof input === "object" && input !== null && "code" in input && typeof input.code === "string"
    ? input.code
    : "";

/** OpenCode gives an agent one tool, "execute", that runs a script, and the script calls the real tools. */
export const isToolScript = (toolName: string | null | undefined): boolean =>
  toolName === "execute";

const known = new WeakMap<object, ReadonlyArray<ScriptCall>>();

/** The tools a script calls, in the order they are written. Undefined when the tool is no script. */
export function toolScriptCalls(
  toolName: string | null | undefined,
  input: unknown,
): ReadonlyArray<ScriptCall> | undefined {
  if (!isToolScript(toolName)) return undefined;
  if (typeof input !== "object" || input === null) return [];
  const before = known.get(input);
  if (before !== undefined) return before;
  const { calls } = readComputerCode(codeOf(input), undefined, true);
  known.set(input, calls);
  return calls;
}

/**
 * The tool a step is about: the first real tool that a script calls, and how many more follow.
 * Every other tool stands for itself.
 */
export function calledTool<
  Call extends { readonly toolName?: string | null | undefined; readonly input?: unknown },
>(call: Call): { readonly call: Call; readonly more: number } {
  const calls = toolScriptCalls(call.toolName, call.input) ?? [];
  const real = calls.filter(({ toolName }) => toolName !== "ToolSearch");
  const first = real[0] ?? calls[0];
  return first === undefined
    ? { call, more: 0 }
    : { call: { ...call, ...first }, more: Math.max(0, real.length - 1) };
}

/** "#12 +2" for a script that does two more things. */
export const withMore = (subject: string | undefined, more: number) =>
  subject === undefined || more === 0 ? subject : subject + " +" + more;
