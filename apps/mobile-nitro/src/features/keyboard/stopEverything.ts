import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  bulkQuestion,
  canStopThread,
  continuableThreads,
  continueThreads,
  type StoppedRun,
  stopThreads,
} from "@t3tools/client-runtime/state/stopped-work";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells, threadEnvironment } from "../../state/threads.ts";
import { confirmAction, showAlert } from "../../ui/uikit.ts";

/** The runs this phone stopped, until they are continued. */
const stoppedRunsAtom = Atom.make<ReadonlyArray<StoppedRun>>([]).pipe(Atom.keepAlive);

/** The chats that "Continue everything that I stopped" would continue now. */
export const stoppedChatsAtom = Atom.make((get) =>
  continuableThreads(get(stoppedRunsAtom), get(environmentThreadShells.threadShellsAtom)),
);

const command =
  <W, A, E>(atom: Parameters<typeof runAtomCommand<W, A, E>>[1]) =>
  (request: W) =>
    runAtomCommand(appAtomRegistry, atom, request, { reportFailure: false });

const names = (threads: ReadonlyArray<{ readonly title: string }>) =>
  threads.map(({ title }) => title).join(", ");

export async function stopEverything(): Promise<void> {
  const running = appAtomRegistry
    .get(environmentThreadShells.threadShellsAtom)
    .filter(canStopThread);
  if (running.length === 0) {
    void showAlert(m(msg("No agent is running.")), "");
    return;
  }
  const question = bulkQuestion("stop", running, m);
  const confirmed = await confirmAction({
    title: question.title,
    message: question.names.join("\n"),
    actionTitle: m(msg("Stop")),
    destructive: true,
  });
  if (!confirmed) return;
  const { stopped, failed } = await stopThreads(
    running,
    command(threadEnvironment.interruptTurn),
    () => appAtomRegistry.get(environmentThreadShells.threadShellsAtom),
  );
  appAtomRegistry.set(stoppedRunsAtom, [...appAtomRegistry.get(stoppedRunsAtom), ...stopped]);
  if (failed.length > 0) void showAlert(m(msg`Could not stop ${{ names: names(failed) }}`), "");
}

export async function continueEverything(): Promise<void> {
  const threads = appAtomRegistry.get(stoppedChatsAtom);
  if (threads.length === 0) return;
  const question = bulkQuestion("continue", threads, m);
  const confirmed = await confirmAction({
    title: question.title,
    message: question.names.join("\n"),
    actionTitle: m(msg("Continue")),
  });
  if (!confirmed) return;
  const { failed } = await continueThreads(threads, {
    newId: randomUUID,
    startTurn: command(threadEnvironment.startTurn),
    resumeQueue: command(threadEnvironment.resumeThreadQueue),
  });
  if (failed.length > 0) void showAlert(m(msg`Could not continue ${{ names: names(failed) }}`), "");
}
