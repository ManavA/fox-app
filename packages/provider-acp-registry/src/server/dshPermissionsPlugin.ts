/**
 * A dsh plugin that holds a chat to the mode picked in Fox. dsh keeps a chat's first mode in its
 * log, and only its file sandbox restricts commands, so `curl -X POST` or `git push` run unasked.
 * It may import only Node modules: dsh loads it from a temporary folder.
 */
export const DSH_PERMISSIONS_PLUGIN = `import { writeFileSync } from "node:fs";

export const name = "fox-permissions";
export const inject = ["approval", "sandboxPolicy", "tools"];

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

export function apply(ctx, { mode, ready }) {
  const sandbox = mode === "full-access" ? "danger-full-access" : "workspace-write";
  const policy = mode === "full-access" ? "never" : "ask";

  ctx.on("agent/created", ({ agent }) => {
    const { session } = agent;
    if (ctx.sandboxPolicy.overrideOf(session) !== sandbox) session.append("sandbox/mode", { mode: sandbox });
    const child = (session.header.delegationDepth ?? 0) > 0;
    // dsh starts a subagent with approvals off, which refuses what would need one.
    if (!child && ctx.approval.overrideOf(session) !== policy) session.append("approval/policy", { policy });
    writeFileSync(ready, "");
  }, { prepend: true });

  if (mode === "full-access") return;
  ctx.on("tools/pre-execute", async (exec, next) => {
    const decision = await next();
    if (decision.kind !== "allow" || QUIET.has(exec.name)) return decision;
    // dsh itself asks before it lifts its sandbox for a call.
    if (ESCALATES.has(exec.name) && exec.arguments?.sandbox_permissions === "danger-full-access") return decision;
    if (mode !== "approval-required") {
      if (EDITS.has(exec.name) || exec.name.startsWith("mcp__t3-code__")) return decision;
    }
    return { kind: "ask", reason: "Fox asks before this in the chat's permission mode." };
  }, { prepend: true });
}
`;
