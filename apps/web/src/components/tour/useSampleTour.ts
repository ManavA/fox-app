import { useAtomValue } from "@effect/atom-react";
import type { ServerConfig } from "@t3tools/contracts/server";
import { useRouter } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  EXAMPLE_AGENT_INSTANCE_ID,
  type ExampleRun,
  type SampleProject,
} from "@t3tools/contracts/sampleProject";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react";

import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { requestConfirmDialog } from "../../confirmDialog";
import { getClientSettings } from "../../hooks/useSettings";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { waitForProject } from "../../state/entities";
import { memoryList } from "../../state/memory";
import { readEnvironmentScope } from "../../state/session";
import { sampleCreate, sampleProblem, sampleRemove } from "../../state/sample";
import { resolveDefaultProviderModelSelection } from "../../providerInstances";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { waitForAtomValue } from "../../state/waitForAtomValue";
import { groupWelcomeAgents } from "../../onboarding/welcomePage.logic";
import { useExampleWords } from "./useExampleWords";
import { tourSteps } from "./tour.logic";
import { askForNewProject } from "../newProject/newProjectStore";
import { toastManager } from "../ui/toast";
import {
  chatsOf,
  closeTour,
  markTourOffered,
  openTour,
  rememberTourDraft,
  readTour,
  saveTour,
  type Tour,
  usePreparingSample,
} from "./tourStore";

const countReady = (config: ServerConfig | null) =>
  groupWelcomeAgents(
    config?.providers,
    config?.settings,
    ({ instanceId }) => instanceId,
    () => true,
  ).readyCount;

/** The agents of the person that can work now, without the one that plays the example. */
const readReadyAgents = (environmentId: EnvironmentId) =>
  countReady(appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId)));

export const useReadyAgents = (environmentId: EnvironmentId) =>
  useAtomValue(serverEnvironment.configValueAtom(environmentId), countReady);

const FIX: ExampleRun = "fix";

const waitForExample = (environmentId: EnvironmentId) =>
  waitForAtomValue({
    registry: appAtomRegistry,
    atom: providersIgnoringCheckedAtAtom(environmentId),
    predicate: (providers) =>
      providers.some(
        ({ instanceId, status, models }) =>
          instanceId === EXAMPLE_AGENT_INSTANCE_ID &&
          status === "ready" &&
          models.some(({ slug }) => slug === FIX),
      ),
    timeoutMs: 20_000,
  });

/** Notes need FoxDB on that computer, and a person who may change them. */
const canSaveNotes = async (environmentId: EnvironmentId) => {
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  if (
    config?.environment.capabilities.memoryNotes !== true ||
    !readEnvironmentScope(environmentId, AuthAccessWriteScope)
  ) {
    return false;
  }
  return waitForAtomValue({
    registry: appAtomRegistry,
    atom: memoryList({ environmentId, input: {} }),
    predicate: AsyncResult.isSuccess,
    timeoutMs: 5_000,
  });
};

/** Tells the page behind that the sample is on its way. */
const whilePreparing =
  <Args extends unknown[], Result>(run: (...args: Args) => Promise<Result>) =>
  async (...args: Args) => {
    usePreparingSample.setState(true);
    try {
      return await run(...args);
    } finally {
      usePreparingSample.setState(false);
    }
  };

export function useSampleTour() {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const words = useExampleWords();
  const openThread = useNewThreadHandler();
  const create = useAtomCommand(sampleCreate, { reportFailure: false });
  const remove = useAtomCommand(sampleRemove, { reportFailure: false });

  /** Opens the new chat of this part again, or a new one with the message ready to send. */
  const openMessage = async (tour: Tour, run: ExampleRun, prompt: string) => {
    if (tour.draft !== null) {
      const draftId = DraftId.make(tour.draft);
      const { getComposerDraft, getDraftSession } = useComposerDraftStore.getState();
      if (getDraftSession(draftId) && getComposerDraft(draftId)?.prompt.trim()) {
        await router.navigate({ to: "/draft/$draftId", params: { draftId } });
        return tour.draft;
      }
    }
    const opened = await openThread(scopeProjectRef(tour.environmentId, tour.projectId), {
      prompt,
      envMode: "local",
      environmentSelection: "manual",
      ...(tour.example
        ? { modelSelection: { instanceId: EXAMPLE_AGENT_INSTANCE_ID, model: run } }
        : {}),
    });
    return opened?.draftId ?? null;
  };
  const askAgent = (tour: Tour) => openMessage(tour, FIX, words.fix);

  /** Opens a new chat with the field for a new project, and with an agent that is not the example. */
  const openOwnProject = async (tour: Tour) => {
    const providers = appAtomRegistry.get(providersIgnoringCheckedAtAtom(tour.environmentId));
    const modelSelection = resolveDefaultProviderModelSelection(
      providers.filter(({ instanceId }) => instanceId !== EXAMPLE_AGENT_INSTANCE_ID),
      null,
    );
    const opened = await openThread(
      scopeProjectRef(tour.environmentId, tour.projectId),
      modelSelection === null ? {} : { modelSelection },
    );
    closeTour();
    askForNewProject(opened?.draftId ?? null);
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
        ...(example ? { withExample: true, exampleWords: words } : {}),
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
  const begin = whilePreparing(
    async (environmentId: EnvironmentId, sample: SampleProject, example?: boolean) => {
      const { projectId, hasGit } = sample;
      const readyAgents = readReadyAgents(environmentId);
      const playsExample = example ?? readyAgents === 0;
      const tour: Tour = {
        environmentId,
        projectId,
        steps: tourSteps({
          hasGit,
          hasPanes: getClientSettings().windowLayout === "tabs",
          hasRoom: window.innerWidth >= 1024,
          hasTwoAgents: !playsExample && readyAgents >= 2,
          hasNotes: await canSaveNotes(environmentId),
        }),
        example: playsExample,
        step: "ask",
        part: 0,
        chats: chatsOf({ environmentId, projectId }).map(({ id }) => id),
        chat: null,
        draft: null,
        isOpen: true,
      };
      markTourOffered();
      saveTour({ ...tour, draft: await askAgent(tour) });
    },
  );

  const showProblem = (title: string, description: string) =>
    toastManager.add({ type: "error", title, description });

  /** Goes on where the person left, or begins, after a question when the error has to come back. */
  const start = whilePreparing(async (environmentId: EnvironmentId) => {
    const tour = readTour();
    if (tour?.environmentId === environmentId && tour.step !== "more") {
      const sample = await make(environmentId, { example: tour.example });
      if (typeof sample === "string") return showProblem(gt`Sample project`, sample);
      if (sample.projectId === tour.projectId) {
        openTour();
        if (tour.step === "ask") rememberTourDraft(await askAgent(tour));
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
  });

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
    saveTour(null);
    const { projectId, keptFolder } = result.value;
    if (projectId !== null) {
      useComposerDraftStore
        .getState()
        .clearProjectDraftThreadId(scopeProjectRef(environmentId, projectId));
    }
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

  return { openMessage, openOwnProject, make, begin, start, playExample, removeSample };
}
