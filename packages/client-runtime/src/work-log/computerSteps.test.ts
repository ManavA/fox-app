import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import {
  computerStepOf,
  computerStepsOf,
  typedTextsOf,
  withoutTypedInput,
  withoutTypedOutput,
  type ComputerToolCall,
} from "@t3tools/shared/computerSteps";
import { computerStepWords, type ComputerStepStatus } from "@t3tools/shared/computerStepsCopy";
import { summarizeToolGroup, type WorkLogPresentationEntry } from "./presentation.ts";

const script = (code: string, more: Partial<ComputerToolCall> = {}, title?: string) =>
  ({
    toolName: "cua_repl.js",
    input: { code, ...(title ? { title } : {}) },
    title: "Computer use",
    toolSurface: "computer",
    toolSource: { key: "computer-use", name: "Computer Use", kind: "computer" },
    ...more,
  }) as ComputerToolCall;
const appIcon = (appId: string) =>
  ({ toolIcon: { _tag: "native-app", app: { _tag: "app-id", appId } } }) as const;
const fox = (tool: string, input: unknown, output?: unknown) =>
  ({ toolName: `mcp__t3-code__${tool}`, input, output }) as ComputerToolCall;
const words = (call: ComputerToolCall, status: ComputerStepStatus = "completed") => {
  const step = computerStepOf(call);
  return step && computerStepWords(step, status);
};

