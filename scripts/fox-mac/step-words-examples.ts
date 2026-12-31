/** Made-up steps that the native app must word as the other clients do. */
export type Item = { readonly type: string } & Record<string, any>;

const script = (code: string, more: object = {}, title?: string): Item => ({
  type: "dynamic_tool",
  toolName: "cua_repl.js",
  input: { code, ...(title ? { title } : {}) },
  title: "Computer use",
  toolSurface: "computer",
  toolSource: { key: "computer-use", name: "Computer Use", kind: "computer" },
  ...more,
});
const icon = (appId: string) => ({
  toolIcon: { _tag: "native-app", app: { _tag: "app-id", appId } },
});
const fox = (tool: string, input: object, output?: unknown): Item => ({
  type: "dynamic_tool",
  toolName: `mcp__t3-code__${tool}`,
  input,
  ...(output ? { output } : {}),
});
const tool = (toolName: string, input: object, more: object = {}): Item => ({
  type: "dynamic_tool",
  toolName,
  input,
  ...more,
});
const web = (...patterns: string[]): Item => ({ type: "web_search", patterns });
const file = (operation: string, path: string, oldPath?: string): Item => ({
  type: "file_change",
  fileName: path,
  changes: [{ operation, path, ...(oldPath ? { oldPath } : {}) }],
});

export const chats: ReadonlyArray<ReadonlyArray<Item>> = [
  ...[
    script("await notes.click({element_index:'4'})", {}, "Opening Settings in Notes"),
    script("globalThis.notes = await cua.getApp('com.apple.Notes');"),
    script(
      "const app = await cua.getApp('Notes'); await app.getByRole('button', { name: 'Save' }).click();",
    ),
    script("await sky.click({app:'Notes', x: 412, y: 88});"),
    script("await sky.click({app:'Notes', element_index:'14'});"),
    script("await sky.type_text({app:'Notes', text:'Buy oat milk and tea now'});"),
    script("const line = 'four'; const app = await cua.getApp('Notes'); await app.typeText(line);"),
    script(
      "const app = await cua.getApp('Mail'); await app.getByLabel('Password').fill('hunter22');",
    ),
    script("await sky.press_key({app:'Notes', key:'cmd+s'});"),
    script("await sky.press_key({app:'Notes', key:'Return'});"),
    script("await sky.press_key({app:'Notes', key:'h'});"),
    script("await sky.press_key({app:'Notes', key:'ctrl-shift-F5'});"),
    script("await sky.scroll({app:'com.apple.Safari', direction:'down', pages: 2});"),
    script("const app = await cua.getApp('Notes'); nodeRepl.emitImage(await app.screenshot());"),
    script("console.log(await sky.get_app_state('Notes'));"),
    script("await notes.click({x:4,y:5}); await notes.screenshot();", icon("com.apple.Notes")),
    script(
      "const a = await cua.getApp('Notes'); await a.click('New Note'); await a.typeText('hello'); await a.pressKey('Return');",
    ),
    script(
      "const a = await cua.getApp('Notes'); await a.click('One'); await a.typeText('hello'); await a.pressKey('Tab'); await a.click('Two'); await a.scroll({});",
    ),
    script(
      "const a = await cua.getApp('Notes'); const b = await cua.getApp('Safari'); await a.click('Copy'); await b.click('Search');",
    ),
    script("await target.click({element_index: 3});", icon("com.apple.systempreferences")),
    script("await target.click({element_index: 3});", icon("com.example.trail-planner.desktop")),
    script("await target.click({element_index: 3});", icon("com.example.TrailPlanner")),
    script("await go();", icon("com.apple.Notes")),
    script("await go();"),
    script(
      "// await app.click('No')\nconst a = await cua.getApp('Notes'); await a.scroll(\"app.click('No')\");",
    ),
    script("/* a.click('No') */ const a = await cua.getApp('Notes'); await a.hover({x:1});"),
    script(
      'globalThis.tab = await cua.createBrowserTab("cdp", "https://www.foxapp.us/buy?token=abc#x");',
    ),
    script("await tab.goto('https://foxapp.us'); await tab.getByText('Buy').click();"),
    script("await tab.goto('http://localhost:5173/a'); await tab.keyboard.press('Control+A');"),
    script("const a = await cua.getApp('Notes'); await a.locator('#save-button').click();"),
    script(
      "const a = await cua.getApp('Notes'); await a.locator('button:has-text(\"Send now\")').click();",
    ),
    script(
      "const a = await cua.getApp('/Applications/Trail Atlas.app'); await a.selectMenuItem({path:['File','Export…']});",
    ),
    script("const a = await cua.getApp('Notes'); await a.type(`Hi ${name}`);"),
    script("const a = await cua.getApp('Notes'); await a.type('one'); await a.type('two');"),
    script(
      "await sky.type_text({app:'Maps', text:'Elm Street 9'});",
      {},
      "Typing Elm Street 9 in Maps",
    ),
    script("const a = await cua.getApp('Notes'); await a.typeText('\\u{1F98A} caf\\u00e9\\n');"),
    script(
      "const a = await cua.getApp('Notes'); await a.click('a very long label that goes on and on until it no longer fits');",
    ),
    script("await sky.drag({app:'Finder', from:[1,2], to:[3,4]});"),
    script("await sky.wait({app:'Finder'}); await sky.listApps();"),
    script("((((("),
    script("a.click('"),
    script("`${"),
    tool("node_repl.js", { code: "1 + 1" }),
    tool("node_repl.js", { code: "await sky.click({app:'Notes', label:'Save'})" }),
    tool("computer-use.click", { app: "Notes", element_index: "7" }, { toolSurface: "computer" }),
    tool("browser_navigate", { url: "https://foxapp.us/x" }, { toolSurface: "browser" }),
    fox("computer_act", { app: "Notes", steps: [{ do: "click", on: "button Save" }] }),
    fox("computer_act", { app: "Notes", steps: [{ do: "type", text: "[not recorded]" }] }),
    fox("computer_act", { app: "Notes", steps: [{ do: "set", on: "field Title", text: "Plan" }] }),
    fox("computer_act", {
      steps: [
        { do: "open", app: "Notes" },
        { do: "menu", path: ["File", "Save"] },
        { do: "wait", text: "Saved" },
      ],
    }),
    fox("computer_look", { app: "Mail" }),
    fox("computer_look", { app: "Mail", picture: "colours" }),
    fox("computer_apps", {}),
    fox("computer_act", { steps: [{ do: "click", x: 1, y: 2 }] }, [
      { type: "text", text: JSON.stringify({ window: { app: "Maps" } }) },
    ]),
    fox("preview_open", { url: "https://foxapp.us/a/b" }),
    fox("preview_navigate", { target: { kind: "environment-port", port: 5173 } }),
    fox("preview_click", { locator: 'role=button[name="Buy"]' }),
    fox("preview_act", { action: "press", key: "Enter" }),
    fox("preview_snapshot", {}),
    fox("preview_resize", {}),
    fox("pull_request_merge", { number: 12 }),
    fox("pull_request_read", { number: 3, repository: "acme/shop" }),
    fox("pull_request_read", {}),
    fox("ci_logs", { number: 12, check: "lint" }),
    fox("t3_thread_launch", { title: "Fix login" }),
    fox("create_threads", { threads: [{ title: "One" }, { title: "Two" }] }),
    fox("t3_thread_search", { query: "login" }),
    fox("read_issue", { url: "https://linear.app/acme/issue/FOX-12/login" }),
    fox("request_secret", { label: "Webhook secret", value: "s3cr3t" }),
    fox("link_pull_request", { number: 12 }),
    web("rust sqlite wal", "sqlite journal"),
    web("https://docs.rs/sqlx?token=abc"),
    web("journal", "https://docs.rs/sqlx"),
    file("delete", "src/b.ts"),
    file("move", "src/b.ts", "src/a.ts"),
    file("move", "lib/a.ts", "src/a.ts"),
    file("update", "src/b.ts", "src/a.ts"),
    tool("Monitor", { description: "line monitor" }),
    tool("ToolSearch", { query: "select:mcp__shop__buy" }),
    tool("SendMessage", { to: "reviewer", message: "private words" }),
    tool("SendMessage", { to: "a81f0c22d9e4b7713" }),
    tool("TaskStop", {}),
    tool("codex.imagegen", { prompt: "a fox" }),
    tool("mcp__foxdb__fox_find", { q: "parseRow", limit: 3 }),
    tool("foxdb.fox_find", {}),
    tool("mcp__web__fetch", { url: "https://a.dev/x?key=1" }),
    { type: "thread_created", title: "Fix the login page", targetThreadId: "th2" },
  ].map((item) => [item]),
  [
    script("globalThis.pad = await cua.getApp('com.apple.Notes'); globalThis.name = 'Safari';"),
    script("await pad.click('Save')"),
    script("await sky.click({app: name, x: 1, y: 1})"),
    script("await win.scroll({})"),
    { ...script("await win.scroll({})"), runId: "b" },
    { ...script("await pad.screenshot()"), runId: "b" },
  ],
  [
    fox("preview_open", { url: "https://foxapp.us" }),
    fox("preview_click", { locator: "text=Buy" }),
    fox("preview_snapshot", {}),
  ],
  [
    script("const pad = await cua.getApp('Notes'); await pad.type('silver birch lane');"),
    script("await pad.click('silver birch lane');"),
  ],
];

