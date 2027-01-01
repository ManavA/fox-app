import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import { readThreadShells } from "../../state/entities";
import {
  nextStep,
  placeAfter,
  stepBefore,
  type TourFact,
  type TourPlace,
  TOUR_STEPS,
} from "./tour.logic";

const TOUR_KEY = "fox:sample-tour:v2";
const OFFER_KEY = "fox:sample-tour-offered:v1";

const Tour = Schema.NullOr(
  Schema.Struct({
    environmentId: EnvironmentId,
    projectId: ProjectId,
    /** The steps of this walk, fixed when it began. */
    steps: Schema.Array(Schema.Literals(TOUR_STEPS)),
    /** A recorded run answers instead of an agent of the person. */
    example: Schema.Boolean,
    step: Schema.Literals(TOUR_STEPS),
    part: Schema.Number,
    /** The chats of the sample when this part began, so that a new one stands out. */
    chats: Schema.Array(ThreadId),
    /** The chat in which the agent looks for the error. */
    chat: Schema.NullOr(ThreadId),
    /** The new chat of this part, with its message ready. */
    draft: Schema.NullOr(Schema.String),
    isOpen: Schema.Boolean,
  }),
);
export type Tour = NonNullable<typeof Tour.Type>;

/** A sample without a walk: from a card, or from the longer first walk, whose steps are gone. */
const OLD_TOUR_KEY = "fox:sample-tour:v1";
const OldTour = Schema.NullOr(
  Schema.Struct({ environmentId: EnvironmentId, projectId: ProjectId }),
);

/** The sample is being made or opened, so no page may offer another start. */
export const usePreparingSample = create(() => false);

/** The sample project of this device, from this walk or from the longer one before it. */
export const readSample = () => readTour() ?? readLocalStorageValue(OLD_TOUR_KEY, null, OldTour);
export const useSample = () => {
  const [old] = useLocalStorage(OLD_TOUR_KEY, null, OldTour);
  return useTour() ?? old;
};
/** Keeps in mind a sample that a card made, so that it can be removed everywhere. */
export const rememberSample = ({
  environmentId,
  projectId,
}: Pick<Tour, "environmentId" | "projectId">) => {
  const tour = readTour();
  if (tour?.environmentId === environmentId && tour.projectId === projectId) return;
  saveTour(null);
  writeLocalStorageValue(OLD_TOUR_KEY, { environmentId, projectId }, null, OldTour, {
    keepRejected: true,
  });
};
export const forgetSample = () => {
  saveTour(null);
  writeLocalStorageValue(OLD_TOUR_KEY, null, null, OldTour, { keepRejected: true });
};

export const useTour = () => useLocalStorage(TOUR_KEY, null, Tour)[0];
export const readTour = () => readLocalStorageValue(TOUR_KEY, null, Tour);
export const saveTour = (tour: Tour | null) =>
  writeLocalStorageValue(TOUR_KEY, tour, null, Tour, { keepRejected: true });

const change = (update: (tour: Tour) => Tour) => {
  const tour = readTour();
  if (tour !== null) saveTour(update(tour));
};

export const chatsOf = ({ environmentId, projectId }: Pick<Tour, "environmentId" | "projectId">) =>
  readThreadShells().filter(
    (thread) => thread.environmentId === environmentId && thread.projectId === projectId,
  );

const goTo = (tour: Tour, place: TourPlace): Tour =>
  place.step === tour.step && place.part === tour.part
    ? tour
    : { ...tour, ...place, draft: null, chats: chatsOf(tour).map(({ id }) => id) };

/** Says what the person just did. Costs nothing while no walk is open. */
export function tellTour(fact: TourFact) {
  const tour = readTour();
  if (tour?.isOpen) saveTour(goTo(tour, placeAfter(tour, fact, tour.steps)));
}

export const askFirst = () => change((tour) => goTo(tour, { step: "ask", part: 0 }));
export const nextTourStep = () => change((tour) => goTo(tour, nextStep(tour.step, tour.steps)));
export const lastTourStep = () =>
  change((tour) => {
    const step = stepBefore(tour.step, tour.steps);
    return step === null ? tour : goTo(tour, { step, part: 0 });
  });
export const closeTour = () => change((tour) => ({ ...tour, isOpen: false }));
export const openTour = () => change((tour) => ({ ...tour, isOpen: true }));
export const rememberTourDraft = (draft: string | null) => change((tour) => ({ ...tour, draft }));
export const rememberTourChat = (chat: ThreadId) => change((tour) => ({ ...tour, chat }));

/** False once the sample was offered in setup, tried, or waved away. */
export function useTourOffer(): readonly [boolean, () => void] {
  const [wasOffered, setWasOffered] = useLocalStorage(OFFER_KEY, false, Schema.Boolean);
  return [!wasOffered, () => setWasOffered(true)];
}
export const markTourOffered = () =>
  writeLocalStorageValue(OFFER_KEY, true, false, Schema.Boolean, { keepRejected: true });
