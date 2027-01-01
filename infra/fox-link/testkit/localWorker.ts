// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test helper outside Effect.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test helper outside Effect.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test helper outside Effect.
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { Miniflare, Response, convertV4MiniflareOptions, type Request } from "miniflare";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

const root = NodePath.join(import.meta.dirname, "..");
const run = NodeUtil.promisify(NodeChildProcess.execFile);

let bundle: Promise<string> | undefined;
/** What `wrangler deploy` would upload, built without an account. */
const bundled = () =>
  (bundle ??= (async () => {
    const folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fox-link-"));
    try {
      const wrangler = NodePath.join(root, "node_modules/wrangler/bin/wrangler.js");
      await run(process.execPath, [wrangler, "deploy", "--dry-run", "--outdir", folder], {
        cwd: root,
        env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      });
      return await NodeFSP.readFile(NodePath.join(folder, "worker.js"), "utf8");
    } finally {
      await NodeFSP.rm(folder, { recursive: true, force: true });
    }
  })());

/** The real configuration in Cloudflare's own runtime on this computer. `apple` stands in for the internet. */
export const startWorker = async (
  settings: Record<string, string> = {},
  apple: (request: Request) => Promise<Response> | Response = () =>
    new Response(null, { status: 599 }),
) => {
  const {
    workerOptions: { modulesRules: _rules, ...workerOptions },
  } = unstable_getMiniflareWorkerOptions(NodePath.join(root, "wrangler.jsonc"));
  const options = (bindings: Record<string, string>) =>
    convertV4MiniflareOptions({
      ...workerOptions,
      name: "fox-link",
      modules: true,
      script,
      bindings: {
        ...(workerOptions.bindings as Record<string, string>),
        ACCESS: "open",
        REGISTRATION: "off",
        ...bindings,
      },
      outboundService: apple,
      unsafeInspectDurableObjects: true,
      port,
    } as Parameters<typeof convertV4MiniflareOptions>[0]);
  const script = await bundled();
  let port = 0;
  const worker = new Miniflare(options(settings));
  const url = await worker.ready;
  port = Number(url.port);
  return {
    url: url.origin,
    host: url.host,
    /** What a new deployment with other settings does. */
    change: (next: Record<string, string>) => worker.setOptions(options(next)),
    sleep: (roomId: string) =>
      worker.unsafeEvictDurableObject("fox-link", "Room", {
        name: roomId,
        webSockets: "hibernate",
      }),
    /** The object starts anew from what it stored. */
    restartBudget: () => worker.unsafeEvictDurableObject("fox-link", "Budget", { name: "day" }),
    stored: async (className: "Room" | "Budget", name: string) => {
      const storage = await worker.unsafeGetDurableObjectStorage("fox-link", className, { name });
      const tables = await storage.exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\'",
      );
      const rows: Record<string, ReadonlyArray<Record<string, unknown>>> = {};
      for (const table of tables)
        rows[table.name] = await storage.exec(`SELECT * FROM ${table.name}`);
      return rows;
    },
    [Symbol.asyncDispose]: () => worker.dispose(),
  };
};
