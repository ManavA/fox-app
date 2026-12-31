#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- standalone script with no Effect runtime: loads the shared code and writes two files.
// Writes the step words of the native app from the shared rules. With --check it only compares.
// --rules <folder> reads the shared rules of another checkout.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { chats, groups, liveSteps, maskedSteps, type Item } from "./step-words-examples.ts";

const root = NodePath.resolve(import.meta.dirname, "../..");
const languages = ["de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"];
const mac = NodePath.join(root, "apps/mac");
const outputs = {
  toolWords: NodePath.join(mac, "Sources/FoxMac/Localization/ToolWords.json"),
  examples: NodePath.join(mac, "Tests/FoxMacTests/computer-steps.json"),
};
const rulesFile = "packages/shared/src/computerSteps.ts";
export const hasRules = (rules = root) => NodeFS.existsSync(NodePath.join(rules, rulesFile));

/** Row states of the native app, and the words the shared code has for them. */
const states = {
  completed: "completed",
  running: "inProgress",
  failed: "failed",
  interrupted: "stopped",
} as const;
/** The order in which `StepStatus` of the native app reads the sentences. */
const toolStatuses = ["inProgress", "completed", "failed", "declined", "stopped"];
const linkActions = ["link-pr", "unlink-pr", "watch-pr", "unwatch-pr"];

