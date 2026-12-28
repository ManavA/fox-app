import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { selectThreadTerminalUiState, useTerminalUiStateStore } from "./terminalUiStateStore";
import { DEFAULT_THREAD_TERMINAL_ID } from "./types";

const THREAD_ID = ThreadId.make("thread-1");
const THREAD_REF = scopeThreadRef("environment-a" as never, THREAD_ID);
const layout = () =>
  selectThreadTerminalUiState(
    useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
    THREAD_REF,
  );

describe("terminalUiStateStore actions", () => {
  beforeEach(() => {
    useTerminalUiStateStore.persist.clearStorage();
    useTerminalUiStateStore.setState({
      terminalUiStateByThreadKey: {},
      serverObservationsByThreadKey: {},
      suppressedTerminalIdsByThreadKey: {},
    });
  });

  it("resets to default and clears persisted entry when closing the last terminal", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "terminal-only");
    store.closeTerminal(THREAD_REF, "terminal-only");

    expect(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey[scopedThreadKey(THREAD_REF)],
    ).toBeUndefined();
    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds,
    ).toEqual([]);
  });

  it("keeps a valid active terminal after closing an active split terminal", () => {
    const store = useTerminalUiStateStore.getState();
    store.splitTerminal(THREAD_REF, "terminal-2");
    store.splitTerminal(THREAD_REF, "terminal-3");
    store.closeTerminal(THREAD_REF, "terminal-3");

    const terminalUiState = selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      THREAD_REF,
    );
    expect(terminalUiState.activeTerminalId).toBe("terminal-2");
    expect(terminalUiState.terminalIds).toEqual(["terminal-2"]);
    expect(terminalUiState.terminalGroups).toEqual([
      { id: "group-terminal-2", terminalIds: ["terminal-2"] },
    ]);
  });

  it("does not import a closed panel terminal from stale metadata", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "term-2");
    store.closeTerminal(THREAD_REF, "term-1");

    store.reconcileTerminalIds(THREAD_REF, ["term-1", "term-2"]);

    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds,
    ).toEqual(["term-2"]);

    store.newTerminal(THREAD_REF, "term-1");
    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds,
    ).toEqual(["term-2", "term-1"]);
  });

  it("drops terminals the server stops reporting but keeps ones it has not reported yet", () => {
    const store = useTerminalUiStateStore.getState();
    store.setTerminalOpen(THREAD_REF, true);
    store.newTerminal(THREAD_REF, "term-2");
    store.newTerminal(THREAD_REF, "term-3");
    const terminalIds = () =>
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalIds;

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID, "term-2"]);
    expect(terminalIds()).toEqual([DEFAULT_THREAD_TERMINAL_ID, "term-2", "term-3"]);

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID]);
    expect(terminalIds()).toEqual([DEFAULT_THREAD_TERMINAL_ID, "term-3"]);
  });

  it("preserves a vertical split while the terminals reattach to a restarted server", () => {
    const store = useTerminalUiStateStore.getState();
    const firstSnapshot = "manager-1";
    const restartSnapshot = "manager-2";
    store.setTerminalOpen(THREAD_REF, true);
    store.splitTerminalVertical(THREAD_REF, "split");
    const beforeRestart = layout();

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID, "split"], firstSnapshot);
    store.reconcileTerminalIds(THREAD_REF, [], restartSnapshot);
    expect(layout()).toEqual(beforeRestart);

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], restartSnapshot);
    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID, "split"], restartSnapshot);
    expect(layout()).toEqual(beforeRestart);

    store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], restartSnapshot);
    expect(layout().terminalIds).toEqual([DEFAULT_THREAD_TERMINAL_ID]);
  });

  it.each([["unmounts right after the close", false]])(
    "keeps a reopened terminal when the drawer %s",
    (_case, staleReconcile) => {
      const store = useTerminalUiStateStore.getState();
      store.setTerminalOpen(THREAD_REF, true);
      store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], "manager-1");
      store.closeTerminal(THREAD_REF, DEFAULT_THREAD_TERMINAL_ID);
      if (staleReconcile) {
        store.reconcileTerminalIds(THREAD_REF, [DEFAULT_THREAD_TERMINAL_ID], "manager-1");
      }
      // The drawer is gone now, so nothing reconciles the server dropping the terminal.
      store.ensureTerminal(THREAD_REF, DEFAULT_THREAD_TERMINAL_ID, { open: true });
      store.reconcileTerminalIds(THREAD_REF, [], "manager-1");

      expect(layout().terminalOpen).toBe(true);
      expect(layout().terminalIds).toEqual([DEFAULT_THREAD_TERMINAL_ID]);
    },
  );

  it("brings a closed terminal back into its split, beside terminals opened since", () => {
    const store = useTerminalUiStateStore.getState();
    const read = () =>
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      );
    store.newTerminal(THREAD_REF, "undo-1");
    store.splitTerminalVertical(THREAD_REF, "undo-2");
    store.newTerminal(THREAD_REF, "undo-3");
    const before = read();
    store.closeTerminal(THREAD_REF, "undo-1");
    store.newTerminal(THREAD_REF, "undo-4");

    store.restoreTerminal(THREAD_REF, before, "undo-1");
    expect(read().terminalGroups).toEqual([
      {
        id: "group-undo-1",
        terminalIds: ["undo-1", "undo-2"],
        layout: { direction: "vertical", ratio: 0.5, first: "undo-1", second: "undo-2" },
      },
      { id: "group-undo-3", terminalIds: ["undo-3"] },
      { id: "group-undo-4", terminalIds: ["undo-4"] },
    ]);
    expect(read().activeTerminalId).toBe("undo-1");
  });

  it("nests splits, and keeps them and the full-size pane through a restart", async () => {
    const store = useTerminalUiStateStore.getState();
    const readGroup = () =>
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalGroups[0]!;
    store.newTerminal(THREAD_REF, "a");
    store.splitTerminal(THREAD_REF, "b");
    store.splitTerminalVertical(THREAD_REF, "c");
    const root = {
      direction: "horizontal",
      ratio: 0.7,
      first: "a",
      second: { direction: "vertical", ratio: 0.5, first: "b", second: "c" },
    } as const;
    store.setPaneLayout(THREAD_REF, "group-a", { root, zoomed: true });
    const saved = readGroup();
    expect(saved).toEqual({
      id: "group-a",
      terminalIds: ["a", "b", "c"],
      layout: root,
      zoomed: true,
    });

    await useTerminalUiStateStore.persist.rehydrate();
    store.setActiveTerminal(THREAD_REF, "b");
    expect(readGroup()).toEqual(saved);
    store.closeTerminal(THREAD_REF, "b");
    expect(readGroup()).toEqual({
      id: "group-a",
      terminalIds: ["a", "c"],
      layout: { ...root, second: "c" },
      zoomed: true,
    });
  });

  it("opens a tab for a split past four panes", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "1");
    for (const id of ["2", "3", "4", "5"]) store.splitTerminal(THREAD_REF, id);
    expect(
      selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        THREAD_REF,
      ).terminalGroups.map((group) => group.terminalIds),
    ).toEqual([["1", "2", "3", "4"], ["5"]]);
  });

  it("moves a running drawer pane to its own tab without replacing its session", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "one");
    store.splitTerminal(THREAD_REF, "two");
    store.moveTerminalToTab(THREAD_REF, "one");
    expect(layout().terminalGroups.map(({ terminalIds }) => terminalIds)).toEqual([
      ["two"],
      ["one"],
    ]);
    expect(layout().activeTerminalId).toBe("one");
    store.moveTerminalToTab(THREAD_REF, "one");
    expect(layout().terminalGroups).toHaveLength(2);
  });

  it("lets a full drawer tab swap a pane with another tab without adding a fifth pane", () => {
    const store = useTerminalUiStateStore.getState();
    store.newTerminal(THREAD_REF, "other");
    store.newTerminal(THREAD_REF, "one");
    for (const id of ["two", "three", "four"]) store.splitTerminal(THREAD_REF, id);
    store.dropTerminalPane(THREAD_REF, "other", "one", "left");
    expect(layout().terminalGroups.map(({ terminalIds }) => terminalIds)).toEqual([
      ["other"],
      ["one", "two", "three", "four"],
    ]);
    store.dropTerminalPane(THREAD_REF, "other", "one", "swap");
    expect(layout().terminalGroups.map(({ terminalIds }) => terminalIds)).toEqual([
      ["one"],
      ["other", "two", "three", "four"],
    ]);
    expect(layout().activeTerminalId).toBe("other");
  });
});
