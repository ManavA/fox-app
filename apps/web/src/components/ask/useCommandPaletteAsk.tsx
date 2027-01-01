import { useAtomValue } from "@effect/atom-react";
import {
  type AskDoc,
  type AskKind,
  ASK_ROWS,
  buildAskIndex,
  goodRows,
  rankAsk,
  readAhead,
} from "@t3tools/client-runtime/ask";
import { asksForFailure, askTask } from "@t3tools/client-runtime/ask-intent";
import { askCandidates, joinMeaning } from "@t3tools/client-runtime/ask-meaning";
import { askPicksFor, mostPickedActions } from "@t3tools/client-runtime/ask-picks";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadSearchMatch } from "@t3tools/client-runtime/state/thread-search";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { askWords, relatedStems } from "@t3tools/shared/askWords";
import { threadRecentUse } from "@t3tools/shared/paletteSearch";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  BookOpenIcon,
  CirclePlayIcon,
  CircleStopIcon,
  EraserIcon,
  FileCode2Icon,
  FileIcon,
  GlobeIcon,
  GraduationCapIcon,
  ListIcon,
  SendIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { readComposerDraftPrompt, useComposerDraftStore } from "../../composerDraftStore";
import { requestConfirmDialog } from "../../confirmDialog";
import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import type { NewThreadHandler } from "../../hooks/useHandleNewThread";
import { runAfterCommandPalette } from "../../commandPaletteStore";
import {
  previewNavStatus,
  setActivePreviewTab,
  useActivePreviewSessions,
} from "../../previewStateStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { usePaletteThreadShells } from "../../state/entities";
import {
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteSubmenuItem,
  ITEM_ICON_CLASS,
} from "../CommandPalette.logic";
import { paletteMessageItem } from "../CommandPaletteThreadItems";
import { useRaceRequest } from "./askRequests";
import { AskRowEnd, AskSettingField } from "./AskRowParts";
import { ASK_SETTING_CONTROLS, askSettingPatch, readAskSetting } from "./askSettingControls";
import { clearAskPicks, readAskPicks, saveAskPick } from "./askPicksStore";
import { askDocsOf, askDocOf, itemName, threadDocOf } from "./askDocs";
import { askQuestion, useAskAfterPause, useAskMeaning } from "./useAskMeaning";
import { useAskSources } from "./useAskSources";
import { stoppedChatsAtom, useContinueStopped, useStopChats } from "./useStopChats";

type Item = CommandPaletteActionItem | CommandPaletteSubmenuItem;

const ASK_GROUP = "ask";
const MESSAGE_HITS = 24;
const READ_AHEAD = 50;
/** Below this, Enter opens a setting instead of changing it. */
const SURE = 0.6;
/** Rows that only open something, or ask by themselves. Any other row asks first when it is not sure. */
const OPENS =
  /^(?:thread:|terminal:|page:|help:|note:|code:|file:|skill:|task:|project|setting:|find-|chat-steps$|action:(?:new-|add-project|change-|copy-|goal$|issues|link-pull|next-agent|open-|page-changes$|help$|memory$|scheduled-tasks$|show-changes$|race$|project-settings|pull-requests|review-by-importance|search-|settings|setup|share-|stop-|theme-editor|usage|use-in-another|workflows|wrapped)|thread-action:(?:popout|copy))/u;
/** The word of the message that answers the request, so the chat opens with it in view. */
function wordInMessage(snippet: string, query: string): string {
  const asked = new Set(
    askWords(query).flatMap(({ stem, light }) => (light ? [] : [stem, ...relatedStems(stem)])),
  );
  const words = snippet.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return (
    words
      .filter((word) => askWords(word).some(({ stem }) => asked.has(stem)))
      .sort((left, right) => right.length - left.length)[0] ?? query
  );
}

interface AskInput {
  /** Empty while the field does something else, such as picking a folder. */
  readonly query: string;
  /** The text in the field, which can be ahead of `query`. */
  readonly typed: string;
  readonly actionItems: ReadonlyArray<Item>;
  readonly settingItems: ReadonlyArray<CommandPaletteActionItem>;
  readonly threadItems: ReadonlyArray<CommandPaletteActionItem>;
  readonly exactMessageItems: ReadonlyArray<CommandPaletteActionItem>;
  readonly terminalItems: ReadonlyArray<CommandPaletteActionItem>;
  readonly projectItems: ReadonlyArray<Item>;
  readonly helpItems: ReadonlyArray<CommandPaletteActionItem>;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly projectRef: ScopedProjectRef | null;
  readonly projectKey: string | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly cwd: string | null;
  /** The person moved in the list: rows keep their places from then on. */
  readonly interacted: boolean;
  readonly newThread: NewThreadHandler;
}

