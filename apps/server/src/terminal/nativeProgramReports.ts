// oxlint-disable-next-line effecttsgo/node-builtin-import -- Verifies a bounded PTY control sequence synchronously.
import * as NodeCrypto from "node:crypto";
import { nativeProgramResumeArgs, type NativeTerminalAgent } from "@t3tools/contracts/terminal";

const decode = (value: string) => {
  if (!/^[a-z0-9+/]+={0,2}$/iu.test(value)) return "";
  return Buffer.from(value, "base64").toString("utf8");
};

export function readNativeProgramReport(
  agent: NativeTerminalAgent,
  token: string,
  cwd: string,
  body: string,
): { readonly time: number; readonly id: string | null } | undefined {
  const match =
    /^(pid=[1-9]\d{0,9}:time=(\d{1,16})(?::clear=1|:argv=([^:]+)(?::cwd=([^:]+))?)):mac=([a-f0-9]{64})$/u.exec(
      body,
    );
  if (match === null || body.length > 2048) return;
  const [, payload, time, command, directory, mac] = match;
  const expected = NodeCrypto.createHash("sha256").update(`${payload}:${token}`).digest();
  if (!NodeCrypto.timingSafeEqual(expected, Buffer.from(mac!, "hex"))) return;
  const timestamp = Number(time);
  if (command === undefined) return { time: timestamp, id: null };
  if (directory !== undefined && decode(directory) !== cwd) return;

  const [program, ...args] = command.split(",").map(decode);
  if (agent === "opencode" && (program === "opencode" || program === "opencode-native")) {
    if (args[0] !== "--session" || !args[1] || args[2] !== "--standalone" || args.length !== 3)
      return;
    return nativeProgramResumeArgs(agent, args[1]) === null
      ? undefined
      : { time: timestamp, id: args[1] };
  }
  if (agent === "deepseek" && (program === "dsh" || program === "deepseek")) {
    const id = args[3];
    if (
      !id ||
      args.length !== 4 ||
      args[0] !== "--profile" ||
      args[1] !== "tui" ||
      args[2] !== "--resume" ||
      nativeProgramResumeArgs(agent, id) === null
    )
      return;
    return { time: timestamp, id };
  }
  return undefined;
}

const hook = [
  "const fs = require('node:fs');",
  "const { session_id: id } = JSON.parse(fs.readFileSync(0, 'utf8'));",
  "const file = process.env.FOX_NATIVE_SESSION_REPORT;",
  "if (file && typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)) {",
  "  const next = file + '.next';",
  "  fs.writeFileSync(next, id, { mode: 0o600 });",
  "  fs.renameSync(next, file);",
  "}",
].join("\n");
const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";

export const codexSessionReportArgs = [
  "-c",
  `hooks.SessionStart=[{hooks=[{type="command", command=${JSON.stringify(`node -e ${shellQuote(hook)}`)}}]}]`,
] as const;

export const dshSessionReporter = `import { renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const name = "fox-native-session";
export const inject = ["sessions"];

export function apply(ctx, { report, cwd }) {
  let first;
  let multiple = false;
  const root = (session) => !(session.header.delegationDepth > 0);
  const track = (session) => {
    if (!root(session) || multiple) return;
    first ??= session.id;
    if (session.id !== first) {
      multiple = true;
      rmSync(report, { force: true });
    }
  };
  ctx.on("session/created", track);
  ctx.on("session/event", (session, event) => {
    track(session);
    if (multiple || event.type !== "user/message" || !root(session) ||
        resolve(session.header.cwd ?? ".") !== cwd ||
        !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(session.id)) return;
    writeFileSync(report + ".next", session.id, { mode: 0o600 });
    renameSync(report + ".next", report);
  });
}
`;

export function openCodeSessionReporter(report: string, cwd: string): string {
  return `import { renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export default {
  id: "fox-native-session",
  tui: async (api) => {
    const path = ${JSON.stringify(report)};
    const cwd = ${JSON.stringify(cwd)};
    let previous;
    const reportRoute = () => {
      const route = api.route.current;
      const id = route.name === "session" ? route.params?.sessionID : undefined;
      const session = typeof id === "string" ? api.state.session.get(id) : undefined;
      const active = typeof id === "string" && /^ses_[a-z0-9_-]{1,124}$/i.test(id) &&
        session?.directory && resolve(session.directory) === cwd
        ? id : null;
      if (active === previous) return;
      previous = active;
      try {
        if (active === null) {
          rmSync(path, { force: true });
        } else {
          writeFileSync(path + ".next", active, { mode: 0o600 });
          renameSync(path + ".next", path);
        }
      } catch {}
    };
    api.renderer.addPostProcessFn(reportRoute);
    api.lifecycle.onDispose(() => api.renderer.removePostProcessFn(reportRoute));
    reportRoute();
  },
};
`;
}
