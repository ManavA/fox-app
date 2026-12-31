import type { ProviderOptionDescriptor, ProviderOptionSelection } from "@t3tools/contracts/model";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useState } from "react";
import { createPortal } from "react-dom";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { PortalContainerContext } from "../ui/portal-container";
import {
  ComposerEffortColumn,
  ComposerPickerFooter,
  describeComposerEffort,
} from "./ComposerModelEffort";
import type { TraitsSelectionInput } from "./TraitsPicker";

// Shaped like Devin over ACP: its session mode comes first, and its reasoning id is its own.
const models: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "fusion",
    name: "Fusion (Claude Opus 5.5 Medium + SWE-2 High)",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "mode",
          label: "Session Mode",
          type: "select",
          currentValue: "bypass",
          options: [
            { id: "code", label: "Code" },
            { id: "plan", label: "Plan" },
            { id: "bypass", label: "Bypass Permissions" },
          ],
        },
        {
          id: "thought_level",
          label: "Thinking",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
        {
          id: "speed",
          label: "Speed",
          type: "select",
          currentValue: "standard",
          options: [
            { id: "standard", label: "Standard" },
            { id: "fast", label: "Fast" },
          ],
        },
        { id: "auto_approve", label: "Auto-approve tools", type: "boolean", currentValue: false },
      ],
    }),
  },
];

function traitsInput(
  modelOptions: ReadonlyArray<ProviderOptionSelection>,
  onModelOptionsChange: (next: ReadonlyArray<ProviderOptionSelection> | undefined) => void,
): TraitsSelectionInput {
  return {
    provider: ProviderDriverKind.make("acpRegistry"),
    instanceId: ProviderInstanceId.make("devin"),
    models,
    model: "fusion",
    modelOptions,
    onModelOptionsChange,
  };
}

function Column() {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  const traits = traitsInput(options, (next) => setOptions(next ?? []));
  return (
    <>
      <div data-model-picker-effort>
        <ComposerEffortColumn traits={traits} />
      </div>
      <p role="status">{describeComposerEffort(traits, "bars", "sm").suffix}</p>
    </>
  );
}

it("draws an agent's reasoning as bars and keeps its mode out of the levels", async () => {
  await using screen = await render(<Column />, { router: false }); // no routes involved
  const status = screen.getByRole("status");
  expect(status.element().querySelector("[data-composer-effort-glyph]")).not.toBeNull();
  await expect.element(status).toHaveTextContent("");

  const levels = screen.getByRole("radiogroup", { name: "Thinking" });
  await expect.element(levels.getByRole("radio")).toHaveLength(3);
  await expect.element(screen.getByRole("radio", { name: "Plan" })).not.toBeInTheDocument();

  // Up and Down walk from the levels through the option rows without opening their menus.
  await userEvent.tab();
  await expect.element(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
  const speed = screen.getByRole("button", { name: "Speed: Standard" });
  await expect.element(speed).toHaveFocus();
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("menuitemradio", { name: "Standard" })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await expect.element(speed).toHaveFocus();

  await userEvent.click(screen.getByText("Auto-approve tools"));
  await expect
    .element(screen.getByRole("switch", { name: "Auto-approve tools" }))
    .toHaveAttribute("aria-checked", "true");

  await userEvent.click(screen.getByRole("button", { name: "Session Mode: Bypass Permissions" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "Plan" }));
  await expect
    .element(screen.getByRole("button", { name: "Session Mode: Plan" }))
    .toBeInTheDocument();
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
});

it("moves between effort and option rows with arrow keys in a thread pop-out", async () => {
  const popoutWindow = window.open("about:blank", "", "popup,width=480,height=320");
  if (popoutWindow === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popoutWindow}>
        <PortalContainerContext value={popoutWindow.document.body}>
          <Column />
        </PortalContainerContext>
      </OwnerWindowContext>,
      popoutWindow.document.body,
    ),
    { router: false },
  );

  const medium = popoutWindow.document.querySelector<HTMLButtonElement>(
    '[role="radio"][aria-checked="true"]',
  );
  if (medium === null) throw new Error("expected checked Medium radio");
  medium.focus();
  expect(popoutWindow.document.activeElement).toBe(medium);

  const press = (key: string) =>
    act(async () => {
      const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
      popoutWindow.document.activeElement?.dispatchEvent(
        new PopoutKeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });

  await press("ArrowDown");
  expect(popoutWindow.document.activeElement?.textContent).toContain("High");

  await press("ArrowDown");
  expect(popoutWindow.document.activeElement?.textContent).toContain("Session Mode");

  await press("ArrowUp");
  expect(popoutWindow.document.activeElement?.textContent).toContain("High");
});

function PinnedControls({ ultracodeOnly = false }: { ultracodeOnly?: boolean }) {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  const traits = traitsInput(options, (next) => setOptions(next ?? []));
  const model = models[0]!;
  traits.models = [
    {
      ...model,
      capabilities: createModelCapabilities({
        optionDescriptors: ultracodeOnly
          ? [{ id: "ultracode", label: "Ultracode", type: "boolean", currentValue: false }]
          : [
              ...(model.capabilities?.optionDescriptors ?? []),
              {
                id: "serviceTier",
                label: "Response speed",
                type: "select",
                currentValue: "default",
                options: [
                  { id: "default", label: "Standard" },
                  { id: "priority", label: "Fast" },
                ],
              },
            ],
      }),
    },
  ];
  return (
    <div className="w-95">
      <ComposerEffortColumn traits={traits} horizontal />
      <ComposerPickerFooter traits={traits} isDefault={false} canSave onSave={() => {}} />
    </div>
  );
}