interface AskList {
  readonly group: CommandPaletteGroup | null;
  readonly isPending: boolean;
  readonly showsAll: boolean;
  readonly query: string;
  readonly values: ReadonlyArray<string>;
  readonly question: string;
}

const NOTHING: AskList = {
  group: null,
  isPending: false,
  showsAll: false,
  query: "",
  values: [],
  question: "",
};

/** The list on screen, readable by the next render without causing one. */
function createKeptList() {
  let list = NOTHING;
  return {
    save(next: AskList) {
      list = next;
    },
    whileTyping: (_typed: string) => list,
    held: (query: string, interacted: boolean) =>
      interacted && list.query === query ? list.values : null,
  };
}

export function useCommandPaletteAsk(input: AskInput): AskList {
  const meaning = useAskMeaning(
    input.projectRef?.environmentId ?? input.environmentIds[0] ?? null,
    input.query,
  );
  const [kept] = useState(createKeptList);
  const list = useAskList(input, meaning, kept);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Remembers what is on screen after it is.
  useEffect(() => kept.save(list), [kept, list]);
  useAskAfterPause(list.question, meaning.setQuestion);
  return list;
}

function useAskList(
  input: AskInput,
  meaning: ReturnType<typeof useAskMeaning>,
  kept: ReturnType<typeof createKeptList>,
): AskList {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { query, projectRef, projectKey, threadRef } = input;
  const searching = query.trim().length > 0;
  const wantsFailure = asksForFailure(query);
  const threads = usePaletteThreadShells();
  const openThread = threads.find(
    ({ environmentId, id }) =>
      environmentId === threadRef?.environmentId && id === threadRef.threadId,
  );
  const sources = useAskSources({
    query,
    threadExists: openThread !== undefined,
    environmentIds: input.environmentIds,
    projectRef,
    threadRef,
    cwd: input.cwd,
    wantsFailure,
  });
  const previews = useActivePreviewSessions();
  const stopChats = useStopChats();
  const continueStopped = useContinueStopped();
  const stoppedCount = useAtomValue(stoppedChatsAtom).length;
  const [allFor, setAllFor] = useState<string | null>(null);

  const settingDocs = askDocsOf(input.settingItems, "setting");
  // Of equal answers the chat used last comes first.
  const threadItems = input.threadItems.toSorted(
    (left, right) =>
      (right.threadSearch ? threadRecentUse(right.threadSearch) : 0) -
      (left.threadSearch ? threadRecentUse(left.threadSearch) : 0),
  );
  const threadDocs = threadItems.map(threadDocOf);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Work ahead of the first key, outside render.
  useEffect(() => {
    let at = 0;
    let timer = 0;
    // Slices short enough to type between.
    const next = () => {
      readAhead(threadDocs.slice(at, at + READ_AHEAD));
      at += READ_AHEAD;
      if (at < threadDocs.length) timer = window.setTimeout(next, 0);
    };
    timer = window.setTimeout(next, 0);
    return () => window.clearTimeout(timer);
  }, [threadDocs]);

  if (!searching) return NOTHING;
  // The field changed and the list did not yet: this pass only draws the letter.
  if (input.typed !== query) return kept.whileTyping(input.typed);

  const picks = readAskPicks();
  const items = new Map<string, { readonly item: Item; readonly kind: AskKind }>();
  const docs = new Map<string, AskDoc>();
  const add = (item: Item, kind: AskKind, doc: AskDoc) => {
    items.set(item.value, { item, kind });
    docs.set(item.value, doc);
  };
  const addAll = (list: ReadonlyArray<Item>, kind: AskKind) => {
    for (const item of list) if (!item.disabled) add(item, kind, askDocOf(item, kind));
  };

  addAll(input.actionItems, "action");
  addAll(input.projectItems, "project");
  addAll(input.terminalItems, "terminal");
  for (const item of input.helpItems) {
    // The typed words stand in the page, so they are no name of it.
    add(item, "help", { ...askDocOf(item, "help"), names: [] });
  }
  input.settingItems.forEach((item, at) => add(item, "setting", settingDocs[at]!));
  threadItems.forEach((item, at) => add(item, "chat", threadDocs[at]!));

  const stopItem = (
    value: string,
    title: string,
    list: ReadonlyArray<EnvironmentThreadShell>,
  ): CommandPaletteActionItem => ({
    kind: "action",
    value,
    title,
    searchTerms: [title],
    icon: <CircleStopIcon className={ITEM_ICON_CLASS} />,
    run: async () => runAfterCommandPalette(() => void stopChats(list)),
  });
  addAll([stopItem("action:stop-everything", gt`Stop everything`, threads)], "action");
  if (stoppedCount > 0) {
    addAll(
      [
        {
          kind: "action",
          value: "action:continue-stopped",
          title: gt`Continue everything that I stopped`,
          description: String(stoppedCount),
          searchTerms: ["continue all", "resume all", "go on", "start again"],
          icon: <CirclePlayIcon className={ITEM_ICON_CLASS} />,
          run: async () => runAfterCommandPalette(() => void continueStopped()),
        },
      ],
      "action",
    );
  }
  if (openThread) {
    addAll([stopItem("action:stop-thread", gt`Stop this chat`, [openThread])], "action");
  }

  if (Object.keys(picks).length > 0) {
    addAll(
      [
        {
          kind: "action",
          value: "action:forget-picks",
          title: gt`Forget search picks`,
          searchTerms: ["clear", "reset", "search history"],
          icon: <EraserIcon className={ITEM_ICON_CLASS} />,
          run: async () => clearAskPicks(),
        },
      ],
      "action",
    );
  }

  for (const item of input.exactMessageItems) {
    const known = docs.get(item.value);
    const match = item.threadContentMatch;
    if (known && match) {
      add(item, "chat", { ...known, text: match.snippet, lift: Math.min(1, match.quality ?? 0.6) });
    }
  }
  for (const match of sources.chats.matches.slice(0, MESSAGE_HITS)) {
    addMessage(match);
  }
  function addMessage(match: EnvironmentThreadSearchMatch) {
    const value = `thread:${match.environmentId}:${match.threadId}`;
    const known = docs.get(value);
    const row = items.get(value)?.item;
    if (!known || row?.kind !== "action" || row.threadContentMatch) return;
    const word = wordInMessage(match.snippet, query);
    add(paletteMessageItem(row, match, word, messages), "chat", {
      ...known,
      text: match.snippet,
      lift: match.quality ?? 0,
    });
  }

  if (threadRef !== null) {
    const openFile = (path: string, line?: number) => async () =>
      useRightPanelStore.getState().openFile(threadRef, projectPanelPath(path), line);
    sources.code.forEach(({ name, path, line, failed }, at) => {
      const value = `code:${path}:${line}`;
      if (docs.has(value)) return;
      add(
        {
          kind: "action",
          value,
          title: name,
          description: failed ? gt`Failed · ${{ place: `${path}:${line}` }}` : `${path}:${line}`,
          searchTerms: [],
          icon: <FileCode2Icon className={ITEM_ICON_CLASS} />,
          run: openFile(path, line),
        },
        "code",
        {
          id: value,
          kind: "code",
          title: name,
          text: path,
          lift: 1 / (1 + at / 4),
          failing: failed,
        },
      );
    });
    sources.files.forEach(({ path }, at) => {
      const value = `file:${path}`;
      const title = path.split("/").at(-1)!;
      add(
        {
          kind: "action",
          value,
          title,
          description: path,
          searchTerms: [],
          icon: <FileIcon className={ITEM_ICON_CLASS} />,
          run: openFile(path),
        },
        "file",
        { id: value, kind: "file", title, text: path, lift: 0.8 / (1 + at / 4) },
      );
    });
    const preview = previews[scopedThreadKey(threadRef)];
    for (const [tabId, snapshot] of Object.entries(preview?.sessions ?? {})) {
      const status = previewNavStatus(snapshot, preview?.desktopByTabId[tabId] ?? null);
      if (status._tag === "Idle") continue;
      const value = `page:${tabId}`;
      const title = status.title || status.url;
      add(
        {
          kind: "action",
          value,
          title,
          description: status.url,
          searchTerms: [],
          icon: <GlobeIcon className={ITEM_ICON_CLASS} />,
          run: async () => {
            setActivePreviewTab(threadRef, tabId);
            useRightPanelStore.getState().openBrowser(threadRef, tabId);
          },
        },
        "page",
        { id: value, kind: "page", title, text: status.url },
      );
    }
  }

  const words = query.trim().toLowerCase();
  const isActionName = input.actionItems.some(
    (item) => !item.disabled && itemName(item).toLowerCase() === words,
  );
  const task = projectRef === null || isActionName ? null : askTask(query);

  if (projectRef !== null) {
    const fill = async (text: string) => {
      const draft = await input.newThread(projectRef, { prompt: text });
      if (!draft) return null;
      // Text the person wrote stays; the request goes under it.
      const before = readComposerDraftPrompt(draft.draftId)?.trim() ?? "";
      if (!before.includes(text)) {
        useComposerDraftStore
          .getState()
          .setPrompt(draft.draftId, before === "" ? text : `${before}\n\n${text}`);
      }
      return draft;
    };
    for (const { name, description } of sources.skills) {
      addAll(
        [
          {
            kind: "action",
            value: `skill:${name}`,
            title: name,
            description,
            searchTerms: [],
            icon: <GraduationCapIcon className={ITEM_ICON_CLASS} />,
            run: async () => void (await fill(`/${name} `)),
          },
        ],
        "skill",
      );
    }
    if (projectKey !== null) {
      for (const { handle, title } of sources.notes) {
        addAll(
          [
            {
              kind: "action",
              value: `note:${handle}`,
              title,
              searchTerms: [],
              icon: <BookOpenIcon className={ITEM_ICON_CLASS} />,
              run: () =>
                navigate({
                  to: "/projects/$projectKey",
                  params: { projectKey },
                  hash: `fox/${encodeURIComponent(projectRef.environmentId)}/${encodeURIComponent(projectRef.projectId)}/memory/${handle}`,
                }),
            },
          ],
          "note",
        );
      }
    }
    if (task) {
      items.set(`task:${task.mode}`, {
        kind: "task",
        item: {
          kind: "action",
          value: `task:${task.mode}`,
          title: task.text,
          description:
            task.mode === "race"
              ? gt`${{ count: task.agents }} agents`
              : task.mode === "plan"
                ? gt`Plan`
                : gt`New chat`,
          searchTerms: [],
          icon: <SendIcon className={ITEM_ICON_CLASS} />,
          run: async () => {
            const draft = await fill(task.text);
            if (!draft) return;
            if (task.mode === "plan") {
              useComposerDraftStore.getState().setInteractionMode(draft.draftId, "plan");
            } else if (task.mode === "race") {
              useRaceRequest.setState({
                request: { threadId: draft.threadId, agents: task.agents },
              });
            }
          },
        },
      });
    }
  }

  const picked = askPicksFor(picks, query);
  const found = rankAsk(query, buildAskIndex([...docs.values()]), {
    picked,
    task,
    limit: 30,
    weak: true,
  });
  const ranked = goodRows(found);
  const question = meaning.isOffered
    ? askQuestion(query, askCandidates(found, docs, mostPickedActions(picks)))
    : "";
  const why = new Map(found.map((row) => [row.id, row.why]));
  // A pick lifts a row by 2, but says nothing about how well the words fit.
  const sure = new Set(
    found
      .filter(({ id, score }) => score - (picked.includes(id) ? 2 : 0) >= SURE)
      .map(({ id }) => id),
  );
  const values = (
    kept.held(query, input.interacted) ?? joinMeaning(ranked, meaning.choices, ASK_ROWS)
  ).filter((value) => items.has(value));

  const rowOf = (value: string): Item => {
    const { item: found, kind } = items.get(value)!;
    const change = kind === "setting" && sure.has(value) ? settingChange(found, query) : null;
    const item = change?.item ?? withSecondStep(found);
    const reason = why.get(value);
    const pickedBefore = picked.includes(value);
    const isField = kind === "setting" && ASK_SETTING_CONTROLS[value.slice(8)] !== undefined;
    const isWide = isField || item.shortcutCommand !== undefined;
    const note = (text: string) => (isWide ? <span className="max-sm:hidden">{text}</span> : text);
    const row = {
      ...item,
      ...(item.threadContentMatch
        ? {}
        : change?.effect
          ? {
              description:
                ASK_SETTING_CONTROLS[value.slice(8)]?.kind === "size"
                  ? note(change.effect)
                  : change.effect,
            }
          : pickedBefore
            ? { description: note(gt`Picked before`) }
            : reason && (kind === "action" || kind === "setting")
              ? { description: note(reason) }
              : typeof item.description === "string" && isWide
                ? { description: note(item.description) }
                : {}),
      titleTrailingContent: (
        <AskRowEnd kind={kind}>
          {item.titleTrailingContent}
          {isField ? <AskSettingField id={value.slice(8)} title={itemName(item)} /> : null}
        </AskRowEnd>
      ),
    };
    if (row.kind === "submenu") return row;
    return {
      ...row,
      run: async () => {
        if (value !== "action:forget-picks") saveAskPick(query, value);
        await row.run();
      },
    };
  };

  /** Ends or deletes something: asks first, by name, whatever the settings say. */
  function withSecondStep(item: Item): Item {
    const title = openThread?.title ?? "";
    const isSafe = sure.has(item.value) || OPENS.test(item.value);
    const question =
      item.value === "thread-action:delete" && !getClientSettings().confirmThreadDelete
        ? gt`Delete chat "${{ title }}"?`
        : item.value === "action:restart-agent-session"
          ? gt`Restart the agent of "${{ title }}"?`
          : isSafe || item.value === "thread-action:delete"
            ? null
            : item.value.startsWith("thread-action:") && title !== ""
              ? `${itemName(item)}: "${title}"?`
              : `${itemName(item)}?`;
    if (question === null || item.kind !== "action") return item;
    return {
      ...item,
      run: async () =>
        runAfterCommandPalette(async () => {
          const confirmed = await requestConfirmDialog(question, {
            ...(isSafe ? { variant: "destructive" as const } : {}),
            confirmLabel: itemName(item),
          });
          if (confirmed) await item.run();
        }),
    };
  }

  /** The row that changes a setting, with what Enter will do to it. */
  function settingChange(
    item: Item,
    asked: string,
  ): { readonly item: Item; readonly effect: string | null } | null {
    const id = item.value.slice("setting:".length);
    const control = ASK_SETTING_CONTROLS[id];
    if (!control || item.kind !== "action") return null;
    const change = (value: boolean | number | string) =>
      updateClientSettings(askSettingPatch(control, value));
    const state = readAskSetting(id, control, getClientSettings(), asked);
    if (state.kind === "choice" && control.kind === "choice" && state.named === null) {
      const choices: CommandPaletteSubmenuItem = {
        ...item,
        kind: "submenu",
        addonIcon: item.icon,
        groups: [
          {
            value: item.value,
            label: itemName(item),
            items: control.choices.map(({ value, label }) => ({
              kind: "action",
              value: `${item.value}:${value}`,
              title: messages(label),
              searchTerms: [messages(label)],
              icon: item.icon,
              checked: state.value === value,
              run: () => change(value),
            })),
          },
        ],
      };
      return { item: choices, effect: null };
    }
    const named =
      state.kind === "choice" && control.kind === "choice"
        ? control.choices.find(({ value }) => value === state.named)
        : undefined;
    const effect =
      state.kind === "switch"
        ? state.next
          ? gt`Turn on`
          : gt`Turn off`
        : state.kind === "size"
          ? gt`Set to ${{ value: `${state.next} px` }}`
          : named
            ? gt`Set to ${{ value: messages(named.label) }}`
            : null;
    const row: CommandPaletteActionItem = {
      ...item,
      keepOpen: true,
      run: async () => {
        const now = readAskSetting(id, control, getClientSettings(), asked);
        if (now.kind === "choice") {
          if (now.named !== null) await change(now.named);
        } else await change(now.next);
      },
    };
    return { item: row, effect };
  }

  const showsAll = allFor === query;
  return {
    query,
    values,
    question,
    showsAll,
    isPending: sources.chats.isPending,
    group: {
      value: ASK_GROUP,
      label: gt`Best matches`,
      items: [
        ...values.map(rowOf),
        ...(showsAll
          ? []
          : [
              {
                kind: "action" as const,
                value: "ask:all",
                title: gt`Show all results`,
                searchTerms: [],
                icon: <ListIcon className={ITEM_ICON_CLASS} />,
                keepOpen: true,
                run: async () => setAllFor(query),
              },
            ]),
      ],
    },
  };
}
