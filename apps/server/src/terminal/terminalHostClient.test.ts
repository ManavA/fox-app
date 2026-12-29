// oxlint-disable effecttsgo/node-builtin-import -- stands in for the terminal host at the end of a socket.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { TerminalHostConnection } from "./terminalHostClient.ts";

const directories: string[] = [];
const servers: NodeNet.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const directory of directories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

const frame = (kind: number, body: Buffer, length = body.length) => {
  const header = Buffer.alloc(5);
  header.writeUInt32LE(length);
  header[4] = kind;
  return Buffer.concat([header, body]);
};
const control = (message: object) => frame(0, Buffer.from(JSON.stringify(message)));
const output = (id: number, offset: number, text: Buffer) => {
  const head = Buffer.alloc(12);
  head.writeUInt32LE(id);
  head.writeBigUInt64LE(BigInt(offset), 4);
  return frame(1, Buffer.concat([head, text]));
};

type Message = { readonly type: string } & Record<string, unknown>;
type Answer = (message: Message, socket: NodeNet.Socket, connection: number) => void;

/** A host whose answers the test writes. `typed` is what it got as input. */
async function startHost(answer: Answer) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fox-client-"));
  directories.push(directory);
  const path = NodePath.join(directory, "v1.sock");
  const typed: string[] = [];
  const messages: Message[] = [];
  let connections = 0;
  const server = NodeNet.createServer((socket) => {
    connections += 1;
    const connection = connections;
    let pending = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 5 && pending.length >= 5 + pending.readUInt32LE()) {
        const body = pending.subarray(5, 5 + pending.readUInt32LE());
        const kind = pending[4];
        pending = pending.subarray(5 + body.length);
        if (kind === 1) {
          typed.push(body.subarray(4).toString());
          continue;
        }
        const message = JSON.parse(body.toString()) as Message;
        messages.push(message);
        if (message.type === "hello") {
          socket.write(control({ type: "welcome", protocol: 1, host: "host", pid: 1 }));
        } else if (message.type === "bye") {
          socket.end();
        } else {
          answer(message, socket, connection);
        }
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return { directory, path, typed, messages, stop: () => server.close() };
}

const spawn = {
  command: "/bin/sh",
  args: [],
  env: {},
  cwd: "/",
  cols: 80,
  rows: 24,
  keep: { label: "label", key: "key", text: "text" },
};
const spawned = (message: Message) =>
  control({ type: "spawned", request: message.request, id: 7, pid: 42, device: "/dev/pts/9" });

describe("a connection to the terminal host", () => {
  it.each([
    ["broken JSON", frame(0, Buffer.from("{nope"))],
    ["JSON without a message", frame(0, Buffer.from("null"))],
    ["output without an offset", frame(1, Buffer.from("abc"))],
    ["an endless frame", frame(0, Buffer.alloc(0), 0xffffffff)],
    ["an unknown kind", frame(9, Buffer.from("abc"))],
  ])("survives %s", async (_, broken) => {
    const host = await startHost((message, socket) => {
      if (message.type !== "spawn") return;
      socket.write(Buffer.concat([spawned(message), broken]));
      host.stop();
      NodeFS.rmSync(host.path, { force: true });
    });
    const connection = await TerminalHostConnection.open(host.path);
    const pty = await connection.spawn(spawn);
    const exit = await new Promise((resolve) => pty.onExit(resolve));
    expect(exit).toEqual({ exitCode: 0, signal: 1 });
    await connection.closed;
  });

  it("goes on with its terminals while the host lives", async () => {
    const host = await startHost((message, socket, connection) => {
      if (message.type === "spawn") {
        socket.write(
          Buffer.concat([
            spawned(message),
            output(7, 0, Buffer.from("one \u00e9").subarray(0, -1)),
            frame(1, Buffer.alloc(0)),
          ]),
        );
      } else if (message.type === "attach" && connection === 2) {
        const at = Number(message.from);
        socket.write(
          Buffer.concat([
            control({
              type: "attached",
              request: message.request,
              id: 7,
              pid: 42,
              device: "/dev/pts/9",
              from: at,
              end: at,
              lost: false,
              screen: null,
            }),
            output(7, at, Buffer.concat([Buffer.from([0xa9]), Buffer.from("two")])),
          ]),
        );
      }
    });
    const connection = await TerminalHostConnection.open(host.path);
    const pty = await connection.spawn(spawn);
    let seen = "";
    let exits = 0;
    pty.onExit(() => (exits += 1));
    pty.write("typed at once");
    await new Promise<void>((resolve) =>
      pty.onData((data) => {
        seen += data;
        if (seen.includes("two")) resolve();
      }),
    );
    pty.write("later");
    await expect.poll(() => host.typed).toContain("later");
    expect(host.messages.find(({ type }) => type === "attach")).toMatchObject({
      id: 7,
      key: "key",
    });
    // The character that the break cut in two is whole again.
    expect(seen).toBe("one \u00e9two");
    expect(exits).toBe(0);
    pty.write("last");
    await connection.close();
    expect(host.typed.at(-1)).toBe("last");
    expect(host.messages.at(-1)).toEqual({ type: "bye" });
  });

  it("speaks to nobody in a folder that others can enter", async () => {
    const host = await startHost(() => {});
    NodeFS.chmodSync(host.directory, 0o755);
    await expect(TerminalHostConnection.open(host.path)).rejects.toThrow("another user");
    expect(host.messages).toEqual([]);
  });
});
