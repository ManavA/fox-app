import type {
  FoxRadarResult,
  FoxRadarRow,
  FoxReadyResult,
  FoxWhyResult,
} from "@t3tools/contracts/fox";
import { isSameOrInsideProjectPath, normalizeProjectPathForComparison } from "@t3tools/shared/path";

export const FOX_VIEWS = ["ready", "map", "code", "memory"] as const;
export type FoxView = (typeof FOX_VIEWS)[number];

export type FoxWhyEvent = FoxWhyResult["events"][number];

type FoxCheckout = Pick<FoxRadarResult["checkouts"][number], "name" | "worktree" | "current">;

export interface FoxCheckoutThread {
  /** Where the thread works: its worktree, else its project's folder. */
  readonly folder: string;
  readonly active: boolean;
  readonly settled: boolean;
  readonly updatedAt: number;
}

const HOME = /^(?:(?:\/var)?\/home\/[^/]+|\/Users\/[^/]+|\/root|[A-Za-z]:\/Users\/[^/]+)$/;

const samePath = (left: string, right: string) =>
  normalizeProjectPathForComparison(left) === normalizeProjectPathForComparison(right);

const isRelative = (worktree: string) =>
  worktree !== "." && !/^(?:~?\/|~$|[A-Za-z]:[\\/]|\\\\)/.test(worktree);

/** The part of `folder` before `tail`, when `folder` is `<part>/<tail>` or inside it. */
function before(folder: string, tail: string): string | null {
  const path = `${folder.replaceAll("\\", "/")}/`;
  const at = path.lastIndexOf(`/${tail}/`);
  return at === -1 ? null : path.slice(0, at);
}

/** The repository's main checkout, or null when the answer does not show where it is. */
function mainCheckout(
  checkouts: ReadonlyArray<FoxCheckout>,
  cwd: string,
  projectRoot: string,
): string | null {
  const current = checkouts.find((checkout) => checkout.current)?.worktree ?? null;
  if (current !== null && isRelative(current)) return before(cwd, current);
  if (current === ".") return projectRoot;
  // The project itself is a linked worktree then.
  return isSameOrInsideProjectPath(projectRoot, cwd) ? null : projectRoot;
}

/**
 * The threads that work in `checkout`, by folder: a thread's branch can be out of date. Running
 * threads come first and settled ones last. A folder that is not certain gives no thread.
 */
export function foxCheckoutThreads<T extends FoxCheckoutThread>(input: {
  readonly checkout: FoxCheckout;
  readonly checkouts: ReadonlyArray<FoxCheckout>;
  /** The folder fox answered for. */
  readonly cwd: string;
  readonly workspaceRoot: string;
  /** The Git root of `workspaceRoot`, which can be a folder inside it. */
  readonly gitRoot: string | undefined;
  readonly threads: ReadonlyArray<T>;
}): ReadonlyArray<T> {
  const { worktree } = input.checkout;
  if (worktree === null) return [];
  const main = mainCheckout(input.checkouts, input.cwd, input.gitRoot ?? input.workspaceRoot);
  const worksHere = (folder: string): boolean => {
    if (worktree === ".") {
      return (
        main !== null &&
        (samePath(folder, main) ||
          (samePath(folder, input.workspaceRoot) && isSameOrInsideProjectPath(main, folder)))
      );
    }
    if (worktree.startsWith("~/")) {
      const home = before(folder, worktree.slice(2));
      return home !== null && HOME.test(home);
    }
    const root = isRelative(worktree) ? main && `${main}/${worktree}` : worktree;
    return root !== null && isSameOrInsideProjectPath(root, folder);
  };
  return input.threads
    .filter((thread) => worksHere(thread.folder))
    .sort(
      (left, right) =>
        Number(right.active) - Number(left.active) ||
        Number(left.settled) - Number(right.settled) ||
        right.updatedAt - left.updatedAt,
    );
}

/** The two sides of a radar row, seen from the checkout the verdict is for. */
export function foxRadarSides(row: FoxRadarRow, at: Pick<FoxReadyResult, "branch" | "head">) {
  const isMine = (checkout: string) =>
    at.branch === null
      ? checkout.startsWith("detached-") &&
        at.head?.startsWith(checkout.slice("detached-".length)) === true
      : checkout === at.branch;
  const mineIsLeft = isMine(row.left.checkout);
  return {
    mine: mineIsLeft ? row.left : row.right,
    other: mineIsLeft ? row.right : row.left,
    /** Whether this checkout is the one that changed the definition. */
    mineIsLeft,
  };
}

export type FoxVerdictReason =
  | "no-changes"
  | "callers"
  | "conflict"
  | "tests-failed"
  | "unread"
  | "no-tests"
  | "tests-not-run"
  | "ready"
  | "unknown";

