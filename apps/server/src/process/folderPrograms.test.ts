import { assert, describe, it } from "@effect/vitest";

import { canWriteFolder, folderIdentity, parseMounts, selectPrograms } from "./folderPrograms.ts";

const host = parseMounts(
  [
    "22 1 0:27 /@ / rw,relatime shared:1 - btrfs /dev/a rw",
    "30 22 0:27 /@home /home rw,relatime shared:2 - btrfs /dev/a rw",
    "31 22 0:40 / /tmp rw - tmpfs tmpfs rw",
  ].join("\n"),
);
const work = folderIdentity(host, "/home/me/work")!;

describe("canWriteFolder", () => {
  const inSandbox = (...writable: ReadonlyArray<string>) =>
    parseMounts(
      [
        "40 39 0:27 /@ / ro,relatime - btrfs /dev/a rw",
        "41 40 0:27 /@home /home ro,relatime - btrfs /dev/a rw",
        ...writable,
      ].join("\n"),
    );

  it("sees only the folders a sandbox opened for writing", () => {
    const other = inSandbox("42 41 0:27 /@home/me/other /home/me/other rw - btrfs /dev/a rw");
    const own = inSandbox("42 41 0:27 /@home/me/work /home/me/work rw - btrfs /dev/a rw");
    assert.isFalse(canWriteFolder(other, work));
    assert.isTrue(canWriteFolder(own, work));
  });

  it("finds the folder under another name, and a folder inside or around it", () => {
    for (const [root, at] of [
      ["/@home/me/work", "/tmp/a\\040b"],
      ["/@home/me/work/sub", "/home/me/work/sub"],
      ["/@home/me", "/home/me"],
    ]) {
      const mounts = inSandbox(`42 41 0:27 ${root} ${at} rw - btrfs /dev/a rw`);
      assert.isTrue(canWriteFolder(mounts, work), at);
    }
  });

  it("does not take a folder with the same beginning, or another disk, for it", () => {
    for (const mount of [
      "42 41 0:27 /@home/me/work2 /home/me/work2 rw - btrfs /dev/a rw",
      "42 41 0:40 / /tmp rw - tmpfs tmpfs rw",
    ]) {
      assert.isFalse(canWriteFolder(inSandbox(mount), work), mount);
    }
  });
});

describe("selectPrograms", () => {
  const row = (pid: number, parent: number, more: object = {}) => ({
    pid,
    parent,
    startedAt: "1",
    name: `program ${pid}`,
    confined: false,
    launcher: false,
    canWrite: false,
    commandInFolder: false,
    environment: undefined as { readonly agent: boolean; readonly terminal: boolean } | undefined,
    ...more,
  });
  const sandboxed = { confined: true, canWrite: true };
  const agent = { environment: { agent: true, terminal: false } };
  const terminal = { environment: { agent: true, terminal: true } };
  const server = 10;
  const pids = (found: ReturnType<typeof selectPrograms>) =>
    found.map(({ pid, certain }) => [pid, certain]);

  it("takes from a Fox scope what can write in the folder, also when it hides its environment", () => {
    const rows = [
      row(server, 1),
      row(20, server),
      row(21, 20, { launcher: true }),
      row(22, 21, sandboxed),
      row(23, 1, sandboxed),
      row(24, 20, { confined: true }),
      row(25, 20, { commandInFolder: true }),
      row(26, 20),
    ];
    assert.deepEqual(pids(selectPrograms(rows, server, new Set([20, 21, 22, 23, 24, 25, 26]))), [
      [21, true],
      [22, true],
      [23, true],
      [25, true],
    ]);
  });

  it("never takes what runs in a terminal of the person's", () => {
    const rows = [
      row(server, 1),
      row(30, server, terminal),
      row(31, 30, { ...terminal, ...sandboxed }),
      row(32, 30, { ...terminal, commandInFolder: true }),
    ];
    assert.deepEqual(selectPrograms(rows, server, null), []);
  });

  it("does not believe a sandboxed program that calls itself a terminal", () => {
    const rows = [row(server, 1), row(40, 1, { ...terminal, ...sandboxed })];
    assert.deepEqual(pids(selectPrograms(rows, server, null)), [[40, false]]);
  });

  it("is certain without a scope only of programs with an agent's mark on them or above them", () => {
    const rows = [
      row(server, 1),
      row(50, server),
      row(51, 50, { ...agent, ...sandboxed }),
      row(52, 51, sandboxed),
      row(53, 1, sandboxed),
      row(54, 1, { commandInFolder: true }),
    ];
    assert.deepEqual(pids(selectPrograms(rows, server, null)), [
      [51, true],
      [52, true],
      [53, false],
    ]);
  });

  it("finds a command of an agent by its parent where macOS hides the environment", () => {
    const hidden = { hiddenInFolder: true };
    const rows = [
      row(server, 1),
      row(60, server, agent),
      row(61, 60, hidden),
      row(62, 61, hidden),
      row(63, 60, hidden),
      row(64, 63, agent),
      row(65, 1, hidden),
      row(70, server, terminal),
      row(71, 70, hidden),
    ];
    assert.deepEqual(pids(selectPrograms(rows, server, null)), [
      [61, true],
      [62, true],
    ]);
  });

  it("leaves the app's own sandboxed helpers alone", () => {
    const rows = [row(5, 1), row(server, 5), row(6, 5, sandboxed)];
    assert.deepEqual(selectPrograms(rows, server, null), []);
  });
});
