import { expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { AgentActivityText } from "./AgentActivityLine";

it("shows the same inner command as the chat", async () => {
  await using screen = await render(
    <AgentActivityText line={{ kind: "command", text: "/bin/zsh -lc 'cat hello.py'" }} />,
  );
  await expect
    .element(screen.getByTestId("agent-activity-line"))
    .toHaveTextContent("$ cat hello.py");
});