/** Why the verdict is what it is: what blocks first, then what is missing. */
export function foxVerdictReason(ready: FoxReadyResult): FoxVerdictReason {
  if (ready.dirty === false && ready.head !== null && ready.head === ready.base) {
    return "no-changes";
  }
  if (ready.state === "ready") return "ready";
  if (ready.callers.status === "failed") return "callers";
  if (ready.radar.status === "failed") return "conflict";
  if (ready.tests.status === "failed") return "tests-failed";
  const parts = [ready.callers, ready.radar, ready.tests, ready.notes];
  if (parts.some((part) => part.status === "unknown")) return "unread";
  if (ready.tests.status === "not_run") {
    return ready.tests.selected === 0 ? "no-tests" : "tests-not-run";
  }
  return "unknown";
}

export interface FoxTestRequest {
  /** `foxTestEvidence` when the command was sent. */
  readonly evidence: string;
  readonly sentAt: number;
  /** Null until the terminal took the command. */
  readonly terminalId: string | null;
}

/** Changes when a test run leaves a result for the code as it is now. */
export const foxTestEvidence = ({ tests }: Pick<FoxReadyResult, "tests">) =>
  `${tests.status} ${tests.at ?? ""}`;

/**
 * Where a test run asked for from the tab stands. Text in a terminal is no proof that a command
 * started, so only the terminal's own process says `running`, and only new evidence ends the wait.
 */
export function foxTestRunState(input: {
  readonly request: FoxTestRequest | null;
  readonly evidence: string;
  readonly runningTerminalIds: ReadonlyArray<string>;
  readonly answeredAt: number;
  readonly isPending: boolean;
}): "idle" | "waiting" | "running" | "no-evidence" {
  const { request } = input;
  if (request === null || request.evidence !== input.evidence) return "idle";
  if (request.terminalId !== null && input.runningTerminalIds.includes(request.terminalId)) {
    return "running";
  }
  return input.isPending || input.answeredAt <= request.sentAt ? "waiting" : "no-evidence";
}

const FIRST_RECHECK_MS = 5_000;
const RECHECK_MS = 15_000;
const RECHECKS_END_MS = 60_000;

/**
 * When to ask fox again after a run was sent, or null. A short run can end between two of the
 * terminal's process polls, so the terminal alone does not say when there is new evidence.
 */
export function foxTestRecheckMs(input: {
  readonly request: FoxTestRequest | null;
  readonly state: ReturnType<typeof foxTestRunState>;
  readonly now: number;
  readonly isPending: boolean;
}): number | null {
  const { request, state } = input;
  if (request === null || input.isPending || state === "idle" || state === "running") return null;
  if (input.now - request.sentAt > RECHECKS_END_MS) return null;
  return state === "waiting" ? FIRST_RECHECK_MS : RECHECK_MS;
}

const place = (row: {
  readonly path: string;
  readonly file: string | null;
  readonly line: number;
}) => `${row.file ?? row.path}:${row.line}`;

const left = (count: number, command: string) =>
  count > 0 ? [`- and ${count} more; \`${command}\` lists them`] : [];

export function foxCallersPrompt({ callers }: Pick<FoxReadyResult, "callers">): string {
  return [
    "These callers still use the old form of code that this branch changed. Update each one, or say why it needs no change. Then run `fox ready` again.",
    ...callers.rows.map(
      (row) => `- ${place(row)} ${row.caller ?? "top level"} calls ${row.targets.join(", ")}`,
    ),
    ...left((callers.untouched ?? 0) - callers.rows.length, "fox check --base branch"),
  ].join("\n");
}

const CHANGES = {
  added: "added",
  removed: "removed or renamed",
  signature: "changed the signature of",
  body: "changed the body of",
  call: "calls",
} as const;

export function foxRadarPrompt(
  ready: Pick<FoxReadyResult, "branch" | "head" | "radar">,
  /** The thread that works in a checkout, when one is known. */
  threadTitle: (checkout: string) => string | null,
): string {
  const { rows, conflicts, risks } = ready.radar;
  return [
    "Work in other checkouts of this repository may not fit together with this branch. For each row, read both sides, then change this side or say what the other side must change. Do not edit the other checkout.",
    ...rows.map((row) => {
      const { mine, other } = foxRadarSides(row, ready);
      const title = threadTitle(other.checkout);
      const name = title === null ? other.checkout : `${other.checkout} (thread "${title}")`;
      const what = (side: typeof mine) =>
        `${CHANGES[side.change]} ${row.definition} at ${place(side)}`;
      const git = row.git === "clean" ? " Git merges the file without a conflict." : "";
      // oxlint-disable-next-line t3code/no-untranslated-copy -- a prompt for the agent
      return `- ${row.certainty === "certain" ? "" : "Guess: "}${name} ${what(other)}. This branch ${what(mine)}.${git}`;
    }),
    ...left((conflicts ?? 0) + (risks ?? 0) - rows.length, "fox radar --mine"),
  ].join("\n");
}
