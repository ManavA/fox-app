import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import { makeSuperAgentOff, superAgentOffAtom, superAgentSwitch } from "./superAgentOff";

const id = EnvironmentId.make("studio");

const setup = () => {
  const registry = AtomRegistry.make();
  const calls: Array<string> = [];
  const server = { answers: false };
  const send = async () => {
    calls.push("server");
    return server.answers ? null : "No connection";
  };
  const here = async () => void calls.push("here");
  const state = () => registry.get(superAgentOffAtom).get(id);
  return { off: makeSuperAgentOff(registry), calls, server, send, here, state };
};

it("is off at once in the app that holds the yes, and tells the server when it is back", async () => {
  const { off, calls, server, send, here, state } = setup();
  expect(await off.turnOff(id, here, send)).toBeNull();
  expect(calls).toEqual(["here", "server"]);
  expect(state()).toBe("here");
  await off.heard(id, true, send);
  expect(state()).toBe("here");
  server.answers = true;
  await off.heard(id, true, send);
  expect(calls).toHaveLength(4);
  expect(state()).toBeUndefined();
  await off.heard(id, true, send);
  expect(calls).toHaveLength(4);
});

it("keeps showing another computer as on until its server says off", async () => {
  const { off, calls, send, state } = setup();
  expect(await off.turnOff(id, undefined, send)).toBe("No connection");
  expect(state()).toBe("waiting");
  await off.heard(id, false, send);
  expect(state()).toBeUndefined();
  expect(calls).toHaveLength(1);
});

it("does not repeat a turn off after the person turned it on again", async () => {
  const { off, calls, send } = setup();
  await off.turnOff(id, undefined, send);
  off.forget(id);
  await off.heard(id, true, send);
  expect(calls).toHaveLength(1);
});

it("keeps the switch of this computer while its server cannot be reached", () => {
  const now = {
    on: true,
    ready: true,
    connected: false,
    local: true,
    mayTurnOn: true,
    mayTurnOff: false,
  };
  expect(superAgentSwitch(now)).toEqual({ inSettings: true, usable: true });
  expect(superAgentSwitch({ ...now, on: false })).toEqual({ inSettings: true, usable: false });
  expect(superAgentSwitch({ ...now, local: false }).inSettings).toBe(false);
  expect(superAgentSwitch({ ...now, on: false, connected: true }).usable).toBe(true);
});
