import { useRouter } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  EXAMPLE_AGENT_INSTANCE_ID,
  type ExampleRun,
  type SampleProject,
} from "@t3tools/contracts/sampleProject";
import { useGT, useMessages } from "gt-react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { waitForProject } from "../../state/entities";
import { sampleCreate, sampleProblem, sampleRemove } from "../../state/sample";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { waitForAtomValue } from "../../state/waitForAtomValue";
import { groupWelcomeAgents } from "../../onboarding/welcomePage.logic";
import { toastManager } from "../ui/toast";
import {
  chatsOf,
  closeTour,
  markTourOffered,
  openTour,
  readTour,
  saveTour,
  type Tour,
} from "./tourStore";

/** The agents of the person that can work now, without the one that plays the example. */
export const readReadyAgents = (environmentId: EnvironmentId) =>
  groupWelcomeAgents(
    appAtomRegistry.get(providersIgnoringCheckedAtAtom(environmentId)),
    appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.settings,
    ({ instanceId }) => instanceId,
    () => true,
  ).readyCount;

const waitForExample = (environmentId: EnvironmentId) =>
  waitForAtomValue({
    registry: appAtomRegistry,
    atom: providersIgnoringCheckedAtAtom(environmentId),
    predicate: (providers) =>
      providers.some(
        ({ instanceId, status, models }) =>
          instanceId === EXAMPLE_AGENT_INSTANCE_ID && status === "ready" && models.length > 0,
      ),
    timeoutMs: 20_000,
  });

export const exampleModel = (run: ExampleRun): ModelSelection => ({
  instanceId: EXAMPLE_AGENT_INSTANCE_ID,
  model: run,
});

export function useSampleTour() {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const openThread = useNewThreadHandler();
  const create = useAtomCommand(sampleCreate, { reportFailure: false });
  const remove = useAtomCommand(sampleRemove, { reportFailure: false });

  const askAgent = async (tour: Tour) => {
    await openThread(scopeProjectRef(tour.environmentId, tour.projectId), {
      prompt: gt`Find and fix the failing test`,
      envMode: "local",
      environmentSelection: "manual",
      ...(tour.example ? { modelSelection: exampleModel("fix") } : {}),
    });
  };

  /** Makes the sample. Returns it, or the reason in words. */
  const make = async (
    environmentId: EnvironmentId,
    options: { parentPath?: string; example?: boolean; putErrorBack?: boolean } = {},
  ): Promise<SampleProject | string> => {
    const example = options.example ?? readReadyAgents(environmentId) === 0;
    const result = await create({
      environmentId,
      input: {
        ...(options.parentPath === undefined ? {} : { parentPath: options.parentPath }),
        ...(example ? { withExample: true } : {}),
        ...(options.putErrorBack ? { putErrorBack: true } : {}),
      },
    });
    if (result._tag !== "Success") return m(sampleProblem(squashAtomCommandFailure(result)));
    const sample = result.value;
    if (example) await waitForExample(environmentId);
    await waitForProject(scopeProjectRef(environmentId, sample.projectId));
    return sample;
  };

  /** Opens the first step with the message ready to send. */
  const begin = async (environmentId: EnvironmentId, sample: SampleProject, example?: boolean) => {
    const { projectId, hasGit } = sample;
    const tour: Tour = {
      environmentId,
      projectId,
      hasGit,
      example: example ?? readReadyAgents(environmentId) === 0,
      step: "ask",
      part: 0,
      chats: chatsOf({ environmentId, projectId }).map(({ id }) => id),
      chat: null,
      isOpen: true,
    };
    markTourOffered();
    await askAgent(tour);
    saveTour(tour);
  };

  const showProblem = (title: string, description: string) =>
    toastManager.add({ type: "error", title, description });

  /** Goes on where the person left, or begins, after a question when the error has to come back. */
  const start = async (environmentId: EnvironmentId) => {
    const tour = readTour();
    if (tour?.environmentId === environmentId && tour.step !== "more") {
      const sample = await make(environmentId, { example: tour.example });
      if (typeof sample === "string") return showProblem(gt`Sample project`, sample);
      if (sample.projectId === tour.projectId) {
        openTour();
        if (tour.step === "ask") await askAgent(tour);
        return;
      }
      return begin(environmentId, sample);
    }
    const again = tour?.environmentId === environmentId;
    if (
      again &&
      !(await requestConfirmDialog(
        gt`Start the sample again? This puts the error back in src/totals.js. Other files stay as they are.`,
        { confirmLabel: gt`Start again` },
      ))
    ) {
      return;
    }
    const sample = await make(environmentId, { putErrorBack: again });
    if (typeof sample === "string") return showProblem(gt`Sample project`, sample);
    await begin(environmentId, sample);
  };

  /** Plays the recorded run where the agent of the person cannot answer. */
  const playExample = async (tour: Tour) => {
    const sample = await make(tour.environmentId, { example: true, putErrorBack: true });
    if (typeof sample === "string") return showProblem(gt`Sample project`, sample);
    await begin(tour.environmentId, sample, true);
  };

  const removeSample = async (environmentId: EnvironmentId) => {
    const confirmed = await requestConfirmDialog(
      gt`Remove the sample project? This deletes its chats and the files that Fox made. Files that were added stay.`,
      { variant: "destructive", confirmLabel: gt`Remove the sample` },
    );
    if (!confirmed) return false;
    const result = await remove({ environmentId, input: {} });
    if (result._tag !== "Success") {
      showProblem(
        gt`The sample was not removed`,
        m(sampleProblem(squashAtomCommandFailure(result))),
      );
      return false;
    }
    closeTour();
    saveTour(null);
    const { keptFolder } = result.value;
    toastManager.add({
      type: "success",
      title: gt`Sample project removed`,
      ...(keptFolder === null
        ? {}
        : { description: gt`Files that were added are still in ${{ folder: keptFolder }}.` }),
    });
    await router.navigate({ to: "/" });
    return true;
  };

  return { make, begin, start, playExample, removeSample };
}
