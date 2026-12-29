// Compares the terminal host with node-pty inside Node, under the same load.
// usage: node native/terminal-host/bench.mjs   (after `cargo build --release` and an install)
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const server = NodePath.join(here, "../../apps/server");
const binary =
  process.env.FOX_TERMINAL_HOST_PATH ?? NodePath.join(here, "target/release/fox-terminal-host");
const BYTES = 100_000_000;
const KEYS = 300;
const ROUNDS = 3;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const memory = (pid) =>
  Number(
    NodeChildProcess.execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }),
  ) / 1024;
const environment = { PATH: "/usr/bin:/bin:/usr/local/bin", TERM: "xterm-256color", LC_ALL: "C" };

const require = NodeModule.createRequire(NodePath.join(server, "package.json"));
const load = (name) => import(NodeURL.pathToFileURL(require.resolve(name)).href);
const loadSource = (name) =>
  import(NodeURL.pathToFileURL(NodePath.join(server, "src/terminal", name)).href);

async function openInNode({ Effect, Layer, NodeServices, PtyAdapter, NodePtyAdapter }) {
  const { layer } = NodePtyAdapter;
  const started = performance.now();
  const adapter = await Effect.runPromise(
    PtyAdapter.pipe(Effect.provide(Layer.provide(layer, NodeServices.layer))),
  );
  return {
    started,
    spawn: (script) =>
      Effect.runPromise(
        adapter.spawn({
          shell: "/bin/sh",
          args: script === null ? [] : ["-c", script],
          cwd: "/",
          cols: 120,
          rows: 40,
          env: environment,
        }),
      ),
    close: () => {},
  };
}

async function openHost({ TerminalHostConnection }) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fox-bench-"));
  const started = performance.now();
  const host = NodeChildProcess.spawn(binary, [directory], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve, reject) => {
    host.stdout.once("data", resolve);
    host.once("error", reject);
  });
  const connection = await TerminalHostConnection.open(NodePath.join(directory, "v1.sock"));
  return {
    started,
    host: host.pid,
    spawn: async (script) => {
      const pty = await connection.spawn({
        command: "/bin/sh",
        args: script === null ? [] : ["-c", script],
        env: environment,
        cwd: "/",
        cols: 120,
        rows: 40,
        keep: { label: "bench", key: "bench", text: "" },
      });
      // The server saves history a few times a second.
      let seen = 0;
      let saved = 0;
      pty.onData((_, end) => (seen = end));
      const timer = setInterval(() => {
        if (seen > saved) pty.lasting.saved((saved = seen));
      }, 250);
      pty.onExit(() => clearInterval(timer));
      return pty;
    },
    close: () => {
      host.kill();
      NodeFS.rmSync(directory, { recursive: true, force: true });
    },
  };
}

const until = (pty, isDone) =>
  new Promise((resolve) => {
    const stop = pty.onData((data) => {
      if (!isDone(data)) return;
      stop();
      resolve();
    });
  });

async function keyLatency(open) {
  const echo = await open.spawn("stty raw -echo; printf ready; exec cat");
  await until(echo, (data) => data.includes("ready"));
  const times = [];
  for (let key = 0; key < KEYS; key += 1) {
    const sent = performance.now();
    const back = until(echo, () => true);
    echo.write("k");
    await back;
    times.push(performance.now() - sent);
    await sleep(5);
  }
  echo.kill("SIGKILL");
  times.sort((left, right) => left - right);
  return { median: times[KEYS >> 1], p99: times[Math.floor(KEYS * 0.99)], worst: times.at(-1) };
}

async function measure(kind) {
  // Both load the same code, so that only the terminals differ.
  const modules = {
    Effect: await load("effect/Effect"),
    Layer: await load("effect/Layer"),
    NodeServices: await load("@effect/platform-node/NodeServices"),
    ...(await load("@t3tools/shared/PtyAdapter")),
    ...(await loadSource("terminalHostClient.ts")),
    NodePtyAdapter: await loadSource("NodePtyAdapter.ts"),
  };
  const open = await (kind === "host" ? openHost(modules) : openInNode(modules));
  const result = {};
  const mark = (name) => {
    globalThis.gc?.();
    result[`${name}: Node, MiB`] = memory(process.pid);
    if (open.host) result[`${name}: host, MiB`] = memory(open.host);
  };
  mark("no terminal");
  const shells = [await open.spawn(null)];
  result["start to first shell, ms"] = performance.now() - open.started;
  for (const shell of shells) shell.onData(() => {});
  await sleep(500);
  mark("1 shell");
  while (shells.length < 20) {
    const shell = await open.spawn(null);
    shell.onData(() => {});
    shells.push(shell);
  }
  await sleep(1000);
  mark("20 shells");
  for (const shell of shells) shell.kill("SIGKILL");

  const quiet = await keyLatency(open);
  const flood = await open.spawn("yes 'The quick brown fox jumps over the lazy dog, 0123456789.'");
  flood.onData(() => {});
  await sleep(300);
  const busy = await keyLatency(open);
  flood.kill("SIGKILL");
  for (const [name, value] of Object.entries(quiet)) result[`key echo, ${name}, ms`] = value;
  for (const [name, value] of Object.entries(busy)) {
    result[`key echo beside a flood, ${name}, ms`] = value;
  }
  await sleep(500);

  const cpu = process.cpuUsage();
  const began = performance.now();
  // stty keeps the terminal from adding a carriage return to each line.
  const burst = await open.spawn(
    `stty -opost; yes 'The quick brown fox jumps over the lazy dog, 0123456789.' | head -c ${BYTES}`,
  );
  let received = 0;
  burst.onData((data) => (received += data.length));
  await new Promise((resolve) => burst.onExit(resolve));
  result["100 MB of output, ms"] = performance.now() - began;
  const { user, system } = process.cpuUsage(cpu);
  result["100 MB of output: processor time in Node, ms"] = (user + system) / 1000;
  result["100 MB of output: bytes missing"] = BYTES - received;
  await sleep(1500);
  mark("after 100 MB");
  open.close();
  return result;
}

if (process.argv[2]) {
  process.send(await measure(process.argv[2]), () => process.exit());
} else {
  const run = (kind) =>
    new Promise((resolve, reject) => {
      const child = NodeChildProcess.fork(NodeURL.fileURLToPath(import.meta.url), [kind], {
        execArgv: ["--expose-gc"],
      });
      child.once("message", resolve);
      child.once("exit", (code) => code && reject(new Error(`${kind} ended with ${code}`)));
    });
  const rounds = { host: [], node: [] };
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const kind of ["host", "node"]) rounds[kind].push(await run(kind));
  }
  const median = (kind, name) => {
    const values = rounds[kind].map((round) => round[name]).filter((value) => value !== undefined);
    values.sort((left, right) => left - right);
    return values.length === 0 ? "-" : values[values.length >> 1].toFixed(2);
  };
  console.log(`${NodeOS.type()}, ${NodeOS.cpus()[0].model}, Node ${process.version}`);
  console.log(`median of ${ROUNDS} runs`.padEnd(52), "host".padStart(10), "node-pty".padStart(10));
  for (const name of Object.keys(rounds.host[0])) {
    console.log(
      name.padEnd(52),
      median("host", name).padStart(10),
      median("node", name).padStart(10),
    );
  }
}
