import type { ExecutionEnvironmentPlatformOs } from "@t3tools/contracts/environment";
import type {
  MemorySyncComputer,
  MemorySyncFailureReason,
  MemorySyncProblem,
  PairAccess,
  PairComputer,
  PairedComputer,
  PairingFailureReason,
  PairingRelay,
} from "@t3tools/contracts/pairing";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import type * as Atom from "effect/reactivity/Atom";
import { msg, part, plural, type M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { offersLinkedEnvironments } from "../linkRequest.ts";
import { formatRelativeTimeLabel } from "../relativeTime.ts";
import { peerLinkRoute } from "./peerLinks.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createPairingEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  // One pairing is under way per computer, so its steps go one after the other.
  const inOrder = {
    scheduler: createAtomCommandScheduler(),
    concurrency: {
      mode: "serial" as const,
      key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
    },
  };
  return {
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:pairing:state",
      tag: WS_METHODS.pairingSubscribe,
    }),
    nearby: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:pairing:nearby",
      tag: WS_METHODS.pairingNearby,
      idleTtlMs: 0,
    }),
    showCode: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:show-code",
      tag: WS_METHODS.pairingShowCode,
      ...inOrder,
    }),
    join: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:join",
      tag: WS_METHODS.pairingJoin,
      ...inOrder,
    }),
    confirm: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:confirm",
      tag: WS_METHODS.pairingConfirm,
      ...inOrder,
    }),
    cancel: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:cancel",
      tag: WS_METHODS.pairingCancel,
      ...inOrder,
    }),
    setAccess: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:set-access",
      tag: WS_METHODS.pairingSetAccess,
    }),
    setSendsWork: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:set-sends-work",
      tag: WS_METHODS.pairingSetSendsWork,
    }),
    setAnswersWork: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:set-answers-work",
      tag: WS_METHODS.pairingSetAnswersWork,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:remove",
      tag: WS_METHODS.pairingRemove,
    }),
    setRelay: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:set-relay",
      tag: WS_METHODS.pairingSetRelay,
      ...inOrder,
    }),
    offerBrowserLink: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:offer-browser-link",
      tag: WS_METHODS.pairingOfferBrowserLink,
    }),
    browserLinkProgress: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:pairing:browser-link-progress",
      tag: WS_METHODS.pairingBrowserLinkProgress,
      idleTtlMs: 0,
    }),
    memory: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:pairing:memory",
      tag: WS_METHODS.pairingMemorySubscribe,
    }),
    setMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:set-memory",
      tag: WS_METHODS.pairingMemorySet,
    }),
    connectMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:connect-memory",
      tag: WS_METHODS.pairingMemoryConnect,
    }),
    syncMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pairing:sync-memory",
      tag: WS_METHODS.pairingMemorySyncNow,
    }),
  };
}

export const offersPairing = (
  config: Pick<ServerConfig, "environment" | "managedPolicy"> | null | undefined,
): boolean =>
  config?.environment.capabilities.pairing !== undefined && offersLinkedEnvironments(config);

export const pairAccessLabels = {
  memory: msg("Memory only"),
  workers: msg("Memory and workers"),
  "full-access": msg("Full access"),
} satisfies Record<PairAccess, string>;

const systemName = (os: ExecutionEnvironmentPlatformOs) =>
  ({ darwin: "macOS", linux: "Linux", windows: "Windows", unknown: null })[os];

export const pairComputerDetails = ({ os, version }: PairComputer) =>
  [systemName(os), `Fox ${version}`].filter((part) => part !== null).join(" · ");

/** `now` is `minuteTick`'s snapshot. */
export function pairedComputerStatus(computer: PairedComputer, m: M, now: string): string {
  if (computer.status === "on") return m(msg({ context: "a computer is reachable" })`On`);
  if (computer.status === "removed") {
    return m(msg("It no longer knows this computer. Pair again."));
  }
  if (computer.status === "other_version") {
    return m(msg("The two Fox versions do not match. Update both."));
  }
  if (computer.lastSeenAt === null) return m(msg({ context: "a computer is unreachable" })`Off`);
  const time = formatRelativeTimeLabel(
    DateTime.formatIso(computer.lastSeenAt),
    m,
    Date.parse(`${now}:00Z`),
  );
  return m(msg`Off. Last seen ${{ time }}`);
}

const localNetworkBlocked = msg(
  "macOS seems to block Fox from your local network. Allow Fox in System Settings, Privacy & Security, Local Network.",
);

/** What keeps this computer from the other one, where Fox can tell. */
export const pairedComputerProblems = (
  computer: Pick<PairedComputer, "label" | "oneWay" | "localNetworkBlocked">,
  m: M,
): ReadonlyArray<string> => [
  ...(computer.oneWay === true
    ? [
        m(
          msg`${{ label: computer.label }} reaches this computer, but this computer cannot reach it. No work can go there from here.`,
        ),
      ]
    : []),
  ...(computer.localNetworkBlocked === true ? [m(localNetworkBlocked)] : []),
];

/**
 * The links, with a paired computer on or off as its pair says. The pair is pushed at each change,
 * while a link was asked once, and its server can be slower to answer than the pair itself.
 */