it("uses one tab stop per pinned radio group and selects adjacent options with arrows", async () => {
  await using screen = await render(<PinnedControls />, { router: false });
  const thinking = screen.getByRole("radiogroup", { name: "Thinking" });
  const speed = screen.getByRole("radiogroup", { name: "Speed" });
  await expect.element(screen.getByText(/response time|your limit/)).toBeVisible();
  await userEvent.tab();
  await expect.element(thinking.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}{ArrowRight}");
  const low = thinking.getByRole("radio", { name: "Low" });
  await expect.element(low).toHaveFocus();
  await expect.element(low).toHaveAttribute("aria-checked", "true");

  await userEvent.tab();
  await expect.element(speed.getByRole("radio", { name: "Standard" })).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  const fast = speed.getByRole("radio", { name: "Fast" });
  await expect.element(fast).toHaveFocus();
  await expect.element(fast).toHaveAttribute("aria-checked", "true");
  await userEvent.tab();
  await expect.element(screen.getByText("More options")).toHaveFocus();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(fast).toHaveFocus();
});

it("makes the Ultracode switch reachable when it is the only model option", async () => {
  await using screen = await render(<PinnedControls ultracodeOnly />, { router: false });
  await screen.getByText("More options").click();
  const ultracode = screen.getByRole("button", { name: "Ultracode" });
  await ultracode.click();
  await expect.element(ultracode).toHaveAttribute("aria-pressed", "true");
});

const SPEED = {
  id: "serviceTier",
  label: "Speed",
  type: "select" as const,
  currentValue: "default",
  options: [
    { id: "default", label: "Standard" },
    { id: "priority", label: "Fast", description: "2x speed, increased usage" },
    { id: "ultrafast", label: "Ultrafast" },
  ],
};

function SpeedPicker(props: {
  descriptors: ReadonlyArray<ProviderOptionDescriptor>;
  saved?: ReadonlyArray<ProviderOptionSelection>;
  listArrived?: boolean;
  provider?: string;
}) {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>(props.saved ?? []);
  const traits = traitsInput(options, (next) => setOptions(next ?? []));
  if (props.provider) traits.provider = ProviderDriverKind.make(props.provider);
  traits.models =
    props.listArrived === false
      ? []
      : [
          {
            ...models[0]!,
            capabilities: createModelCapabilities({ optionDescriptors: [...props.descriptors] }),
          },
        ];
  const effort = describeComposerEffort(traits, "bars", "sm");
  return (
    <div className="w-95">
      <ComposerEffortColumn traits={traits} horizontal />
      <p role="status">{effort.suffix}</p>
    </div>
  );
}

it("shows the speeds of the model, what Fast costs, and Fast in the button", async () => {
  await using screen = await render(<SpeedPicker descriptors={[SPEED]} />, { router: false });
  const speed = screen.getByRole("radiogroup", { name: "Speed" });
  expect(
    speed
      .getByRole("radio")
      .elements()
      .map((choice) => choice.textContent),
  ).toEqual(["Standard", "Fast", "Ultrafast"]);
  await expect.element(speed.getByRole("radio", { name: "Standard" })).toBeChecked();
  await expect.element(screen.getByRole("status")).toHaveTextContent("");
  await speed.getByRole("radio", { name: "Fast", exact: true }).click();
  await expect.element(screen.getByText("2x speed, increased usage")).toBeVisible();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Fast");
});

it.each([
  ["fastMode", { id: "fastMode", label: "Fast Mode", type: "boolean" as const }],
  [
    "its own speed option",
    {
      id: "speed",
      label: "Pace",
      type: "select" as const,
      currentValue: "standard",
      options: [
        { id: "standard", label: "Standard" },
        { id: "fast", label: "Fast" },
      ],
    },
  ],
])("shows the speeds of an agent that reports %s", async (_name, descriptor) => {
  await using screen = await render(<SpeedPicker descriptors={[descriptor]} />, { router: false });
  await screen
    .getByRole("radiogroup", { name: "Speed" })
    .getByRole("radio", { name: "Fast" })
    .click();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Fast");
});

it("keeps the line for a model with one speed and while the model list is on its way", async () => {
  await using one = await render(<SpeedPicker descriptors={[]} />, { router: false });
  await expect.element(one.getByText("Speed: Standard only")).toBeVisible();
  await one.rerender(<SpeedPicker descriptors={[SPEED]} listArrived={false} />);
  await expect.element(one.getByText("Speed: Standard", { exact: true })).toBeVisible();
  await one.rerender(<SpeedPicker descriptors={[SPEED]} />);
  await expect.element(one.getByRole("radiogroup", { name: "Speed" })).toBeVisible();
});

it("says in the reader's words that Fast can cost extra with Claude", async () => {
  const fast = {
    id: "fastMode",
    label: "Fast Mode",
    type: "boolean" as const,
    description: "From the server",
  };
  await using screen = await render(<SpeedPicker descriptors={[fast]} provider="claudeAgent" />, {
    router: false,
  });
  const cost = screen.getByText("Can cost extra: it draws from your usage credits.");
  await expect.element(cost).not.toBeInTheDocument();
  await screen.getByRole("radio", { name: "Fast" }).click();
  await expect.element(cost).toBeVisible();
});
