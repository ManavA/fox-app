import { expect, it } from "vite-plus/test";
import { approvalCommandText } from "./approvalCommand.ts";

it.each([
  ["/bin/zsh -lc 'echo hi'  ", "echo hi"],
  ['/bin/bash -lc \'printf "%s" "$HOME"\'', 'printf "%s" "$HOME"'],
  ["/bin/bash -lc 'echo '\\''ok'\\'''", "echo 'ok'"],
  [`/bin/bash -lc 'echo '"'"'ok'"'"''`, "echo 'ok'"],
  ['/bin/zsh -lc "echo hi"', "echo hi"],
])("displays a literal shell script from %s", (wrapped, script) => {
  expect(approvalCommandText(wrapped)).toBe(script);
});

it.each([
  "/bin/zsh -lc 'echo hi",
  '/bin/zsh -lc "echo $HOME"',
  "/bin/zsh -lc 'echo hi' arg",
  "/bin/zsh -lc 'echo hi'; echo hidden",
])("preserves the whole command when the wrapper is ambiguous: %s", (command) => {
  expect(approvalCommandText(command)).toBe(command);
});
