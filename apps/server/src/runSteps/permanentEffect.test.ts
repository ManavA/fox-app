import { expect, it } from "vite-plus/test";

import { permanentEffect } from "./permanentEffect.ts";

it.each([
  ["git push", "pushed"],
  ["cd app && git -C . push origin main --tags", "pushed"],
  ["git commit -m 'x' && git push", "pushed"],
  ["git push --dry-run", undefined],
  ["git stash; echo push", undefined],
  ["git log --grep pushing", undefined],
  ["pnpm publish --access public", "published"],
  ["npm publish --dry-run", undefined],
  ["docker push repo/app:1", "published"],
  ["gh pr create --fill", "sent"],
  ["gh pr view 12", undefined],
  ["curl -X POST https://example.com/hook -d a=1", "sent"],
  ["curl -X POST http://localhost:3000/hook", undefined],
  ["npm test", undefined],
] as const)("%s", (command, effect) => {
  expect(permanentEffect(command, null)).toBe(effect);
});

it.each([
  ["mcp__mail__send_message", "sent"],
  ["slack.post", "sent"],
  ["read_postgres_schema", undefined],
] as const)("the tool %s", (tool, effect) => {
  expect(permanentEffect(null, tool)).toBe(effect);
});