describe("one step", () => {
  it.each<[string, ComputerToolCall, string | undefined]>([
    [
      "the agent's own title",
      script("await notes.click({element_index:'4'})", {}, "Opening Settings in Notes"),
      "Opening Settings in Notes",
    ],
    [
      "an app that opens",
      script("globalThis.notes = await cua.getApp('com.apple.Notes');"),
      "Opened Notes",
    ],
    [
      "a named button",
      script(
        "const app = await cua.getApp('Notes'); await app.getByRole('button', { name: 'Save' }).click();",
      ),
      "Clicked Save in Notes",
    ],
    [
      "a pressed place without a name",
      script("await sky.click({app:'Notes', x: 412, y: 88});"),
      "Clicked in Notes",
    ],
    ["an index", script("await sky.click({app:'Notes', element_index:'14'});"), "Clicked in Notes"],
    [
      "typed text",
      script("await sky.type_text({app:'Notes', text:'Buy oat milk and tea now'});"),
      "Typed 24 characters in Notes",
    ],
    [
      "text from a variable",
      script(
        "const line = 'four'; const app = await cua.getApp('Notes'); await app.typeText(line);",
      ),
      "Typed 4 characters in Notes",
    ],
    [
      "a password field",
      script(
        "const app = await cua.getApp('Mail'); await app.getByLabel('Password').fill('hunter22');",
      ),
      "Typed in Mail",
    ],
    [
      "a shortcut",
      script("await sky.press_key({app:'Notes', key:'cmd+s'});"),
      "Pressed Command-S in Notes",
    ],
    [
      "a key",
      script("await sky.press_key({app:'Notes', key:'Return'});"),
      "Pressed Return in Notes",
    ],
    [
      "one typed sign",
      script("await sky.press_key({app:'Notes', key:'h'});"),
      "Pressed a key in Notes",
    ],
    [
      "scrolling",
      script("await sky.scroll({app:'com.apple.Safari', direction:'down', pages: 2});"),
      "Scrolled in Safari",
    ],
    [
      "a picture",
      script("const app = await cua.getApp('Notes'); nodeRepl.emitImage(await app.screenshot());"),
      "Looked at the screen of Notes",
    ],
    ["reading", script("console.log(await sky.get_app_state('Notes'));"), "Read what Notes shows"],
    [
      "two actions",
      script("await notes.click({x:4,y:5}); await notes.screenshot();", appIcon("com.apple.Notes")),
      "Clicked and looked at Notes",
    ],
    [
      "three actions",
      script(
        "const a = await cua.getApp('Notes'); await a.click('New Note'); await a.typeText('hello'); await a.pressKey('Return');",
      ),
      "Clicked New Note, typed 5 characters and pressed Return in Notes",
    ],
    [
      "many actions",
      script(
        "const a = await cua.getApp('Notes'); await a.click('One'); await a.typeText('hello'); await a.pressKey('Tab'); await a.click('Two'); await a.scroll({});",
      ),
      "Clicked One, typed 5 characters and 3 more in Notes",
    ],
    [
      "two apps",
      script(
        "const a = await cua.getApp('Notes'); const b = await cua.getApp('Safari'); await a.click('Copy'); await b.click('Search');",
      ),
      "Clicked Copy in Notes and clicked Search in Safari",
    ],
    [
      "the app of the icon",
      script("await target.click({element_index: 3});", appIcon("com.apple.systempreferences")),
      "Clicked in System Settings",
    ],
    ["code that is not known", script("await go();", appIcon("com.apple.Notes")), "Used Notes"],
    ["nothing known", script("await go();"), undefined],
    [
      "calls in a comment or a text",
      script(
        "// await app.click('No')\nconst a = await cua.getApp('Notes'); await a.scroll(\"app.click('No')\");",
      ),
      "Scrolled in Notes",
    ],
    [
      "a page",
      script(
        'globalThis.tab = await cua.createBrowserTab("cdp", "https://www.foxapp.us/buy?token=abc#x");',
      ),
      "Opened foxapp.us",
    ],
    [
      "a button on a page",
      script("await tab.goto('https://foxapp.us'); await tab.getByText('Buy').click();"),
      "Opened foxapp.us and clicked Buy",
    ],
    [
      "a selector",
      script("const a = await cua.getApp('Notes'); await a.locator('#save-button').click();"),
      "Clicked in Notes",
    ],
    [
      "a plain tool of Codex",
      {
        toolName: "computer-use.click",
        input: { app: "Notes", element_index: "7" },
        title: null,
        toolSurface: "computer",
      } as unknown as ComputerToolCall,
      "Clicked in Notes",
    ],
    [
      "Fox: a click",
      fox("computer_act", { app: "Notes", steps: [{ do: "click", on: "button Save" }] }),
      "Clicked Save in Notes",
    ],
    [
      "Fox: typed text that the server left out",
      fox("computer_act", { app: "Notes", steps: [{ do: "type", text: "[not recorded]" }] }),
      "Typed in Notes",
    ],
    [
      "Fox: an app and a menu",
      fox("computer_act", {
        steps: [
          { do: "open", app: "Notes" },
          { do: "menu", path: ["File", "Save"] },
          { do: "wait", text: "Saved" },
        ],
      }),
      "Opened Notes and chose File > Save",
    ],
    ["Fox: a look", fox("computer_look", { app: "Mail" }), "Read what Mail shows"],
    [
      "Fox: a picture",
      fox("computer_look", { app: "Mail", picture: "colours" }),
      "Looked at the screen of Mail",
    ],
    ["Fox: the apps", fox("computer_apps", {}), "Looked at the open apps"],
    [
      "Fox: the app of the result",
      fox("computer_act", { steps: [{ do: "click", x: 1, y: 2 }] }, [
        { type: "text", text: JSON.stringify({ window: { app: "Maps" } }) },
      ]),
      "Clicked in Maps",
    ],
    ["Fox: a page", fox("preview_open", { url: "https://foxapp.us/a/b" }), "Opened foxapp.us"],
    [
      "Fox: a local page",
      fox("preview_navigate", { target: { kind: "environment-port", port: 5173 } }),
      "Opened localhost:5173",
    ],
    ["Fox: a button", fox("preview_click", { locator: 'role=button[name="Buy"]' }), "Clicked Buy"],
    [
      "another tool",
      { toolName: "node_repl.js", input: { code: "1 + 1" } } as ComputerToolCall,
      undefined,
    ],
  ])("%s", (_name, call, text) => {
    expect(words(call)).toBe(text);
  });

  it.each<[ComputerStepStatus, string]>([
    ["inProgress", "Clicking Save in Notes"],
    ["completed", "Clicked Save in Notes"],
    ["failed", "Failed · Clicking Save in Notes"],
    ["declined", "Declined · Clicking Save in Notes"],
    ["stopped", "Stopped · Clicking Save in Notes"],
  ])("says how far it is: %s", (status, text) => {
    expect(words(script("await sky.click({app:'Notes', label:'Save'});"), status)).toBe(text);
  });

  it("does not repeat a typed text from the title or a label", () => {
    expect(
      words(
        script(
          "await sky.type_text({app:'Maps', text:'Elm Street 9'});",
          {},
          "Typing Elm Street 9 in Maps",
        ),
      ),
    ).toBe("Typed 12 characters in Maps");
  });

  it("survives broken and hostile code", () => {
    for (const code of [
      "(((((",
      "a.click('",
      "`${",
      "x".repeat(50_000),
      "[".repeat(30_000),
      "a.b(".repeat(5_000),
    ]) {
      expect(() => words(script(code))).not.toThrow();
    }
  });
});

