import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import "../../index.css";
import { ExpandedOutput } from "./ExpandedOutput";
import { ShellCommandBlock } from "./ShellCommandBlock";
import { WorkLogBlock } from "./WorkLog";
import { TerminalSessionContext } from "./timelineRowContext";

it("renders sections, decoded JSON and a raw view", async () => {
  const text = '--- Notes\n# Result\n\n**Ready**\n--- Record\n{"type":"result","text":"one\\ntwo"}';
  await using screen = await render(<ExpandedOutput text={text} />);
  await expect.element(screen.getByRole("heading", { name: "Result" })).toBeVisible();
  await expect.element(screen.getByText("one two", { exact: false })).toBeVisible();
  using copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await screen.getByRole("button", { name: "Copy", exact: true }).click();
  await vi.waitFor(() => expect(copy).toHaveBeenCalledWith(text));
  await screen.getByRole("button", { name: "Raw" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Raw" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText(/\\n/)).toBeVisible();
});

it("puts failures above summaries and folds passed tests", async () => {
  await using screen = await render(
    <ExpandedOutput
      text={" ✓ handles input\n Tests  1 failed | 1 passed\n FAIL  src/read.test.ts"}
    />,
  );
  await expect.element(screen.getByText("FAIL src/read.test.ts")).toBeVisible();
  await expect.element(screen.getByText("handles input", { exact: false })).not.toBeVisible();
});

it("keeps search paths and their matches together and displays HTML literally", async () => {
  await using screen = await render(
    <>
      <ExpandedOutput
        text="src/read.ts:7:let mode = modeName"
        command="rg -nF mode"
        cwd="/workspace/project"
      />
      <ExpandedOutput
        text={
          '<!doctype html><html><body><script>document.body.dataset.ran = "yes"</script></body></html>'
        }
      />
    </>,
  );
  await expect.element(screen.getByRole("link", { name: "src/read.ts:7" })).toBeVisible();
  await vi.waitFor(() => expect(screen.container.querySelectorAll("mark")).toHaveLength(2));
  expect(screen.container.querySelector("mark")?.parentElement?.parentElement?.textContent).toBe(
    "src/read.ts:7:let mode = modeName",
  );
  expect(screen.container.querySelector("script")).toBeNull();
  expect(document.body.dataset.ran).toBeUndefined();
});

it("wraps long command output while keeping the original text", async () => {
  const text = `result   ${"x".repeat(220)}`;
  await using screen = await render(
    <div style={{ width: 240 }}>
      <ExpandedOutput text={text} command="node script.js" running />
    </div>,
  );
  const column = screen.container.firstElementChild!;
  expect(column.scrollWidth).toBe(column.clientWidth);
  expect(column.textContent).toContain(text);
});

it("colors the full test counts when terminal output is expanded", async () => {
  await using screen = await render(
    <TerminalSessionContext value>
      <ExpandedOutput text={"1 passed, 0 failed\n2 passed, 1 failed"} command="npm test" />
    </TerminalSessionContext>,
  );
  await expect.element(screen.getByText("1 passed", { exact: true })).toHaveClass("text-success");
  await expect
    .element(screen.getByText("0 failed", { exact: true }))
    .toHaveClass("text-muted-foreground");
  await expect
    .element(screen.getByText("1 failed", { exact: true }))
    .toHaveClass("text-destructive");
});

it("links plausible file locations without linking runtime names", async () => {
  const text = [
    "Node.js v26.0.0",
    "    at run (node:internal/modules/run_main:12:3)",
    "    at file:///workspace/example/[eval1]:1:14",
    "See /workspace/example.txt, src/read.ts, and 2026.test.ts:8.",
    "Ignore missing.ts and Node.js. Progress 2/3.",
  ].join("\n");
  await using screen = await render(<ExpandedOutput text={text} cwd="/workspace" />);
  await vi.waitFor(() => {
    expect([...screen.container.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
      "file:///workspace/example/[eval1]:1:14",
      "/workspace/example.txt",
      "src/read.ts",
      "2026.test.ts:8",
    ]);
  });
  expect(screen.container.textContent).toContain(text);
});

it.each([
  {
    kind: "trace",
    text: "TypeError: missing input\n    at run (webpack:///src/generated.ts:12:3)\n    at load (file:///workspace/main.ts:1:2)",
    links: ["file:///workspace/main.ts:1:2"],
  },
  {
    kind: "search",
    text: "example.com:12: unrelated\nmain.ts:8: found",
    links: ["main.ts:8"],
  },
])("applies the same path rules to $kind output", async ({ kind, text, links }) => {
  await using screen = await render(<ExpandedOutput text={text} cwd="/workspace" />);
  await vi.waitFor(() => {
    expect(
      screen.container.querySelector("[data-output-view]")?.getAttribute("data-output-view"),
    ).toBe(kind);
    expect([...screen.container.querySelectorAll("a")].map((link) => link.textContent)).toEqual(
      links,
    );
  });
});

it("uses the command block surface behind Raw and Copy", async () => {
  await using screen = await render(
    <div data-terminal-look="">
      <WorkLogBlock>
        <ShellCommandBlock command="git status">
          <ExpandedOutput text="working tree clean" />
        </ShellCommandBlock>
      </WorkLogBlock>
    </div>,
  );
  const toolbar = screen.getByRole("button", { name: "Raw" }).element().parentElement!;
  const block = screen.getByRole("region", { name: "Output" }).element().parentElement!;
  const workLog = screen.container.querySelector("[data-work-log-block]")!;
  expect(getComputedStyle(toolbar).backgroundColor).toBe(getComputedStyle(block).backgroundColor);
  expect(getComputedStyle(toolbar).backgroundColor).toBe(getComputedStyle(workLog).backgroundColor);
});
