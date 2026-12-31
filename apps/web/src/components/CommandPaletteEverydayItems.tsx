import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  BookmarkIcon,
  CalendarClockIcon,
  CircleHelpIcon,
  FlagIcon,
  GitCompareIcon,
  ZapIcon,
} from "lucide-react";

import { useComposerHandleContext } from "../composerHandleContext";
import { runMainWindowCommand } from "../shortcuts/dispatcher";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useMemoryOffered } from "../state/memory";
import { readRaceChooser } from "./chat/raceChooser";
import { useOpenHelp } from "./help/useHelpItems";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";

/** Daily things that people look for by what they do, not by where they are. */
export function useCommandPaletteEverydayItems(
  afterClose: (run: () => void) => void,
): CommandPaletteActionItem[] {
  const gt = useGT();
  const composer = useComposerHandleContext();
  const navigate = useNavigate();
  const openHelp = useOpenHelp();
  const { shownTarget } = useShownThreadRouteTarget();
  const memoryOffered = useMemoryOffered(usePrimaryEnvironmentId());
  const chooseRace = readRaceChooser();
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
  return items;
}
