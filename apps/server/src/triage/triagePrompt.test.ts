// oxlint-disable effecttsgo/node-builtin-import -- reads the repository playbook synchronously to compare it with the bundled copy
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import { buildTriageContext, TRIAGE_PLAYBOOK } from "./triagePrompt.ts";

it("stays byte-identical to .github/triage/PLAYBOOK.md", () => {
  const canonicalPath = NodePath.join(
    import.meta.dirname,
    "../../../../.github/triage/PLAYBOOK.md",
  );
  assert.equal(TRIAGE_PLAYBOOK, NodeFS.readFileSync(canonicalPath, "utf8"));
});

it("sends a Fox problem to Fox's repository, never to T3 Code's", () => {
  const context = buildTriageContext({
    generatedAt: "2026-12-26T00:00:00Z",
    entry: { kind: "app", client: "Fox" },
    os: "linux x64",
    nodeVersion: "v26",
    server: "running",
    paths: {} as never,
  });
  assert.include(context, "- Repo: https://github.com/ManavA/fox-app\n");
  assert.include(TRIAGE_PLAYBOOK, "repos/ManavA/fox-app --jq .node_id");
  assert.include(TRIAGE_PLAYBOOK, "https://github.com/ManavA/fox-app/issues/new?template=");
  assert.include(TRIAGE_PLAYBOOK, "Never open an issue\nor comment in pingdotgg/t3code");
  // T3 Code is named once, to say that nothing goes there.
  assert.equal((TRIAGE_PLAYBOOK + context).split("pingdotgg/t3code").length, 2);
  assert.notInclude(TRIAGE_PLAYBOOK, "raw.githubusercontent.com");
});
