import { assert, describe, it } from "@effect/vitest";

import { type ProcessRow, programName, selectPrograms } from "./agentPrograms.ts";

const none = { threadId: undefined, terminal: false, command: false, mcpServer: false };
const row = (pid: number, parent: number, more: Partial<ProcessRow> = {}): ProcessRow => ({
  pid,
  parent,
  startedAt: "1",
  since: 0,
  argv: [`program${pid}`],
  executable: undefined,
  marks: none,
  ...more,
});
const helper = { ...none, threadId: "chat" };
const command = { ...helper, command: true };

/** Process 10 is the agent, started by Fox. */
const pidsOf = (
  rows: ReadonlyArray<ProcessRow>,
  {
    threadId,
    agent = "claude",
    keeper,
  }: { threadId?: string; agent?: string; keeper?: string } = {},
) =>
  selectPrograms({
    threadId,
    keeper,
    rows: [row(10, 5, { marks: helper }), ...rows],
    agentOf: ({ pid }) => (pid === 10 ? agent : undefined),
  }).map(({ pid, threadId: chat }) => [pid, chat]);

describe("a scope of one chat", () => {
  const own = { threadId: "chat" };

  it("holds the chat's programs, whatever they say of themselves", () => {
    const rows = [
      row(20, 10, { marks: command }),
      row(21, 20, { marks: none }),
      row(22, 1, { marks: { ...none, terminal: true, threadId: "other" } }),
      row(23, 10, { marks: none }),
      row(24, 10, { marks: undefined }),
    ];
    assert.deepEqual(
      pidsOf(rows, own),
      [20, 21, 22, 23, 24].map((pid) => [pid, "chat"]),
    );
  });

  it("leaves the agent, its helpers and Fox's own sleeper alone", () => {
    const rows = [
      row(20, 10, { marks: helper, argv: ["npx", "some-mcp"] }),
      row(21, 20, { marks: helper }),
      row(22, 1, { marks: helper, argv: ["sleep", "2147483647"] }),
      row(23, 1, { marks: helper, argv: ["sleep", "2147483647"] }),
    ];
    assert.deepEqual(pidsOf(rows, { ...own, keeper: "22:1" }), [[23, "chat"]]);
  });

  it("leaves out daemons the whole computer shares, by the file they run", () => {
    const rows = [
      row(20, 1, { argv: ["anything"], executable: "/usr/bin/gpg-agent" }),
      row(21, 1, { executable: "/usr/bin/ssh-agent (deleted)" }),
      row(22, 1, { executable: "/usr/bin/tmux" }),
      row(23, 22, { argv: ["gpg-agent"], executable: "/usr/bin/python3" }),
    ];
    assert.deepEqual(pidsOf(rows, own), [[23, "chat"]]);
  });

  it("shows one row for a command in a sandbox, with what holds the sandbox open", () => {
    const launcher = { marks: command, argv: ["/x/codex-linux-sandbox", "--"] };
    const [program, alone, ...more] = selectPrograms({
      threadId: "chat",
      rows: [
        row(20, 1, launcher),
        row(21, 20, { marks: command, argv: ["bwrap"] }),
        row(22, 21, launcher),
        row(23, 22, { marks: command }),
        row(30, 1, launcher),
      ],
      agentOf: () => undefined,
    });
    assert.deepEqual(more, []);
    assert.equal(program?.pid, 23);
    assert.deepEqual(
      program?.launchers?.map(({ pid }) => pid),
      [20, 21, 22],
    );
    assert.equal(alone?.pid, 30);
  });

  it("takes every program of an agent that does not mark its commands", () => {
    const rows = [
      row(20, 10, { marks: helper }),
      row(30, 10, { marks: { ...helper, mcpServer: true } }),
      row(31, 30, { marks: { ...none, mcpServer: true } }),
    ];
    assert.deepEqual(pidsOf(rows, { ...own, agent: "opencode" }), [[20, "chat"]]);
  });
});

describe("processes that only their marks tie to a chat", () => {
  it("belong to the chat of the topmost mark", () => {
    const rows = [
      row(20, 1, { marks: command }),
      row(21, 20, { marks: { ...command, threadId: "forged" } }),
      row(22, 21, { marks: none }),
    ];
    assert.deepEqual(pidsOf(rows), [
      [20, "chat"],
      [21, "chat"],
      [22, "chat"],
    ]);
  });

  it("never include an app of the person's, a terminal, or what runs in one", () => {
    const rows = [
      row(20, 1, { argv: ["/opt/1Password/1password"] }),
      row(21, 1, { marks: undefined, argv: ["/opt/google/chrome/chrome"] }),
      row(22, 1, { marks: { ...helper, terminal: true } }),
      row(23, 22, { marks: { ...command, terminal: true } }),
      row(24, 23, { marks: command }),
    ];
    assert.deepEqual(pidsOf(rows), []);
  });

  it("include Apple's tools below a command, but not below a helper", () => {
    const rows = [
      row(20, 10, { marks: undefined, argv: ["/bin/zsh"] }),
      row(21, 20, { marks: command }),
      row(22, 21, { marks: undefined, argv: ["/bin/sleep"] }),
      row(30, 10, { marks: undefined, argv: ["/bin/sh"] }),
      row(31, 30, { marks: helper }),
    ];
    assert.deepEqual(
      pidsOf(rows).map(([pid]) => pid),
      [20, 21, 22],
    );
  });
});

it("shows a command without folders, control characters or an endless line", () => {
  assert.equal(
    programName(["/usr/bin/python3", "watch.py", "\u001b[31m\nx"]),
    "python3 watch.py [31m x",
  );
  const [program] = selectPrograms({
    threadId: "chat",
    rows: [row(20, 1, { argv: ["node", "x".repeat(5000)] })],
    agentOf: () => undefined,
  });
  assert.equal(program?.name.length, 48);
  assert.equal(program?.command.length, 400);
});
