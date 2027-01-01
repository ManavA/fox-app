import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { SAVED_PROMPT_PLACES } from "@t3tools/client-runtime/state/saved-prompt-questions";
import { useGT, useMessages } from "gt-react";
import {
  BookmarkIcon,
  CalendarClockIcon,
  CircleHelpIcon,
  FlagIcon,
  FootprintsIcon,
  GitCompareIcon,
  LayoutGridIcon,
  MessageSquareTextIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";

import { useComposerHandleContext } from "../composerHandleContext";
import { runMainWindowCommand } from "../shortcuts/dispatcher";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useMemoryOffered } from "../state/memory";
import { savedPromptsOfferedAtom, useSavedPrompts } from "../state/savedPrompts";
import { applyPrompt, openPromptDialog } from "./prompts/promptDialogStore";
import { readPromptTarget } from "./prompts/promptTarget";
import { readRaceChooser } from "./chat/raceChooser";
import { useSampleOffered } from "../state/sample";
import { useSample } from "./tour/tourStore";
import { useSampleTour } from "./tour/useSampleTour";
import { useOpenHelp } from "./help/useHelpItems";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";

/** Daily things that people look for by what they do, not by where they are. */
export function useCommandPaletteEverydayItems(
  afterClose: (run: () => void) => void,
  /** The side list asks for nothing until a person types there. */
  searching = true,
): CommandPaletteActionItem[] {
  const gt = useGT();
  const m = useMessages();
  const composer = useComposerHandleContext();
  const navigate = useNavigate();
  const openHelp = useOpenHelp();
  const { shownTarget } = useShownThreadRouteTarget();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const memoryOffered = useMemoryOffered(primaryEnvironmentId);
  const sampleOffered = useSampleOffered(primaryEnvironmentId);
  const { start, removeSample } = useSampleTour();
  const sampleEnvironmentId = useSample()?.environmentId;
  const chooseRace = readRaceChooser();
  const promptTarget = readPromptTarget();
  const promptsOffered = useAtomValue(savedPromptsOfferedAtom(primaryEnvironmentId));
  const prompts = useSavedPrompts(
    promptTarget?.place.environmentId ?? null,
    promptTarget?.place.projectId ?? null,
    searching,
  );
  const items: CommandPaletteActionItem[] = [
    {
      kind: "action",
      value: "action:scheduled-tasks",
      searchTerms: ["scheduled tasks"],
      title: gt`Scheduled tasks`,
      icon: <CalendarClockIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/scheduled-tasks" });
      },
    },
    {
      kind: "action",
      value: "action:help",
      searchTerms: ["help"],
      title: gt`Help`,
      icon: <CircleHelpIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await openHelp();
      },
    },
  ];
  items.push({
    kind: "action",
    value: "action:features",
    searchTerms: ["walkthrough", "features", "what can fox do", "discover", "learn fox"],
    title: gt`See what else Fox can do`,
    description: gt`One card for each part, shown in the app`,
    icon: <LayoutGridIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/walkthrough" });
    },
  });
  if (primaryEnvironmentId !== null && sampleOffered) {
    items.push({
      kind: "action",
      value: "action:sample",
      searchTerms: ["sample project", "tour", "walkthrough", "example", "tutorial"],
      title: gt`Show the walkthrough`,
      description: gt`On a sample project, about one minute`,
      icon: <FootprintsIcon className={ITEM_ICON_CLASS} />,
      run: async () => afterClose(() => void start(primaryEnvironmentId)),
    });
  }
  if (sampleEnvironmentId !== undefined) {
    items.push({
      kind: "action",
      value: "action:remove-sample",
      searchTerms: ["remove sample", "delete sample", "remove example", "sample project"],
      title: gt`Remove the sample`,
      icon: <Trash2Icon className={ITEM_ICON_CLASS} />,
      run: async () => afterClose(() => void removeSample(sampleEnvironmentId)),
    });
  }
  if (memoryOffered) {
    items.push({
      kind: "action",
      value: "action:memory",
      searchTerms: ["memory"],
      title: gt`Memory`,
      description: gt`What every chat knows`,
      icon: <BookmarkIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/memory" });
      },
    });
  }
  if (shownTarget) {
    items.push({
      kind: "action",
      value: "action:model-speed",
      searchTerms: ["speed", "fast", "ultrafast"],
      title: gt`Speed`,
      description: gt`How fast the model answers`,
      icon: <ZapIcon className={ITEM_ICON_CLASS} />,
      run: async () => afterClose(() => composer?.current?.openControl("composer.effort")),
    });
  }
  if (shownTarget?.kind === "server") {
    items.push({
      kind: "action",
      value: "action:show-changes",
      searchTerms: ["changes"],
      title: gt`Show changes`,
      description: gt`See and undo what the agent changed`,
      icon: <GitCompareIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "diff.toggle",
      run: async () =>
        afterClose(() => runMainWindowCommand("diff.toggle", new KeyboardEvent("keydown"))),
    });
  }
  if (chooseRace) {
    items.push({
      kind: "action",
      value: "action:race",
      searchTerms: ["race"],
      title: gt`Race agents`,
      description: gt`Give the same task to several agents`,
      icon: <FlagIcon className={ITEM_ICON_CLASS} />,
      run: async () => afterClose(chooseRace),
    });
  }
  const promptPlace =
    promptTarget?.place ??
    (promptsOffered && primaryEnvironmentId !== null
      ? { environmentId: primaryEnvironmentId, projectId: null }
      : null);
  if (promptPlace) {
    items.push({
      kind: "action",
      value: "action:saved-prompts",
      searchTerms: ["saved prompts", "save as prompt", "template", "snippet"],
      title: gt`Saved prompts`,
      icon: <MessageSquareTextIcon className={ITEM_ICON_CLASS} />,
      run: async () =>
        afterClose(() =>
          openPromptDialog({
            kind: "list",
            place: promptPlace,
            text: promptTarget?.readText() ?? "",
            onUse: promptTarget?.use ?? null,
          }),
        ),
    });
  }
  if (promptTarget) {
    for (const prompt of prompts) {
      items.push({
        kind: "action",
        value: `action:prompt:${prompt.place}:${prompt.name}`,
        searchTerms: [prompt.name, prompt.name.replaceAll("-", " ")],
        title: `/${prompt.name}`,
        description: `${m(SAVED_PROMPT_PLACES[prompt.place])} · ${prompt.text.slice(0, 200)}`,
        icon: <MessageSquareTextIcon className={ITEM_ICON_CLASS} />,
        run: async () => afterClose(() => applyPrompt(prompt, promptTarget.use)),
      });
    }
  }
  return items;
}