export const linksAsPaired = (
  links: ReadonlyArray<PeerLinkSummary>,
  computers: ReadonlyArray<Pick<PairedComputer, "environmentId" | "status">>,
): ReadonlyArray<PeerLinkSummary> =>
  links.map((link) => {
    const pair = computers.find(({ environmentId }) => environmentId === link.environmentId);
    if (pair === undefined || link.status === "expired" || peerLinkRoute(link) !== "paired") {
      return link;
    }
    if (pair.status === "on") return { ...link, status: "reachable" };
    return pair.status === "off" ? { ...link, status: "unreachable" } : link;
  });

/** What the other computer lets this one do there. */
export const theirAccessTexts = {
  memory: msg("It shares memory with this computer. It takes no workers."),
  workers: msg("It lets this computer start workers there."),
  "full-access": msg("It gives this computer full access."),
} satisfies Record<PairAccess, string>;

/** Null where the switch says it all; `paused` also has a time. */
export const pairingRelayTexts = {
  off: null,
  connecting: msg("Connecting to the relay…"),
  alone: msg("Connected. The other computer is off, or has this switched off."),
  connected: msg("Connected."),
  paused: msg("The service is paused."),
  word_needed: msg("The relay is for invited people. Enter your invite word."),
  word_refused: msg("The relay refused the invite word."),
  replaced: msg("Another Fox with this computer's key is connected instead."),
  ended: msg("The other computer ended this pair. Remove it and pair again."),
} satisfies Record<PairingRelay["state"], string | null>;

/** Shown after a removal the other computer could not be told of. */
export const removedWhileOffText = (label: string) =>
  msg`${{ label }} is off. It still lists this computer, but can no longer connect.`;

export function pairingFailureText(
  failure: {
    readonly reason: PairingFailureReason;
    readonly triesLeft?: number;
    readonly older?: string;
  },
  m: M,
): string {
  const { triesLeft, older } = failure;
  switch (failure.reason) {
    case "wrong_code":
      return triesLeft === undefined
        ? m(msg("The code is wrong."))
        : m(
            msg`${plural(
              { count: triesLeft },
              {
                one: "The code is wrong. One try left.",
                other: part`The code is wrong. ${{ count: triesLeft }} tries left.`,
              },
            )}`,
          );
    case "code_ended":
      return m(msg("The code no longer works. Show a new one."));
    case "no_code":
      return m(msg("That computer shows no code. Choose Show a code there first."));
    case "address":
      return m(msg("Enter the address that the other computer shows."));
    case "unreachable":
      return m(
        msg(
          "The other computer does not answer. Both must be on the same Wi-Fi or Tailscale. On a Mac, allow Fox under Local Network. Guest Wi-Fi can block this.",
        ),
      );
    case "local_network":
      return m(localNetworkBlocked);
    case "declined":
      return m(msg("The other computer said no."));
    case "self":
      return m(msg("That is this computer."));
    case "needs_update":
      return older === undefined
        ? m(msg("Update Fox on this computer, then pair again."))
        : m(msg`Update Fox on ${{ older }}, then pair again.`);
    case "busy":
      return m(msg("Another pairing is under way here."));
    case "disabled":
      return m(msg("Your administrator turned this off."));
    case "network":
      return m(msg("This computer is not on a private network."));
    case "relay_address":
      return m(msg("Enter an address that starts with https://."));
    case "unknown_computer":
      return m(msg("This computer is no longer paired."));
    case "storage":
      return m(msg("Fox could not save this. Check free disk space, then try again."));
  }
}

/** Why this computer cannot share notes. */
export const memorySyncFailureText = (reason: MemorySyncFailureReason) =>
  ({
    missing: msg("Install fox-db on this computer first."),
    old: msg("fox-db on this computer cannot sync memory yet. It needs a newer version."),
    agent: msg("Fox was started by an agent. Quit it and open it yourself."),
    matched: msg("Another project already goes with that one. Turn it off first."),
    versions: msg("The two fox-db versions do not match. Update both."),
    unknown_project: msg("The project is no longer here."),
    failed: msg("fox-db could not do this. Try again."),
  })[reason];

const memorySyncProblems = {
  unreachable: msg("It is off."),
  off_there: msg("No project is turned on there yet."),
  old_fox_there: msg("Update Fox there."),
  fox_db_there: msg("fox-db there cannot sync memory yet."),
  versions: msg("The two fox-db versions do not match. Update both."),
  failed: msg("The last sync failed. Fox tries again."),
} satisfies Record<MemorySyncProblem, string>;

/** `now` is `minuteTick`'s snapshot. */
export function memorySyncStatus(
  { syncing, lastSyncAt, problem }: MemorySyncComputer,
  m: M,
  now: string,
): string {
  if (syncing) return m(msg("Syncing…"));
  const last =
    lastSyncAt === null
      ? m(msg("Not synced yet."))
      : m(
          msg`Last sync ${{
            time: formatRelativeTimeLabel(
              DateTime.formatIso(lastSyncAt),
              m,
              Date.parse(`${now}:00Z`),
            ),
          }}.`,
        );
  return problem === null ? last : `${m(memorySyncProblems[problem])} ${last}`;
}
