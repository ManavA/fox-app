import type {
  OrchestrationV2ActivityStep,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  hostOf,
  isActionKind,
  type ComputerAction,
  type ComputerPlace,
} from "@t3tools/shared/computerActions";
import { COMPUTER_WAYS } from "@t3tools/shared/computerSteps";
import { computerStepWords } from "@t3tools/shared/computerStepsCopy";
import { approvalRequestLabel } from "./requestLabel.ts";
import { asRecord, shortLine } from "@t3tools/shared/stepSubjects";
import { fileChangeOperation } from "@t3tools/shared/toolActivity";
import { calledTool } from "@t3tools/shared/toolScript";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

const fileName = (path: string) => path.split(/[\\/]/u).findLast((part) => part !== "") ?? path;

type StepStatus = string | undefined;
const isDone = (status: StepStatus) => status === "completed" || status === "idle";

/** Only a finished step speaks of the past. */
function withOutcome(status: StepStatus, done: string, running: string, resolve: M): string {
  if (isDone(status)) return done;
  if (status === "failed") return resolve(msg`Failed · ${{ label: running }}`);
  if (status === "declined") return resolve(msg`Declined · ${{ label: running }}`);
  if (status === "stopped") return resolve(msg`Stopped · ${{ label: running }}`);
  return running;
}

/** What was looked for on the web, or the page that was opened. Pages show only their host. */
export function webSearchWords(
  patterns: ReadonlyArray<string> | undefined,
  status: StepStatus,
  resolve: M = mSource,
): string | undefined {
  const [first, ...later] = patterns ?? [];
  const isAddress = (text: string | undefined) => /^https?:\/\//iu.test(text?.trim() ?? "");
  if (isAddress(first)) {
    const app = hostOf(first);
    if (app === undefined) return undefined;
    return withOutcome(
      status,
      resolve(msg`Opened ${{ app }}`),
      resolve(msg`Opening ${{ app }}`),
      resolve,
    );
  }
  const query = shortLine(first);
  if (query === undefined) return undefined;
  const site = hostOf(later.find(isAddress));
  return site === undefined
    ? withOutcome(
        status,
        resolve(msg`Searched the web for ${{ query }}`),
        resolve(msg`Searching the web for ${{ query }}`),
        resolve,
      )
    : withOutcome(
        status,
        resolve(msg`Looked for ${{ query }} on ${{ site }}`),
        resolve(msg`Looking for ${{ query }} on ${{ site }}`),
        resolve,
      );
}

/** A deleted or moved file. Edits and new files have their own words. */
function fileWords(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>,
  status: StepStatus,
  resolve: M,
): string | undefined {
  const change = item.changes?.length === 1 ? item.changes[0] : undefined;
  const path = change?.path ?? item.fileName;
  if (!path) return undefined;
  const file = fileName(path);
  switch (fileChangeOperation(item)) {
    case "delete":
      return withOutcome(
        status,
        resolve(msg`Deleted ${{ file }}`),
        resolve(msg`Deleting ${{ file }}`),
        resolve,
      );
    case "move": {
      const from = change?.oldPath ? fileName(change.oldPath) : undefined;
      if (from === undefined) {
        return withOutcome(
          status,
          resolve(msg`Moved ${{ file }}`),
          resolve(msg`Moving ${{ file }}`),
          resolve,
        );
      }
      // The same name in another folder: the folder is what changed.
      const to = from === file ? path : file;
      return withOutcome(
        status,
        resolve(msg`Moved ${{ from }} to ${{ to }}`),
        resolve(msg`Moving ${{ from }} to ${{ to }}`),
        resolve,
      );
    }
    default:
      return undefined;
  }
}

