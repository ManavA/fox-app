import { expect, it } from "vite-plus/test";

import { offerPromptTarget, readPromptTarget } from "./promptTarget";

const field = (name: string) => {
  const element = document.createElement("form");
  const input = element.appendChild(document.createElement("input"));
  document.body.append(element);
  const use = () => {};
  const offer = () =>
    offerPromptTarget({
      field: element,
      place: { environmentId: name, projectId: null } as never,
      readText: () => name,
      use,
    });
  return { input, offer, [Symbol.dispose]: () => element.remove() };
};

it("gives a prompt to the message field that was used last", () => {
  using main = field("main");
  using side = field("side");
  const shown = () => readPromptTarget()?.readText();
  const closeMain = main.offer();
  const closeSide = side.offer();
  expect(shown()).toBe("side");
  main.input.focus();
  // The search field takes the focus while it is open.
  main.input.blur();
  expect(shown()).toBe("main");
  closeSide();
  expect(shown()).toBe("main");
  const closeAgain = side.offer();
  side.input.focus();
  closeAgain();
  expect(shown()).toBe("main");
  closeMain();
  expect(shown()).toBeUndefined();
});
