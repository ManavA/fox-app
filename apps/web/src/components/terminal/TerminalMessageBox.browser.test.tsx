import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TerminalMessageBox } from "./TerminalMessageBox";

it("keeps IME Enter in the editor and disables sending after exit", async () => {
  const onSubmit = vi.fn();
  const onClose = vi.fn();
  const props = {
    text: "日本語",
    sendShortcut: "enter" as const,
    ready: true,
    busy: false,
    onChange: vi.fn(),
    onClose,
    onSubmit,
    onFiles: vi.fn(),
  };
  await using screen = await render(<TerminalMessageBox {...props} />);
  const editor = screen.getByRole("textbox", { name: "Terminal message" });
  await expect.element(editor).toHaveValue("日本語");
  editor
    .element()
    .dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Enter", isComposing: true }),
    );
  expect(onSubmit).not.toHaveBeenCalled();
  editor.element().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
  expect(onClose).toHaveBeenCalledOnce();
  await screen.rerender(<TerminalMessageBox {...props} ready={false} />);
  await expect.element(screen.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Copy", exact: true })).toBeEnabled();
});
