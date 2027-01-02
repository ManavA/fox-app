import type {
  OrchestrationV2ActivityStep,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

import { hostOf } from "./computerActions.ts";
import type { ComputerStep } from "./computerSteps.ts";
import { connectedToolWords, foxToolSubject, asRecord, shortLine } from "./stepSubjects.ts";
import {
  classifyToolActivity,
  collectToolFilePaths,
  searchToolLabelParts,
} from "./toolActivity.ts";
import { calledTool, isToolScript } from "./toolScript.ts";

/** The plain line of a web search, for a client that does not read its step. */
export const WEB_SEARCH_LINE = "Web search";

const MAX_ACTIONS = 12;
const lastPart = (path: string) => path.split(/[\\/]/u).findLast((part) => part !== "") ?? path;
const isAddress = (text: string) => /^https?:\/\//iu.test(text.trim());

function computerActivity(step: ComputerStep): OrchestrationV2ActivityStep {
  const actions = step.actions.slice(-MAX_ACTIONS).map(({ kind, place, target, keys, count }) => ({
    kind,
    ...(place === undefined
      ? {}
      : place.kind === "app"
        ? { app: place.name }
        : { site: place.name }),
    ...(target === undefined ? {} : { target }),
    ...(keys === undefined ? {} : { keys }),
    ...(count === undefined ? {} : { count }),
  }));
  return {
    kind: "computer",
    actions,
    ...(step.title === undefined ? {} : { text: step.title }),
    ...(step.way === undefined ? {} : { way: step.way }),
    ...(step.place === undefined ? {} : { place: step.place.name }),
  };
}

type OtherType = Exclude<OrchestrationV2TurnItem["type"], "dynamic_tool" | "web_search">;
type StepItem =
  | Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" | "web_search" }>
  | { readonly type: OtherType };

/** What a running step is about, cut to the few words a row can show. */
export function activityStepOf(
  item: StepItem,
  computerStep?: ComputerStep,
): OrchestrationV2ActivityStep | undefined {
  if (computerStep !== undefined) return computerActivity(computerStep);
  if (item.type === "web_search") {
    const [first, ...later] = item.patterns ?? [];
    const page = first !== undefined && isAddress(first) ? first : undefined;
    const place = hostOf(page ?? later.find(isAddress));
    const text = page === undefined ? shortLine(first) : undefined;
    return {
      kind: "web",
      ...(text === undefined ? {} : { text }),
      ...(place === undefined ? {} : { place }),
    };
  }
  if (item.type !== "dynamic_tool") return undefined;
  const { call } = calledTool(item);
  if (isToolScript(call.toolName)) return { kind: "script" };
  const data = { toolName: item.toolName ?? undefined, input: item.input };
  const input = asRecord(item.input);
  if (item.toolName === "Skill") {
    const text = shortLine(input?.skill);
    return text === undefined ? undefined : { kind: "skill", text };
  }
  const subject = foxToolSubject(item.toolName, item.input);
  if (subject !== undefined) return { kind: "about", text: subject };
  const activity = classifyToolActivity({ itemType: "dynamic_tool_call", data });
  if (activity === "read") {
    const [file] = collectToolFilePaths(data);
    return file === undefined ? undefined : { kind: "read", text: lastPart(file) };
  }
  if (activity === "search") {
    const { query, glob, target } = searchToolLabelParts(data);
    const text = shortLine(query ?? glob);
    const folder = target ?? (query === undefined ? undefined : glob);
    return text === undefined
      ? undefined
      : {
          kind: "search",
          text,
          ...(folder === undefined ? {} : { place: lastPart(folder) }),
        };
  }
  const connected = connectedToolWords(item);
  return connected === undefined ? undefined : { kind: "tool", text: connected };
}

/** Equal for two steps that read the same. */
export const activityStepKey = (step: OrchestrationV2ActivityStep | undefined) =>
  step === undefined
    ? ""
    : [
        step.kind,
        step.text,
        step.place,
        step.way,
        ...(step.actions ?? []).flatMap(({ kind, app, site, target, keys, count }) => [
          kind,
          app,
          site,
          target,
          keys,
          count,
        ]),
      ].join("\u0000");