const row = (id: string, runId: string, call: ComputerToolCall) => ({
  item: {
    id,
    type: "dynamic_tool",
    runId,
    status: "completed",
    ...call,
  } as OrchestrationV2TurnItem,
});
const chat = (rows: ReadonlyArray<ReturnType<typeof row>>) => {
  const steps = computerStepsOf(rows);
  return rows.map(({ item }) => {
    const step = steps.get(item);
    return step && computerStepWords(step, "completed");
  });
};

describe("a chat", () => {
  it("knows the app from a variable of an earlier step, then from the last step of the turn", () => {
    const rows = [
      row(
        "1",
        "a",
        script("globalThis.pad = await cua.getApp('com.apple.Notes'); globalThis.name = 'Safari';"),
      ),
      row("2", "a", script("await pad.click('Save')")),
      row("3", "a", script("await sky.click({app: name, x: 1, y: 1})")),
      row("4", "a", script("await win.scroll({})")),
      row("5", "b", script("await win.scroll({})")),
      row("6", "b", script("await pad.screenshot()")),
    ];
    expect(chat(rows)).toEqual([
      "Opened Notes",
      "Clicked Save in Notes",
      "Clicked in Safari",
      "Scrolled in Safari",
      "Scrolled on this computer",
      "Looked at the screen of Notes",
    ]);
  });

  it("knows the page of a browser step from the step that opened it", () => {
    expect(
      chat([
        row("1", "a", fox("preview_open", { url: "https://foxapp.us" })),
        row("2", "a", fox("preview_click", { locator: "text=Buy" })),
        row("3", "a", fox("preview_snapshot", {})),
      ]),
    ).toEqual(["Opened foxapp.us", "Clicked Buy on foxapp.us", "Looked at foxapp.us"]);
  });

  it("keeps the steps that did not change", () => {
    const rows = [
      row("1", "a", script("const pad = await cua.getApp('Notes')")),
      row("2", "a", script("await pad.click('Save')")),
    ];
    const first = computerStepsOf(rows);
    const next = computerStepsOf([...rows, row("3", "a", script("await pad.scroll()"))]);
    for (const { item } of rows) expect(next.get(item)).toBe(first.get(item));
  });
});

describe("a closed group", () => {
  const entry = (id: string, call: ComputerToolCall, failed = false): WorkLogPresentationEntry => ({
    id,
    createdAt: "2026-12-31T00:00:00.000Z",
    label: "Computer use",
    tone: "tool",
    itemType: "dynamic_tool",
    toolLifecycleStatus: failed ? "failed" : "completed",
    structuredPayload: row(id, "a", call).item,
    ...(call.toolSource ? { toolSource: call.toolSource } : {}),
  });
  const save = script("await sky.click({app:'Notes', x:1, y:1})", {}, "Saved the note");
  const look = script("await sky.get_app_state('Safari')");

  it("names the apps, the steps and the last one that did something", () => {
    expect(summarizeToolGroup([entry("1", look), entry("2", save), entry("3", look)])).toEqual({
      summary: "Used Safari and Notes, 3 steps · Saved the note",
      hasFailure: false,
      countsSteps: true,
    });
  });

  it("counts what failed", () => {
    expect(
      summarizeToolGroup([entry("1", save), entry("2", look, true), entry("3", look, true)])
        .summary,
    ).toBe("Used Notes and Safari, 3 steps · 2 failed · Saved the note");
  });

  it("stands beside other work", () => {
    const command: WorkLogPresentationEntry = {
      id: "c",
      createdAt: "2026-12-31T00:00:00.000Z",
      label: "Ran command",
      tone: "tool",
      itemType: "command_execution",
      command: "ls",
      toolLifecycleStatus: "completed",
    };
    expect(summarizeToolGroup([entry("1", save), command]).summary).toBe(
      "Used Notes and ran 1 command · Saved the note",
    );
  });
});

describe("details", () => {
  it("leave typed text out of the code, its variables and its result", () => {
    const input = {
      code: "const word = 'open sesame'; await app.typeText(word); await app.fill('#x', \"it's me\");",
      title: "Typing open sesame",
    };
    const shown = JSON.stringify(withoutTypedInput("cua_repl.js", input));
    expect(shown).not.toMatch(/sesame|it's me/u);
    expect(shown).toContain("[11 characters]");
    expect(withoutTypedOutput("field: open sesame", typedTextsOf("cua_repl.js", input))).toBe(
      "field: [11 characters]",
    );
  });

  it("keep a script that types nothing", () => {
    const input = { code: "await app.click('Save')" };
    expect(withoutTypedInput("cua_repl.js", input)).toBe(input);
  });
});
