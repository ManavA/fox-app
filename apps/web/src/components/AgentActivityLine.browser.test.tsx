import { expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { AgentActivityText } from "./AgentActivityLine";

it("shows the same inner command as the chat", async () => {
  await using screen = await render(
    <AgentActivityText
      line={{ kind: "command", text: "/bin/zsh -lc 'cat hello.py'", output: "4" }}
    />,
  );
  await expect
    .element(screen.getByTestId("agent-activity-line"))
    .toHaveTextContent("$ cat hello.py · 4");
});

it("shows the chat label for a tool from the direct server", async () => {
  await using screen = await render(
    <AgentActivityText line={{ kind: "tool", text: "t3-code-direct.delegate_task" }} />,
  );
  await expect
    .element(screen.getByTestId("agent-activity-line"))
    .toHaveTextContent("Delegating a child task");
});

it("shows the start of a loop in the short form", async () => {
  const text = "/bin/zsh -lc 'for i in $(seq 1 90); do echo step $i; sleep 1; done'";
  await using screen = await render(
    <AgentActivityText condensed line={{ kind: "command", text }} />,
  );
  await expect
    .element(screen.getByTestId("agent-activity-line"))
    .toHaveTextContent("for i in $(seq 1 90); do echo step $i; sleep 1; done");
});