export const groups: ReadonlyArray<ReadonlyArray<Item>> = (() => {
  const save = script("await sky.click({app:'Notes', x:1, y:1})", {}, "Saved the note"),
    look = script("await sky.get_app_state('Safari')"),
    bad = { ...look, status: "failed" },
    at = (a: string) => script(`await sky.click({app:'${a}', label:'Go'})`);
  return [
    [look, save, look],
    [save, bad, bad],
    [bad, bad],
    [save, save],
    [save],
    [at("Notes"), at("Maps"), at("Mail"), at("Music"), at("Books")],
  ];
})();

export const liveSteps: ReadonlyArray<Item> = [
  web("rust sqlite wal"),
  web("https://docs.rs/sqlx?token=abc"),
  web(),
  tool("Read", { file_path: "/work/src/b.ts" }),
  tool("Grep", { pattern: "parseRow", path: "/work/src" }),
  tool("Skill", { skill: "review" }),
  tool("foxdb.fox_find", { q: "parseRow" }),
  script("const app = await cua.getApp('Notes'); await sky.type_text({ app, text: 'my secret' });"),
  script("await sky.click({app:'Notes', label:'Save'})", {}, "Saving the note"),
  fox("preview_open", { url: "https://foxapp.us" }),
  tool("Task", {}),
];

export const maskedSteps: ReadonlyArray<Item> = [
  script(
    "const word = 'open sesame'; await app.typeText(word); await app.fill('#x', \"it's me\");",
    {},
    "Typing open sesame",
  ),
  script("await app.click('Save')"),
  fox("computer_act", {
    app: "Notes",
    steps: [
      { do: "type", text: "hello you" },
      { do: "click", text: "Save" },
    ],
  }),
  fox("preview_type", { text: "hello" }),
  tool("mcp__browser__fill", { value: "abc" }),
];
