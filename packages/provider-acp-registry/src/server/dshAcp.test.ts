import type { AcpToolCallState } from "@t3tools/provider-acp/server/runtimeModel";
import { describe, expect, it } from "vite-plus/test";

import { normalizeDshToolCall } from "./dshAcp.ts";

const done = (
  title: string,
  kind: string,
  rawInput: Record<string, unknown>,
  text: string,
): AcpToolCallState => ({
  toolCallId: "call",
  title,
  kind,
  status: "completed",
  data: { title, rawInput, content: [{ type: "content", content: { type: "text", text } }] },
});

describe("normalizeDshToolCall", () => {
  it("reads a command's exit code out of its text", () => {
    const tool = done("bash", "execute", { command: "tsc" }, "1 error\n[exit code: 2]");
    expect(normalizeDshToolCall(tool).data.rawOutput).toEqual({ exitCode: 2, output: "1 error" });
    const fine = done("bash", "execute", { command: "tsc" }, "ok");
    expect(normalizeDshToolCall(fine).data.rawOutput).toEqual({ exitCode: 0, output: "ok" });
  });

  it("reads the persistent shell's final exit marker", () => {
    const tool = done(
      "bash",
      "execute",
      { command: "npm test" },
      "failed\n[Command finished with exit code 1]",
    );
    expect(normalizeDshToolCall(tool).data.rawOutput).toEqual({ exitCode: 1, output: "failed" });
  });

  it.each([
    "[still running after 100ms; moved to background job 1]",
    "[killed by signal: SIGTERM]",
    "[timed out after 100ms]",
  ])("does not infer success from a completed tool with %s", (marker) => {
    const tool = done("bash", "execute", { command: "npm test" }, marker);
    expect(normalizeDshToolCall(tool)).toBe(tool);
  });

  it("normalizes the exit marker on a failed Bash update", () => {
    const update: AcpToolCallState = {
      ...done("bash", "execute", { command: "npm test" }, "failed\n[exit code: 1]"),
      status: "failed",
    };
    expect(normalizeDshToolCall(update).data.rawOutput).toEqual({ exitCode: 1, output: "failed" });
  });

  it("unwraps a file it read, so its lines can be counted and coloured", () => {
    const lines = "1: const a = 1;\n\n(End of file - total 1 lines)";
    const text = `<path>/w/a.ts</path>\n<type>file</type>\n<content>\n${lines}\n</content>`;
    const tool = done("read", "read", { file_path: "a.ts" }, text);
    expect(normalizeDshToolCall(tool).data.rawOutput).toBe(lines);
  });

  it.each([
    [
      "edit",
      { file_path: "a.ts", old_string: "one", new_string: "two" },
      "The file a.ts has been updated successfully.",
      { path: "a.ts", oldText: "one", newText: "two", patch: { format: "snippet" } },
    ],
    [
      "write",
      { file_path: "a.ts", content: "new\n" },
      "<path>/w/a.ts</path>\n<type>file</type>\n<content>\nCreated file\n</content>",
      { path: "a.ts", newText: "new\n" },
    ],
    [
      "apply_patch",
      { input: "*** Begin Patch\n*** Update File: a.ts\n@@\n keep\n-one\n+two\n*** End Patch" },
      "Success. Updated the following files:\nM a.ts",
      {
        path: "a.ts",
        oldText: "keep\none",
        newText: "keep\ntwo",
        patch: { format: "snippet" },
      },
    ],
  ])("shows the change %s asked for", (title, input, text, diff) => {
    const { data } = normalizeDshToolCall({
      ...done(title, "edit", input, text),
      title: "Changed files",
    });
    expect(data.content).toEqual([{ type: "diff", ...diff }]);
  });

  it("preserves native ACP diffs", () => {
    const tool = done(
      "edit",
      "edit",
      { file_path: "a.ts", old_string: "one", new_string: "two" },
      "",
    );
    const native = {
      ...tool,
      data: {
        ...tool.data,
        content: [{ type: "diff", path: "a.ts", oldText: "full file", newText: "updated file" }],
      },
    };
    expect(normalizeDshToolCall(native)).toBe(native);
  });

  it("keeps the reason of an edit that failed", () => {
    const failed = {
      ...done("edit", "edit", { file_path: "a", old_string: "b", new_string: "c" }, "not found"),
      status: "failed" as const,
    };
    expect(normalizeDshToolCall(failed)).toBe(failed);
  });
});
