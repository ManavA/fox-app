import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { createTaughtTasksEnvironmentAtoms } from "@t3tools/client-runtime/state/taught-tasks";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SavedTask } from "@t3tools/contracts/taughtTasks";
import { create } from "zustand";

import { connectionAtomRuntime } from "../connection/runtime";
import { useServerConfigs } from "./entities";

export const taughtTasksEnvironment = createTaughtTasksEnvironmentAtoms(connectionAtomRuntime);

export interface TaughtTaskView {
  /** A new one for each time something is opened. */
  readonly id: number;
  readonly environmentId: EnvironmentId;
  /** What was opened: a new recording, the steps of a saved task, or its run. */
  readonly open: "teach" | "edit" | "run";
  readonly task: SavedTask | null;
}

export const useTaughtTaskView = create<{ readonly view: TaughtTaskView | null }>(() => ({
  view: null,
}));

let views = 0;
export const openTaughtTask = (view: Omit<TaughtTaskView, "id">) =>
  useTaughtTaskView.setState({ view: { ...view, id: ++views } });
export const closeTaughtTask = () => useTaughtTaskView.setState({ view: null });

export const useTeachesTasks = (environmentId: EnvironmentId | null) =>
  useServerConfigs().get(environmentId as EnvironmentId)?.environment.capabilities.taughtTasks ===
  true;

/** What the computer said about a command that it refused. */
export function taskProblem<E>(
  result: Extract<AtomCommandResult<unknown, E>, { readonly _tag: "Failure" }>,
) {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error && "code" in error && error.message !== "" ? error.message : null;
}
