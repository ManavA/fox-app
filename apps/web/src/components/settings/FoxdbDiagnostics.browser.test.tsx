import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { FoxdbDiagnosticRows } from "./FoxdbDiagnostics";

it("shows the detected version, distinct index states, and fixes", async () => {
  await using screen = await render(
    <FoxdbDiagnosticRows
      diagnostics={{
        version: { state: "too-old", path: "/bin/fox", version: "0.2.9" },
        daemon: "stopped",
        projectIndex: "indexed",
        worktreeIndex: "unindexed",
        claudeMcp: "disabled",
        codexMcp: "automatic",
        foxDev: "disabled",
        codexFoxDev: "missing",
      }}
    />,
  );
  await expect.element(screen.getByText("/bin/fox", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("0.2.9", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Indexed", { exact: true })).toBeVisible();
  await expect
    .element(
      screen.getByText("Use a FoxDB MCP tool from this folder copy to index it.", { exact: true }),
    )
    .toBeVisible();
});

it("explains the current project index and lets the user try a question", async () => {
  const onAsk = vi.fn();
  await using screen = await render(
    <FoxdbDiagnosticRows
      onAsk={onAsk}
      diagnostics={{
        version: { state: "ok", path: "/bin/fox", version: "0.5.0" },
        daemon: "running",
        projectIndex: "indexed",
        worktreeIndex: null,
        claudeMcp: "automatic",
        codexMcp: "automatic",
        foxDev: "enabled",
        codexFoxDev: "installed",
      }}
    />,
  );
  await expect.element(screen.getByText(/This project’s code is indexed/)).toBeVisible();
  await screen.getByRole("button", { name: "Where does this project start?" }).click();
  expect(onAsk).toHaveBeenCalledWith("Where does this project start?");
});
