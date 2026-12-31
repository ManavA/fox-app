import type { AppLook } from "@t3tools/contracts/settings";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  type FakeDriver,
  installFakeEnvironment,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const base = threadWithHistory("side", 2);
const SHORT = "Now add the picnic places.";
const LONG =
  "Build the trail map for the north ridge, check every junction against the survey, and tell me which distances changed since the last printed edition so that I can correct the signs along the way.";
const thread = {
  ...base,
  title: "Check the north ridge route",
  items: base.items.map((entry) =>
    entry.type !== "user_message"
      ? entry
      : { ...entry, text: String(entry.id).endsWith("-0") ? LONG : SHORT },
  ),
} as typeof base;
const pictures = import.meta.env.VITE_THEME_PICTURES as string | undefined;

const bubbleOf = (text: string) =>
  [...document.querySelectorAll("[data-user-message-bubble]")].find((bubble) =>
    bubble.textContent?.includes(text),
  );

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- The first case loads the whole app.
it.each<{ look: AppLook; side: "left" | "right" }>([
  { look: "standard", side: "right" },
  { look: "monospace", side: "right" },
  { look: "terminal", side: "left" },
])(
  "the person's message stands at the $side in the $look style",
  async ({ look, side }) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    using _environment = installFakeEnvironment([thread], { providers: [CODEX_PROVIDER] });
    await page.viewport(1600, 900);
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`, () => {
      __setClientSettingsForTests({
        ...DEFAULT_CLIENT_SETTINGS,
        look,
        windowLayout: "classic",
        onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      });
    });
    await expect.poll(() => bubbleOf(SHORT), { timeout: 12_000 }).toBeDefined();
    for (const width of [390, 900, 1600]) {
      await page.viewport(width, 900);
      await expect
        .poll(() => {
          const row = bubbleOf(SHORT)!.closest("[data-chat-user-row]")!.getBoundingClientRect();
          const box = bubbleOf(SHORT)!.getBoundingClientRect();
          return side === "right" ? row.right - box.right : box.left - row.left;
        })
        .toBeLessThan(2);
      const row = bubbleOf(LONG)!.closest("[data-chat-user-row]")!.getBoundingClientRect();
      const share = bubbleOf(LONG)!.getBoundingClientRect().width / row.width;
      if (side === "right") expect(share).toBeLessThanOrEqual(0.751);
      if (pictures) {
        await page.screenshot({
          path: `${pictures}/side-${look}-${width}.png`,
          scale: "css",
        } as never);
      }
    }
  },
  60_000,
);
