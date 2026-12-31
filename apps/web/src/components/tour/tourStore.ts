import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import { readThreadShells } from "../../state/entities";
import { nextStep, placeAfter, type TourFact, type TourPlace, TOUR_STEPS } from "./tour.logic";

const TOUR_KEY = "fox:sample-tour:v1";
const OFFER_KEY = "fox:sample-tour-offered:v1";

const Tour = Schema.NullOr(
  Schema.Struct({
    environmentId: EnvironmentId,
    projectId: ProjectId,
    hasGit: Schema.Boolean,
    /** A recorded run answers instead of an agent of the person. */
    example: Schema.Boolean,
    step: Schema.Literals(TOUR_STEPS),
    part: Schema.Number,
    /** The chats of the sample when this part began, so that a new one stands out. */
    chats: Schema.Array(ThreadId),
    /** The chat in which the agent looks for the error. */
    chat: Schema.NullOr(ThreadId),
    isOpen: Schema.Boolean,
  }),
);
export type Tour = NonNullable<typeof Tour.Type>;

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
    : { ...tour, ...place, chats: chatsOf(tour).map(({ id }) => id) };

/** Says what the person just did. Costs nothing while no walk is open. */
export function tellTour(fact: TourFact) {
  const tour = readTour();
  if (tour?.isOpen) saveTour(goTo(tour, placeAfter(tour, fact, tour.hasGit)));
}

export const skipTourStep = () => change((tour) => goTo(tour, nextStep(tour.step, tour.hasGit)));
export const closeTour = () => change((tour) => ({ ...tour, isOpen: false }));
export const openTour = () => change((tour) => ({ ...tour, isOpen: true }));
export const rememberTourChat = (chat: ThreadId) => change((tour) => ({ ...tour, chat }));

/** False once the sample was offered in setup, tried, or waved away. */
export function useTourOffer(): readonly [boolean, () => void] {
  const [wasOffered, setWasOffered] = useLocalStorage(OFFER_KEY, false, Schema.Boolean);
  return [!wasOffered, () => setWasOffered(true)];
}
export const markTourOffered = () =>
  writeLocalStorageValue(OFFER_KEY, true, false, Schema.Boolean, { keepRejected: true });
