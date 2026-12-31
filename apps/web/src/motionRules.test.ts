// oxlint-disable effecttsgo/node-builtin-import -- a plain test that scans the source tree once.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

const root = import.meta.dirname;
// A story with its own stage, drawings of other systems, and pages inside documents.
const OWN_MOTION = /wrapped|onboarding|epubPage|\.test\.|routeTree|motion\.ts$/;

const sources = NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((path) => /\.(tsx?|css)$/.test(path) && !OWN_MOTION.test(path))
  .map((path) => ({ path, text: NodeFS.readFileSync(NodePath.join(root, path), "utf8") }));

function offenders(pattern: RegExp, allowed: readonly string[] = []) {
  return sources
    .filter(({ path, text }) => pattern.test(text) && !allowed.includes(path))
    .map(({ path }) => path);
}

it("takes every duration and curve from the one definition", () => {
  expect(
    offenders(/(?<![\w-])(duration-(\d|\[)|ease-(in|out|linear|\[)[^"]* )/, [
      // Shows how long the notice stays.
      "components/sidebar/SidebarProviderUpdatePill.tsx",
      // Waits two seconds and then leaves at once.
      "components/device/DeviceStreamView.tsx",
      // A highlight that points out a passage.
      "components/chat/AssistantCitationSource.tsx",
      "index.css",
    ]),
  ).toEqual([]);
  expect(offenders(/^\s*transition:[^;]*\d(ms|s)\b(?<!0ms)[^;]*;/m)).toEqual([]);
});

it("never animates width, height or place through layout", () => {
  expect(
    offenders(
      /transition-(all|\[[^\]]*(width|height|top|left|right|bottom|margin|padding|grid)[^\]]*\])/,
      ["components/settings/EnvironmentsMap.tsx"],
    ),
  ).toEqual([]);
});

it("asks for reduced motion in one place", () => {
  expect(
    offenders(/matchMedia\(\s*"\(prefers-reduced-motion/, ["lib/visibleAnimation.ts"]),
  ).toEqual([]);
});
