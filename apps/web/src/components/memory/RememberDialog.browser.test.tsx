import { AuthAccessWriteScope, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { MEMORY_NOTE_MAX_CHARS } from "@t3tools/contracts/memory";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

// Loaded here so that the first transform of the lazy route stays out of the test's time.
import "~/components/ChatView";
import "./RememberDialog";
import "~/index.css";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { openApp } from "../../../test/openApp";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const editor = page.getByTestId("composer-editor");
const note = page.getByRole("textbox", { name: "Note" });
const rest = "The sheet is narrow. The sheet is narrow. The end.";
const longNote = `Round before printing. ${"The sheet is narrow. ".repeat(MEMORY_NOTE_MAX_CHARS / 20)}The end.`;

it.each(["typed", "menu"] as const)(
  "keeps the message until its note is saved (%s)",
  async (way) => {
    await page.viewport(1280, 900);
    const thread = threadWithHistory(`remember-${way}`, 1);
    using _environment = installFakeEnvironment([thread], {
      memoryNotes: true,
      scopes: [...AuthStandardClientScopes, AuthAccessWriteScope],
    });
    using _change = answerRpc(WS_METHODS.memoryChange, () => Effect.succeed({ handle: "g:1" }));
    await using _app = await openApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
    await editor.click();
    if (way === "typed") {
      await cdp().send("Input.insertText", { text: `/remember ${longNote}` });
      await userEvent.keyboard("{Enter}");
    } else {
      await cdp().send("Input.insertText", { text: ` ${longNote}` });
      await userEvent.keyboard("{Control>}{Home}{/Control}/remember");
      await vi.waitFor(() =>
        expect(document.querySelector('[data-composer-item-id="slash:remember"]')).not.toBeNull(),
      );
      await userEvent.keyboard("{Enter}");
    }
    await expect.element(note).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(note).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent(longNote);

    await editor.click();
    await userEvent.keyboard("{Control>}{Home}{/Control}");
    await cdp().send("Input.insertText", { text: "/remember " });
    await userEvent.keyboard("{Enter}");
    await expect.element(note).toBeVisible();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.element(note).not.toBeInTheDocument();
    // The note holds the start of the message, so only that leaves the box.
    await expect.element(editor).toHaveTextContent(rest);

    await editor.click();
    await userEvent.keyboard("{Control>}{Home}{/Control}");
    await cdp().send("Input.insertText", { text: "/remember " });
    await userEvent.keyboard("{Enter}");
    await note.fill("Something else");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.element(note).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent(rest);
  },
);