/** Tools of an agent's own that only have a name. */
function ownToolWords(
  toolName: string | null | undefined,
  input: Readonly<Record<string, unknown>>,
  status: StepStatus,
  resolve: M,
): string | undefined {
  switch (toolName) {
    case "Monitor": {
      const name = shortLine(input.description);
      return name === undefined
        ? undefined
        : withOutcome(
            status,
            resolve(msg`Set up a watch: ${{ name }}`),
            resolve(msg`Setting up a watch: ${{ name }}`),
            resolve,
          );
    }
    case "ToolSearch": {
      const name = shortLine(
        typeof input.query === "string"
          ? input.query.replace(/^select:/u, "").replaceAll(/mcp__(?:.+?)__/gu, "")
          : undefined,
      );
      return name === undefined
        ? undefined
        : withOutcome(
            status,
            resolve(msg`Looked for tools: ${{ name }}`),
            resolve(msg`Looking for tools: ${{ name }}`),
            resolve,
          );
    }
    case "SendMessage": {
      const to = shortLine(input.to);
      const isId = to === undefined || /^(?=.*\d)[\w-]{12,}$/u.test(to);
      return isId
        ? withOutcome(
            status,
            resolve(msg("Sent a message to an agent")),
            resolve(msg("Sending a message to an agent")),
            resolve,
          )
        : withOutcome(
            status,
            resolve(msg`Sent a message to ${{ name: to }}`),
            resolve(msg`Sending a message to ${{ name: to }}`),
            resolve,
          );
    }
    case "execute":
      return withOutcome(
        status,
        resolve(msg("Ran a script")),
        resolve(msg("Running a script")),
        resolve,
      );
    case "TaskStop":
      return withOutcome(
        status,
        resolve(msg("Stopped a background task")),
        resolve(msg("Stopping a background task")),
        resolve,
      );
    default:
      return /(?:^|[._])imagegen$/u.test(toolName ?? "")
        ? withOutcome(
            status,
            resolve(msg("Made an image")),
            resolve(msg("Making an image")),
            resolve,
          )
        : undefined;
  }
}

/** Words for a step that its kind alone does not explain. Nothing when a field is missing. */
export function itemWords(
  item: OrchestrationV2TurnItem,
  status: StepStatus,
  resolve: M = mSource,
): string | undefined {
  switch (item.type) {
    case "web_search":
      // Some agents report a code search as a web search.
      return /\bgrep\b/iu.test(item.title ?? "")
        ? undefined
        : webSearchWords(item.patterns, status, resolve);
    case "file_change":
      return fileWords(item, status, resolve);
    case "approval_request": {
      const request = shortLine(item.prompt?.replaceAll(/\s+/gu, " "), 160);
      return request && `${approvalRequestLabel(item, resolve)} · ${request}`;
    }
    case "thread_created": {
      const title = shortLine(item.title);
      return title === undefined
        ? resolve(msg("Created chat"))
        : resolve(msg`Created chat: ${{ title }}`);
    }
    case "dynamic_tool": {
      const { call } = calledTool(item);
      return ownToolWords(call.toolName, asRecord(call.input) ?? {}, status, resolve);
    }
    default:
      return undefined;
  }
}

/** The words for a step while it runs. Nothing for a kind this client does not know. */
export function activityStepWords(
  step: OrchestrationV2ActivityStep,
  resolve: M = mSource,
): string | undefined {
  const { text, place: where } = step;
  switch (step.kind) {
    case "web":
      if (text !== undefined && where !== undefined)
        return resolve(msg`Looking for ${{ query: text }} on ${{ site: where }}`);
      if (where !== undefined) return resolve(msg`Opening ${{ app: where }}`);
      return text === undefined
        ? resolve(msg("Searching the web"))
        : resolve(msg`Searching the web for ${{ query: text }}`);
    case "read":
      return text === undefined ? undefined : resolve(msg`Reading ${{ file: text }}`);
    case "search":
      if (text === undefined) return undefined;
      return where === undefined
        ? resolve(msg`Searching for ${{ query: text }}`)
        : resolve(msg`Searching for ${{ query: text }} in ${{ folder: where }}`);
    case "skill":
      return text === undefined ? undefined : resolve(msg`Skill: ${{ name: text }}`);
    case "script":
      return resolve(msg("Running a script"));
    case "tool":
      return text;
    case "computer": {
      const actions = (step.actions ?? []).flatMap(
        ({ kind, app, site, target, keys, count }): ComputerAction[] => {
          if (!isActionKind(kind)) return [];
          const name = app ?? site;
          const place: ComputerPlace | undefined =
            name === undefined ? undefined : { kind: app === undefined ? "site" : "app", name };
          return [
            {
              kind,
              ...(place === undefined ? {} : { place }),
              ...(target === undefined ? {} : { target }),
              ...(keys === undefined ? {} : { keys }),
              ...(count === undefined ? {} : { count }),
            },
          ];
        },
      );
      const way = COMPUTER_WAYS.find((name) => name === step.way);
      const place: ComputerPlace | undefined =
        where === undefined ? undefined : { kind: "app", name: where };
      return computerStepWords(
        {
          actions,
          places: place === undefined ? [] : [place],
          ...(place === undefined ? {} : { place }),
          ...(text === undefined ? {} : { title: text }),
          ...(way === undefined ? {} : { way }),
        },
        "inProgress",
        resolve,
      );
    }
    default:
      return undefined;
  }
}
