import { isAbsolutePath, isSameOrInsideProjectPath, resolveWorkspaceFilePath } from "./path.ts";

export type CheckKind = "tests" | "types" | "lint" | "build" | "checks";
export function commandLine(command: string): string {
  const trimmed = command.trim();
  const shell = /^(?:\S+\/)?(?:ba|da|z|k)?sh\s+-[a-z]*c\s+(['"])([\s\S]*)\1$/.exec(trimmed);
  return shell?.[2] ?? trimmed;
}

const leadingCd = /^cd\s+(?:"[^"]+"|'[^']+'|[^\s;&|]+)\s*&&\s*/;

const shellSyntax = /[;&|\n`<>]|\$\(/;

function andCommands(line: string): string[] | null {
  const parts = line.split(/\s*&&\s*/);
  return parts.every(
    (part) =>
      part !== "" && !shellSyntax.test(part) && /^(?:[^"'\\]|\\.|"[^"\\]*"|'[^']*')*$/.test(part),
  )
    ? parts
    : null;
}

export function isReadOnlyCommand(command: string): boolean {
  const line = commandLine(command);
  if (shellSyntax.test(line) || /[$~*?{}]/.test(line)) return false;
  return /^(?:ls|cat|pwd|head|tail|wc|stat)(?:\s|$)/.test(line) || /^git diff --check$/.test(line);
}

export function isKnownNonCheck(command: string): boolean {
  const line = commandLine(command);
  return (
    isReadOnlyCommand(line) ||
    (!shellSyntax.test(line) &&
      (/^touch(?:\s|$)/.test(line) ||
        /^(?:\S+\/)?cargo test\b.*\s["']?--no-run["']?(?:\s|$)/.test(line)))
  );
}

export function recordedCheckKind(command: string): CheckKind | null {
  const parts = andCommands(commandLine(command).replace(leadingCd, ""));
  if (parts === null) return null;
  let kind: CheckKind | null = null;
  for (const part of parts) {
    if (isReadOnlyCommand(part)) continue;
    kind = singleCheckKind(part);
    if (kind === null) return null;
  }
  return kind;
}

export function recordedCheckBeforeHeredocWrite(command: string): string | undefined {
  const [check, next] = commandLine(command).split(/\r?\n/u, 2);
  if (
    check === undefined ||
    next === undefined ||
    !/^\s*(?:cat\s+[^\r\n]*>(?!>)|tee\s+)[^\r\n]*<<-?['"]?\w+/u.test(next)
  )
    return undefined;
  return recordedCheckKind(check) !== null && !isCompoundCheck(check) ? check : undefined;
}

export function isCompoundCheck(command: string): boolean {
  return commandLine(command).replace(leadingCd, "").includes("&&");
}

function singleCheckKind(line: string): CheckKind | null {
  if (
    /\s["']?(?:--(?:help|version|showConfig|listTests|list|collect-?only|co|print-config|dry-run|if-present)|-[hV])["']?(?:\s|=|$)/i.test(
      line,
    )
  )
    return null;
  const invocation = line
    .replace(/^(?:(?:npx|bunx|pnpm exec|yarn exec)\s+(?:--\s+)?)/, "")
    .replace(/^(?:\S+\/)(?=\w)/, "");
  const [program, action, next, ...args] = invocation.split(/\s+/);
  if (program === undefined) return null;
  if (program === "playwright") return action === "test" ? "tests" : null;
  if (
    program === "vitest" &&
    (action === "list" || action === "init" || (action === "related" && next === undefined))
  )
    return null;
  if (/^(vitest|jest|pytest|tap|mocha|rspec)$/.test(program)) return "tests";
  if (/^(tsc|tsgo|mypy|pyright)$/.test(program)) return "types";
  if (/^(eslint|oxlint|clippy|shellcheck)$/.test(program)) return "lint";
  if (program === "fox") {
    return action === "tests" && [next, ...args].includes("--run") ? "tests" : null;
  }
  if (program === "swift") return action === "test" ? "tests" : action === "build" ? "build" : null;
  if (program === "go" || program === "cargo") {
    if (action === "test") {
      return program === "cargo" && isKnownNonCheck(invocation) ? null : "tests";
    }
    if (action === "check") return "types";
    if (action === "clippy" || action === "vet") return "lint";
    return action === "build" ? "build" : null;
  }
  if (program === "node" && action === "--test") return "tests";
  if (!/^(npm|pnpm|yarn|bun|vp|vpr|make|just)$/.test(program)) return null;
  if (
    program === "make" &&
    /\s["']?(?:--(?:just-print|recon|question|touch)|-[^-\s]*[nqt][^-\s]*)["']?(?:\s|=|$)/.test(
      invocation,
    )
  )
    return null;
  const task = (action === "run" ? next : action)?.toLowerCase();
  if (task === undefined) return null;
  if (/^tests?(?::|$)/.test(task)) return "tests";
  if (
    /^(type[-:]?check|check[:_-]types)(?::|$)/.test(task) ||
    (program === "vp" && action === "check")
  ) {
    return "types";
  }
  if (/^lint(?::|$)/.test(task)) return "lint";
  if (/^build(?::|$)/.test(task)) return "build";
  return /^check(?::|$)/.test(task) ? "checks" : null;
}

export function commandRunsInsideCheckout(command: string, cwd: string, checkout: string): boolean {
  const inside = (path: string) =>
    !/(?:^|[/\\])\.\.(?:[/\\]|$)/.test(path) &&
    isSameOrInsideProjectPath(checkout, resolveWorkspaceFilePath(path, cwd));
  if (!isAbsolutePath(cwd) || !inside(cwd)) return false;
  const line = commandLine(command);
  if (leadingCd.test(line) || /[$~]/.test(line)) return false;

  const parts = andCommands(line);
  if (parts === null) return false;
  // The executable may be installed outside the checkout. Paths after it select inputs.
  const args = parts.flatMap((part) => part.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g)?.slice(1) ?? []);
  return args.every((arg) => {
    const value = arg.replace(/["']/g, "").replace(/^[^=]*=/, "");
    const path = value.replace(/^-[PCcp](?=\.\.$|\.{1,2}[/\\]|[/\\]|[a-zA-Z]:)/, "");
    return (!path.includes("/") && !path.includes("\\") && path !== "..") || inside(path);
  });
}
