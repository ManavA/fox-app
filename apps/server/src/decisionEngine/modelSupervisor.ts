export const localModelSupervisorSource = `
import { spawn } from "node:child_process";
import { setPriority, constants } from "node:os";
import { rmSync } from "node:fs";
const [count, keyDir, program, ...args] = process.argv.slice(
  process.argv[2] === "__local-model-supervisor" ? 3 : 1,
);
const fds = Array.from({ length: Number(count) }, (_, i) => i + 4);
const child = spawn(program, args, {
  detached: true, stdio: ["ignore", "ignore", "ignore", "ignore", ...fds], windowsHide: true,
});
if (child.pid) {
  try { setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
}
process.once("exit", () => {
  try { rmSync(keyDir, { force: true, recursive: true }); } catch {}
});
let timer;
function signal(name) {
  if (child.pid) {
    try { process.kill(-child.pid, name); } catch {}
  }
}
function stop() {
  if (timer) return;
  signal("SIGTERM");
  timer = setTimeout(() => { signal("SIGKILL"); process.exit(); }, 2000);
}
child.once("error", () => process.exit(1));
child.once("close", (code) => {
  signal("SIGKILL");
  process.exit(code ?? 1);
});
process.stdin.resume();
process.stdin.once("end", stop);
process.stdin.once("error", stop);
process.on("SIGTERM", stop);
`;

export const localModelSupervisorArguments = (isStandalone: boolean) =>
  isStandalone
    ? ["__local-model-supervisor"]
    : ["--input-type=module", "-e", localModelSupervisorSource];
