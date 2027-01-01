import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { readThreadShells, waitForProject } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { samplePlan, sampleProblem } from "../../state/sample";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { searchableSettingPlace } from "../settings/settingsSearch";
import { toastManager } from "../ui/toast";
import { EXAMPLE_AGENT_INSTANCE_ID } from "@t3tools/contracts/sampleProject";
import { type Feature, type FeaturePlace, featureOf, needsSample } from "./features";
import { chatsOf, closeTour, rememberSample, useTour } from "./tourStore";
import { useExampleWords } from "./useExampleWords";
import { useSampleTour } from "./useSampleTour";
import { changeShown, finishFeature, type Shown, showFeature } from "./walkthroughStore";

/** The chat of the sample that can show this place. Undefined when the person has to ask first. */
export function chatFor(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  shown: Pick<Shown, "environmentId" | "projectId">,
  place: FeaturePlace,
  tourChat: string | null | undefined,
) {
  const chats = threads
    .filter(
      (thread) =>
        thread.environmentId === shown.environmentId &&
        thread.projectId === shown.projectId &&
        thread.latestUserMessageAt !== null,
    )
    .toSorted((a, b) => b.latestUserMessageAt!.localeCompare(a.latestUserMessageAt!));
  const walked = chats.find(({ id }) => id === tourChat);
  if (place.kind !== "answer" || !place.hasChanges) return walked ?? chats[0];
  const isFix = ({ modelSelection }: (typeof chats)[number]) =>
    modelSelection.instanceId === EXAMPLE_AGENT_INSTANCE_ID && modelSelection.model === "fix";
  const ownWalk =
    walked !== undefined && walked.latestRun?.status !== "failed" ? walked : undefined;
  return ownWalk ?? chats.find(isFix);
}

export function useWalkthroughActions() {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const environmentId = usePrimaryEnvironmentId();
  const words = useExampleWords();
  const { make, openMessage, withError } = useSampleTour();
  const runPlan = useAtomCommand(samplePlan, { reportFailure: false });
  const tourChat = useTour()?.chat;

  /** Makes the sample plan, or changes the prices of its first project. */
  const askForPlan = async (shown: Shown, change: boolean) => {
    if (shown.environmentId === null) return null;
    const result = await runPlan({
      environmentId: shown.environmentId,
      input: {
        title: gt`Bring new prices into the shop`,
        task: gt`Copy the new prices file into the shop and change the calls so that the shop works with it.`,
        exampleWords: words,
        ...(change ? { change: true } : {}),
      },
    });
    if (result._tag === "Success") return result.value.planId;
    toastManager.add({
      type: "error",
      title: change ? gt`The prices were not changed` : gt`The sample plan could not be made`,
      description: m(sampleProblem(squashAtomCommandFailure(result))),
    });
    return null;
  };

  const openDraft = async (shown: Shown, run: "fix" | "note") => {
    if (shown.environmentId === null || shown.projectId === null) return;
    const { environmentId, projectId } = shown;
    const draft = await openMessage(
      { environmentId, projectId, example: true, draft: shown.draft },
      run,
      words[run],
    );
    changeShown({ draft });
  };

  /** Opens the page on which a step is shown. */
  const goTo = async (shown: Shown, place: FeaturePlace) => {
    switch (place.kind) {
      case "setting": {
        const { to, hash } = searchableSettingPlace(place.id);
        await router.navigate({ to, hash });
        return;
      }
      case "page":
        await router.navigate({
          to: place.to,
          ...(place.search === undefined ? {} : { search: place.search }),
        });
        return;
      case "plan": {
        const planId = shown.planId ?? (await askForPlan(shown, false));
        changeShown({ planId });
        await router.navigate({
          to: "/workflows",
          search: shown.environmentId === null ? {} : { env: shown.environmentId },
        });
        return;
      }
      case "message":
        return openDraft(shown, place.run === "note" ? "note" : "fix");
      case "chat":
      case "answer": {
        if (shown.environmentId === null) return;
        const chat = chatFor(readThreadShells(), shown, place, tourChat);
        if (chat === undefined) return openDraft(shown, "fix");
        await router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(shown.environmentId, chat.id)),
        });
      }
    }
  };

  const open = async (feature: Feature) => {
    closeTour();
    let shown: Shown = {
      id: feature.id,
      step: 0,
      environmentId,
      projectId: null,
      chats: [],
      draft: null,
      planId: null,
    };
    if (environmentId !== null && feature.steps.some(needsSample)) {
      const made = await make(environmentId, { example: true });
      const places = feature.steps.map(({ place }) => place);
      const needsGit = places.some(
        (place) => place.kind === "plan" || (place.kind === "answer" && place.hasChanges),
      );
      const problem =
        typeof made === "string"
          ? made
          : needsGit && !made.hasGit
            ? gt`This needs Git, which is not on this computer.`
            : null;
      if (typeof made === "string" || problem !== null) {
        toastManager.add({ type: "error", title: gt`Sample project`, description: problem });
        return;
      }
      const { projectId } = made;
      rememberSample({ environmentId, projectId });
      await waitForProject(scopeProjectRef(environmentId, projectId));
      shown = {
        ...shown,
        projectId,
        chats: chatsOf({ environmentId, projectId }).map(({ id }) => id),
      };
      const asksToFix = places.some(
        (place) =>
          (place.kind === "message" && place.run === "fix") ||
          (place.kind === "answer" &&
            chatFor(readThreadShells(), shown, place, tourChat) === undefined),
      );
      if (asksToFix && (await withError(environmentId, made, true)) === null) return;
    }
    showFeature(shown);
    await goTo(shown, feature.steps[0].place);
  };

  const backToList = () => router.navigate({ to: "/walkthrough" });
  const leave = () => {
    showFeature(null);
    return backToList();
  };
  const next = async (shown: Shown) => {
    const step = featureOf(shown.id)?.steps[shown.step + 1];
    if (step === undefined) {
      finishFeature(shown.id);
      return backToList();
    }
    const following = { ...shown, step: shown.step + 1, draft: null };
    changeShown(following);
    await goTo(following, step.place);
  };

  const back = async (shown: Shown) => {
    const before = { ...shown, step: shown.step - 1, draft: null };
    changeShown(before);
    await goTo(before, featureOf(shown.id)!.steps[before.step]!.place);
  };

  return {
    open,
    back,
    goTo,
    next,
    leave,
    openDraft,
    changePrices: (shown: Shown) => askForPlan(shown, true),
  };
}
