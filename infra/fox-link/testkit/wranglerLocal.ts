// oxlint-disable effecttsgo/node-builtin-import -- Standalone local Wrangler test process.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const root = NodePath.join(import.meta.dirname, "..");

/** A local Wrangler process, using only synthetic bindings and a disposable home and database. */
export async function startLocalWrangler(
  settings: Readonly<Record<string, string>> = {},
  port = 0,
) {
  const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-link-local-"));
  const worker = NodeChildProcess.spawn(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js",
      "dev",
      "--local",
      // The relay signature covers the loopback host that callers actually use.
      "--no-infer-origin-from-routes",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--env-file",
      "/dev/null",
      "--persist-to",
      NodePath.join(folder, "state"),
      ...Object.entries(settings).flatMap(([key, value]) => ["--var", `${key}:${value}`]),
    ],
    {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: folder,
        CI: "true",
        WRANGLER_SEND_METRICS: "false",
        CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const exited = new Promise<void>((resolve) => worker.once("close", () => resolve()));
  const stop = async () => {
    worker.kill();
    await exited;
    await NodeFSP.rm(folder, { recursive: true });
  };
  try {
    let output = "";
    worker.stderr.on("data", (chunk) => (output = (output + chunk).slice(-4000)));
    const timeout = AbortSignal.timeout(45_000);
    const url = await new Promise<string>((resolve, reject) => {
      timeout.addEventListener(
        "abort",
        () => reject(new Error(`Local Wrangler did not start.\n${output}`)),
        { once: true },
      );
      let stdout = "";
      worker.once("error", reject);
      worker.once("close", (code) => {
        reject(new Error(`Local Wrangler exited (${code}).\n${output}`));
      });
      worker.stdout.on("data", (chunk) => {
        stdout = (stdout + chunk).slice(-4000);
        const ready = /Ready on (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);
        if (ready?.[1] !== undefined) resolve(ready[1]);
      });
    });
    return { url, [Symbol.asyncDispose]: stop };
  } catch (cause) {
    await stop();
    throw cause;
  }
}
