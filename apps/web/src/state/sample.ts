import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SampleProjectError } from "@t3tools/contracts/sampleProject";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";

export const sampleStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:sample:status",
  tag: WS_METHODS.sampleStatus,
  staleTimeMs: 0,
});

export const sampleCreate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:sample:create",
  tag: WS_METHODS.sampleCreate,
});

export const sampleRemove = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:sample:remove",
  tag: WS_METHODS.sampleRemove,
});

export const samplePlan = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:sample:plan",
  tag: WS_METHODS.samplePlan,
});

export const useSampleOffered = (environmentId: EnvironmentId | null) =>
  useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.sampleProject === true,
  );

const REASONS = {
  "no-permission": msg("Fox may not write in this folder. Choose another one."),
  "no-parent": msg("This folder does not exist."),
  "prices-in-use": msg(
    "prices.js has changes that are in no commit, or another branch than main is open there. Put that right, then try again.",
  ),
  failed: msg("The sample project could not be made."),
} as const satisfies Record<SampleProjectError["reason"], unknown>;

const isSampleError = Schema.is(SampleProjectError);

export const sampleProblem = (error: unknown) =>
  REASONS[isSampleError(error) ? error.reason : "failed"];
