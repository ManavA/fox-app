/**
 * A dsh plugin that holds a chat to the mode picked in Fox. dsh keeps a chat's first mode in its
 * log, and only its file sandbox restricts commands, so `curl -X POST` or `git push` run unasked.
 * That sandbox also lets files in the temporary folders be changed.
 * It may import only Node modules: dsh loads it from a folder without packages.
 */
export const DSH_PERMISSIONS_PLUGIN = `import { realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const name = "fox-permissions";
export const inject = ["approval", "fs", "sandboxPolicy", "tools"];

const QUIET = new Set([
  "read", "read_image", "glob", "grep", "skill", "todo_write",
  "create_goal", "get_goal", "update_goal",
  "job_list", "job_output", "job_kill",
  "subagent", "subagent_fork", "list_agents", "wait_agent", "send_message",
  "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource",
  "mcp__foxdb__fox_find", "mcp__foxdb__fox_graph", "mcp__foxdb__fox_read", "mcp__foxdb__fox_memory",
  "mcp__t3-code__tool_search", "mcp__t3-code__orchestrator_capabilities",
  "mcp__t3-code__task_status", "mcp__t3-code__t3_submit_output",
]);
const EDITS = new Set(["write", "edit", "apply_patch"]);
const ESCALATES = new Set([...EDITS, "bash", "pwsh"]);

const OWN_FOLDER = realpathSync.native(dirname(fileURLToPath(import.meta.url)));
const PATCH_FILE = /^\\p{White_Space}*\\*\\*\\* (?:Add File|Delete File|Update File|Move to): (.*?)\\p{White_Space}*$/su;

const within = (folder, file) => {
  const path = relative(folder, file);
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
};
const editedFiles = ({ name, arguments: input }) =>
  name === "apply_patch"
    ? input.input.split("\\n").flatMap((line) => PATCH_FILE.exec(line)?.[1] ?? [])
    : [input.file_path];

export function apply(ctx, { mode, onlyReads, ready, workspace }) {
  const sandbox = mode === "full-access" ? "danger-full-access" : onlyReads ? "read-only" : "workspace-write";
  const policy = mode === "full-access" ? "never" : "ask";

  const staysInWorkspace = async (exec) => {
    try {
      const folders = workspace.map((folder) => realpathSync.native(folder));
      const cwd = ctx.sandboxPolicy.resolve({ session: exec.agent.session }).workspaceRoot;
      const files = editedFiles(exec);
      for (const file of files) {
        const { targetKey } = await ctx.fs.resolve(file, { cwd, signal: exec.signal });
        if (within(OWN_FOLDER, targetKey) || !folders.some((folder) => within(folder, targetKey))) return false;
      }
      return files.length > 0 && exec.host === undefined;
    } catch {
      return false;
    }
  };
  const runsUnasked = async (exec) => {
    // Unlike the tool's other operations, a dispatch starts another agent.
    if (exec.name === "mcp__foxdb__fox_memory" && exec.arguments?.op === "dispatch") return false;
    if (QUIET.has(exec.name)) return true;
    // dsh itself asks before it lifts its sandbox for a call.
    if (ESCALATES.has(exec.name) && exec.arguments?.sandbox_permissions === "danger-full-access") return true;
    if (mode === "approval-required") return false;
    return exec.name.startsWith("mcp__t3-code__") || (EDITS.has(exec.name) && (await staysInWorkspace(exec)));
  };

  const cleared = new WeakSet();
  const approved = new Set();
  const approvalKey = ({ agent, callId }) => agent?.session.id + " " + callId;
  const decide = async (exec, next) => {
    const decision = await next();
    if (decision.kind !== "allow") return decision;
    if (await runsUnasked(exec)) {
      cleared.add(exec);
      return decision;
    }
    return { kind: "ask", reason: "Fox asks before this in the chat's permission mode." };
  };
  let stopDeciding;

  ctx.on("agent/created", ({ agent }) => {
    const { session } = agent;
    if (ctx.sandboxPolicy.overrideOf(session) !== sandbox) session.append("sandbox/mode", { mode: sandbox });
    const child = (session.header.delegationDepth ?? 0) > 0;
    // dsh starts a subagent with approvals off, which refuses what would need one.
    if (!child && ctx.approval.overrideOf(session) !== policy) session.append("approval/policy", { policy });
    if (mode !== "full-access") {
      // The first listener has the last word, so stay before the plugins of the person's own profile.
      stopDeciding?.();
      stopDeciding = ctx.on("tools/pre-execute", decide, { prepend: true });
    }
    writeFileSync(ready, "");
  }, { prepend: true });

  if (mode === "full-access") return;
  ctx.on("approval/request", async (request, next) => {
    const outcome = await next();
    if (outcome === "allowed-once") approved.add(approvalKey(request));
    return outcome;
  }, { prepend: true });
  // Guards run last and can only refuse, so a plugin that loads later can't answer for the person.
  ctx.tools.guard((exec) =>
    cleared.has(exec) || approved.delete(approvalKey(exec))
      ? undefined
      : "Another dsh plugin skipped Fox's permission question, so this didn't run.",
  );
}
`;