async function generate(rules = root) {
  const load = (file: string): Promise<any> =>
    import(NodeURL.pathToFileURL(NodePath.join(rules, file)).href);
  const gt = await load("packages/shared/node_modules/gt-i18n/dist/index.mjs");
  void gt.initializeGT({
    defaultLocale: "en",
    locales: ["en", ...languages],
    loadTranslations: async (language: string) =>
      JSON.parse(
        NodeFS.readFileSync(
          NodePath.join(rules, `apps/web/src/i18n/translations/${language}.json`),
          "utf8",
        ),
      ),
  });
  const steps = await load(rulesFile);
  const subjects = await load("packages/shared/src/stepSubjects.ts");
  const activity = await load("packages/shared/src/activityStep.ts");
  const tools = await load("packages/shared/src/t3McpToolPresentation.ts");
  const presentation = await load("packages/client-runtime/src/work-log/presentation.ts");
  const words = await load("packages/client-runtime/src/work-log/stepWords.ts");
  const sentences = await load("packages/client-runtime/src/work-log/t3ToolSentences.ts");

  async function toolWords() {
    const definitions: Array<[string, any]> = [...tools.T3_MCP_TOOL_NAMES].map((name) => [
      name,
      tools.resolveT3McpToolDefinition(name),
    ]);
    definitions.push(
      [
        "pull_request_search",
        tools.resolveT3McpToolDefinition("pull_request_list", { query: "q" }),
      ],
      [
        "t3_mcp_server_remove",
        tools.resolveT3McpToolDefinition("t3_mcp_server_update", { server: null }),
      ],
    );
    const found: Record<string, Record<string, string[]>> = {};
    for (const language of ["en", ...languages]) {
      await gt.setLocale(language);
      for (const [name, { labels, summaryAction }] of definitions) {
        const sentence = sentences.t3ToolSentence(labels);
        if (sentence === undefined) {
          if (language !== "en") continue;
          const [action, running, done, about] = labels;
          found[name] = {
            en: [
              running,
              done,
              `Failed to ${action.toLowerCase()}`,
              `Declined to ${action.toLowerCase()}`,
              `Stopped ${running.toLowerCase()}`,
            ].map((verb) => `${verb} ${about}`),
          };
          continue;
        }
        (found[name] ??= {})[language] = toolStatuses.map((status) =>
          gt.m(sentence.detail({ status })),
        );
        if (!sentence.changeRequest || !linkActions.includes(summaryAction)) continue;
        (found[`${name}#`] ??= {})[language] = toolStatuses.map((status) =>
          gt
            .m(sentence.changeRequest({ status, changeRequest: "PR", number: "0" }))
            .replace("PR #0", "%@"),
        );
      }
    }
    await gt.setLocale("en");
    const lines = Object.entries(found).map(
      ([name, value]) => `${JSON.stringify(name)}: ${JSON.stringify(value)}`,
    );
    return `{\n${lines.join(",\n")}\n}\n`;
  }

  const entry = (item: Item, state: keyof typeof states, step: unknown) => ({
    id: item.id,
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Step",
    tone: "tool",
    itemType: item.type,
    toolLifecycleStatus: states[state],
    ...(item.type === "dynamic_tool" ? { toolData: { input: item.input } } : {}),
    structuredPayload: { ...item, status: state },
    ...(item.toolSource ? { toolSource: item.toolSource } : {}),
    ...(step === undefined ? {} : { computerStep: step }),
  });
  const rowsOf = (items: ReadonlyArray<Item>): Item[] =>
    items.map((item, index) => ({ id: `s${index}`, runId: "a", status: "completed", ...item }));
  const entriesOf = (rows: ReadonlyArray<Item>) => {
    const known = steps.computerStepsOf(rows.map((item) => ({ item })));
    return rows.map((row) => entry(row, row.status as keyof typeof states, known.get(row)));
  };

  function examples() {
    const spoken = (row: any) =>
      presentation.resolveWorkEntryToolPresentation(row)?.displayName ??
      (row.itemType === "dynamic_tool" && row.computerStep === undefined
        ? subjects.connectedToolWords(row.structuredPayload)
        : undefined) ??
      null;
    const call = (item: Item) => ({ id: "s", runId: "a", status: "running", ...item });
    return `${JSON.stringify(
      {
        chats: chats.map((items) => {
          const rows = rowsOf(items);
          return {
            rows,
            words: Object.fromEntries(
              Object.keys(states).map((status) => [
                status,
                entriesOf(rows.map((row) => ({ ...row, status }))).map(spoken),
              ]),
            ),
          };
        }),
        groups: groups.map((items) => {
          const rows = rowsOf(items);
          return { rows, words: presentation.summarizeToolGroup(entriesOf(rows)).summary };
        }),
        live: liveSteps.map((item) => {
          const row = call(item);
          const step = activity.activityStepOf(
            row,
            item.type === "dynamic_tool" ? steps.computerStepOf(row) : undefined,
          );
          return { step: step ?? null, words: (step && words.activityStepWords(step)) ?? null };
        }),
        masks: maskedSteps.map((item) => ({
          row: { ...call(item), status: "completed" },
          input: steps.withoutTypedInput(item.toolName, item.input),
        })),
      },
      null,
      1,
    )}\n`;
  }

  return { toolWords: await toolWords(), examples: examples() };
}

/** The files that no longer hold what the shared rules say. */
export async function outdated(rules = root) {
  const next = await generate(rules);
  const same = (file: string, text: string) =>
    NodeFS.existsSync(file) &&
    NodeUtil.isDeepStrictEqual(JSON.parse(NodeFS.readFileSync(file, "utf8")), JSON.parse(text));
  return (["toolWords", "examples"] as const)
    .filter((name) => !same(outputs[name], next[name]))
    .map((name) => NodePath.relative(root, outputs[name]));
}

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({
    options: { check: { type: "boolean" }, rules: { type: "string" } },
  });
  const rules = NodePath.resolve(values.rules ?? root);
  if (!hasRules(rules)) {
    console.error(`No shared step rules in ${rules}. Name a checkout that has them with --rules.`);
    process.exit(1);
  }
  if (values.check) {
    const old = await outdated(rules);
    if (old.length > 0) {
      console.error(`Out of date: ${old.join(", ")}. Run node scripts/fox-mac/step-words.ts`);
      process.exit(1);
    }
    console.log("The native step words match the shared rules.");
  } else {
    const next = await generate(rules);
    NodeFS.writeFileSync(outputs.toolWords, next.toolWords);
    NodeFS.writeFileSync(outputs.examples, next.examples);
  }
}
