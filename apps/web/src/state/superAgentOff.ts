import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

/** Turn offs that a server has not confirmed: `here` when this app already ended the yes it holds. */
export const superAgentOffAtom = Atom.make<ReadonlyMap<EnvironmentId, "here" | "waiting">>(
  new Map(),
).pipe(Atom.keepAlive, Atom.withLabel("super-agent-off"));

/**
 * What this page may do with the switch. `local`: this desktop app itself holds the yes, so it can
 * take it back without the server.
 */
export const superAgentSwitch = (now: {
  readonly on: boolean;
  readonly ready: boolean;
  readonly connected: boolean;
  readonly local: boolean;
  readonly mayTurnOn: boolean;
  readonly mayTurnOff: boolean;
}) => ({
  inSettings: now.connected || now.local,
  usable: now.on ? now.mayTurnOff || now.local : now.mayTurnOn && now.connected && now.ready,
});

export const makeSuperAgentOff = (registry: AtomRegistry.AtomRegistry) => {
  const mark = (id: EnvironmentId, state: "here" | "waiting" | null) => {
    const next = new Map(registry.get(superAgentOffAtom));
    if (state === null) next.delete(id);
    else next.set(id, state);
    registry.set(superAgentOffAtom, next);
  };
  return {
    /** The person's press. Gives the server's error unless the mode is off without it. */
    turnOff: async <E>(
      id: EnvironmentId,
      here: (() => Promise<void>) | undefined,
      send: () => Promise<E | null>,
    ): Promise<E | null> => {
      mark(id, "waiting");
      const ended = await here?.().then(
        () => true,
        () => false,
      );
      if (ended) mark(id, "here");
      const error = await send();
      if (error === null) mark(id, null);
      return ended ? null : error;
    },
    /** What a connected server says now. */
    heard: async <E>(id: EnvironmentId, on: boolean, send: () => Promise<E | null>) => {
      if (!registry.get(superAgentOffAtom).has(id)) return;
      if (!on || (await send()) === null) mark(id, null);
    },
    /** The person wants it on again. */
    forget: (id: EnvironmentId) => mark(id, null),
  };
};
