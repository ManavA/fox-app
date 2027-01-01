// oxlint-disable effecttsgo/node-builtin-import -- a program of its own, started without the server
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export interface Step {
  readonly afterMs: number;
  readonly update: Record<string, unknown>;
}

export const say = (text: string, afterMs = 400): Step => ({
  afterMs,
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
});

export const readFile = (file: string, text: string): ReadonlyArray<Step> => {
  const toolCallId = NodeCrypto.randomUUID();
  return [
    {
      afterMs: 500,
      update: {
        sessionUpdate: "tool_call",
        toolCallId,
        kind: "read",
        title: `Read ${file}`,
        status: "in_progress",
        rawInput: { path: file },
      },
    },
    {
      afterMs: 700,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text } }],
      },
    },
  ];
};

/** The one part of a recording that is real: it writes the file, so there is a change to look at. */
export const editFile = (
  cwd: string,
  file: string,
  edit: (text: string) => string,
): ReadonlyArray<Step> => {
  const target = NodePath.join(cwd, file);
  const oldText = NodeFS.readFileSync(target, "utf8");
  const newText = edit(oldText);
  if (newText === oldText) return [];
  NodeFS.writeFileSync(target, newText);
  const toolCallId = NodeCrypto.randomUUID();
  const change = {
    toolCallId,
    content: [{ type: "diff", path: target, oldText, newText }],
  };
  return [
    {
      afterMs: 600,
      update: {
        ...change,
        sessionUpdate: "tool_call",
        kind: "edit",
        title: `Edit ${file}`,
        status: "in_progress",
        rawInput: { path: target },
      },
    },
    {
      afterMs: 600,
      update: { ...change, sessionUpdate: "tool_call_update", status: "completed" },
    },
  ];
};
