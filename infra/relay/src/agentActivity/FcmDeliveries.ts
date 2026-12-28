import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { and, eq } from "drizzle-orm";
import {
  RelayAgentActivityState,
  RelayAgentActivityAggregateState,
  RelayAgentAwarenessPreferences,
  type RelayDeliveryResult,
} from "@t3tools/contracts/relay";
import * as Digest from "effect/crypto/Digest";
import type * as PlatformError from "effect/PlatformError";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import { relayMobileDevices } from "../persistence/schema.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as AgentActivityRows from "./AgentActivityRows.ts";
import * as LiveActivities from "./LiveActivities.ts";
import * as FcmDeliveryQueueSender from "./FcmDeliveryQueueSender.ts";
import * as FcmClient from "./FcmClient.ts";
import { androidActivityData, androidRecipientData, fitFcmPayloads } from "./fcmPayloads.ts";
import { makeAggregateState, statusForPhase } from "./agentActivityAggregate.ts";
import { isExpiredAgentActivityState, notificationForActivity } from "./agentActivityPayloads.ts";
import {
  alertForActivityRows,
  attentionTransitionRows,
  terminalTransitionRows,
  shouldAlertForActivity,
  isQuietAgentAlert,
  agentAlertSound,
  isAttentionPhase,
} from "./agentActivityAlerts.ts";

const AgentActivityThread = Schema.Struct({
  environmentId: Schema.String,
  threadId: Schema.String,
});

export const FcmDeliveryJob = Schema.Struct({
  answeredThread: Schema.optional(AgentActivityThread),
  userId: Schema.String,
  deviceId: Schema.String,
  token: Schema.String,
  state: Schema.NullOr(RelayAgentActivityState),
  queuedAt: Schema.Number,
  replay: Schema.optional(Schema.Boolean),
});
export type FcmDeliveryJob = typeof FcmDeliveryJob.Type;
const decodePreferences = Schema.decodeUnknownOption(
  Schema.fromJsonString(RelayAgentAwarenessPreferences),
);
const decodePreviousActivity = Schema.decodeUnknownOption(
  Schema.fromJsonString(RelayAgentActivityAggregateState),
);

export class FcmDeliveryError extends Schema.TaggedError<FcmDeliveryError>()("FcmDeliveryError", {
  operation: Schema.Literals(["enqueue", "invalidate-token"]),
  cause: Schema.Defect(),
}) {
  override get message() {
    return `Failed to ${this.operation} Android notification delivery.`;
  }
}

const threadAlertGroup = (ref: { readonly environmentId: string; readonly threadId: string }) =>
  JSON.stringify([ref.environmentId, ref.threadId]);

const decodeAlertPaths = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

export function androidAlertForState(
  state: RelayAgentActivityState,
  preferences: RelayAgentAwarenessPreferences,
  nowMs: number,
) {
  if (!shouldAlertForActivity({ ...state, preferences, nowMs })) return null;
  const notification = notificationForActivity({ ...state, status: statusForPhase(state.phase) });
  const sound = agentAlertSound(preferences, state.phase);
  return {
    alert_id: JSON.stringify([state.environmentId, state.threadId, state.phase, state.updatedAt]),
    alert_group: threadAlertGroup(state),
    ...(isAttentionPhase(state.phase) ? { alert_attention: "true" } : {}),
    alert_title: notification.title,
    alert_body: notification.body,
    alert_path: notification.deepLink,
    ...(isQuietAgentAlert(preferences, state.phase) ? { alert_quiet: "true" } : {}),
    ...(sound ? { alert_sound: sound } : {}),
  };
}

export function androidAlertForAggregate(input: {
  readonly previousAggregate: Pick<RelayAgentActivityAggregateState, "activities">;
  readonly nextAggregate: RelayAgentActivityAggregateState;
  readonly preferences: RelayAgentAwarenessPreferences;
  readonly nowMs: number;
}) {
  if (!input.preferences.notificationsEnabled) return null;
  const attention = attentionTransitionRows(input);
  const activities =
    attention.length > 0
      ? attention
      : terminalTransitionRows({ ...input, includeUnobserved: true });
  const first = activities[0];
  const alert = alertForActivityRows(activities, input.preferences);
  if (!first || !alert) return null;
  if (activities.length === 1) {
    const notification = notificationForActivity(first);
    return {
      alert_id: JSON.stringify([first.environmentId, first.threadId, first.phase, first.updatedAt]),
      alert_group: threadAlertGroup(first),
      ...(isAttentionPhase(first.phase) ? { alert_attention: "true" } : {}),
      alert_title: notification.title,
      alert_body: notification.body,
      alert_path: notification.deepLink,
      ...(alert.quiet ? { alert_quiet: "true" } : {}),
      ...(alert.sound ? { alert_sound: alert.sound } : {}),
    };
  }
  return {
    // Stable group IDs let the native handler deduplicate across jobs, retries, and row orders.
    alert_id: JSON.stringify(
      activities
        .map((row) => [row.environmentId, row.threadId, row.phase, row.updatedAt])
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    ),
    [isAttentionPhase(first.phase) ? "alert_attention_paths" : "alert_group_paths"]: JSON.stringify(
      activities.map((row) => row.deepLink),
    ),
    [isAttentionPhase(first.phase) ? "alert_attention_titles" : "alert_group_titles"]:
      JSON.stringify(activities.map((row) => Array.from(row.threadTitle).slice(0, 48).join(""))),
    alert_title: alert.title,
    alert_body: alert.body,
    ...(alert.quiet ? { alert_quiet: "true" } : {}),
    ...(alert.sound ? { alert_sound: alert.sound } : {}),
    alert_grouped: "true",
    alert_path: first.deepLink,
  };
}

// Most Android devices have both alerts and the ongoing card turned off. Processing such a job
// would only re-read the device and stop, so skip it unless it must clear a card or replay.
function showsNothing(input: {
  readonly target: LiveActivities.TargetRow;
  readonly state: RelayAgentActivityState | null;
  readonly replay?: boolean;
}) {
  return Option.match(decodePreferences(input.target.preferences_json), {
    onNone: () => true,
    onSome: (preferences) =>
      !preferences.notificationsEnabled &&
      !preferences.liveActivitiesEnabled &&
      input.state !== null &&
      input.replay !== true &&
      !input.target.last_aggregate_json,
  });
}

export class FcmDeliveries extends Context.Service<
  FcmDeliveries,
  {
    readonly enqueue: (input: {
      readonly target: LiveActivities.TargetRow;
      readonly answeredThread?:
        | { readonly environmentId: string; readonly threadId: string }
        | undefined;
      readonly state: RelayAgentActivityState | null;
      readonly replay?: boolean;
    }) => Effect.Effect<RelayDeliveryResult | null, FcmDeliveryError>;
    readonly process: (
      job: FcmDeliveryJob,
    ) => Effect.Effect<
      void,
      | FcmDeliveryError
      | FcmClient.FcmClientError
      | PlatformError.PlatformError
      | LiveActivities.LiveActivityTargetListPersistenceError
      | LiveActivities.LiveActivityDeliveryMarkPersistenceError
      | AgentActivityRows.AgentActivityRowListPersistenceError
      | EnvironmentLinks.EnvironmentLinkLookupPersistenceError
      | EnvironmentLinks.EnvironmentLinkUserListPersistenceError
    >;
  }
>()("t3code-relay/agentActivity/FcmDeliveries") {}

const make = Effect.gen(function* () {
  const config = yield* RelayConfiguration.RelayConfiguration;
  const crypto = yield* Digest.Digest;
  const sender = yield* FcmDeliveryQueueSender.FcmDeliveryQueueSender;
  const client = yield* FcmClient.FcmClient;
  const devices = yield* LiveActivities.LiveActivities;
  const rows = yield* AgentActivityRows.AgentActivityRows;
  const links = yield* EnvironmentLinks.EnvironmentLinks;
  const db = yield* RelayDb.RelayDb;

  return FcmDeliveries.of({
    enqueue: Effect.fn("relay.fcm.enqueue")(function* (input) {
      if (input.target.platform !== "android" || !input.target.push_token) return null;
      if (input.answeredThread === undefined && showsNothing(input)) return null;
      if (!config.fcmServiceAccount) {
        yield* Effect.logWarning("Android notifications are not configured for this relay");
        return {
          deviceId: input.target.device_id,
          kind: "push_notification",
          ok: false,
          apnsStatus: null,
          apnsReason: null,
          apnsId: null,
        };
      }
      const now = yield* DateTime.now;
      yield* sender
        .send({
          userId: input.target.user_id,
          deviceId: input.target.device_id,
          token: input.target.push_token,
          state: input.state,
          ...(input.answeredThread ? { answeredThread: input.answeredThread } : {}),
          ...(input.replay ? { replay: true } : {}),
          queuedAt: now.epochMilliseconds,
        })
        .pipe(Effect.mapError((cause) => new FcmDeliveryError({ operation: "enqueue", cause })));
      return {
        deviceId: input.target.device_id,
        kind: "push_notification",
        ok: true,
        queued: true,
        apnsStatus: null,
        apnsReason: null,
        apnsId: null,
      };
    }),
    process: Effect.fn("relay.fcm.process")(function* (job) {
      const now = yield* DateTime.now;
      if (now.epochMilliseconds - job.queuedAt > 5 * 60_000) return;
      const targets = yield* devices.listTargets({ userId: job.userId });
      const target = targets.find(
        (device) =>
          device.device_id === job.deviceId &&
          device.platform === "android" &&
          device.push_token === job.token,
      );
      if (!target) return;
      const preferences = decodePreferences(target.preferences_json);
      if (Option.isNone(preferences)) return;

      // Re-read at consumption to honor current links, tokens, preferences, and thread states.
      const states = preferences.value.liveActivitiesEnabled
        ? yield* rows.listForUser({ userId: job.userId })
        : [];
      const aggregate = makeAggregateState({
        activeStates: states,
        terminalState: null,
        nowMs: now.epochMilliseconds,
      });
      // A cleared card still has a delivery timestamp. Compare all queued threads against
      // an empty card so the first job cannot silently acknowledge another thread's alert.
      const previousAggregate = target.last_aggregate_json
        ? Option.getOrNull(decodePreviousActivity(target.last_aggregate_json))
        : target.last_live_activity_delivery_at && aggregate
          ? { activities: [] }
          : null;
      let alert: ReturnType<typeof androidAlertForState | typeof androidAlertForAggregate> = null;
      // Replays establish the first baseline. Later replays must leave unsent alerts eligible.
      let acknowledgeAggregate =
        job.state !== null ||
        (job.replay === true && previousAggregate === null) ||
        aggregate === null;
      if (job.state && preferences.value.notificationsEnabled) {
        const state = yield* rows.getForUserThread({
          userId: job.userId,
          environmentId: job.state.environmentId,
          threadId: job.state.threadId,
        });
        if (
          !previousAggregate &&
          (!state || state.phase !== job.state.phase || state.updatedAt !== job.state.updatedAt)
        )
          return;
        const link = yield* links.getForUser({
          userId: job.userId,
          environmentId: job.state.environmentId,
        });
        const deliveryUsers = link
          ? yield* links.listDeliveryUsersForEnvironment({
              environmentId: job.state.environmentId,
              environmentPublicKey: link.environmentPublicKey,
            })
          : [];
        const deliveryUser = deliveryUsers.find((user) => user.userId === job.userId);
        // Notification-only jobs must not acknowledge another environment's pending card transitions.
        acknowledgeAggregate =
          deliveryUser?.liveActivitiesEnabled === true || !preferences.value.liveActivitiesEnabled;
        if (
          deliveryUser?.liveActivitiesEnabled &&
          preferences.value.liveActivitiesEnabled &&
          previousAggregate &&
          aggregate
        ) {
          const environmentIds = [...new Set(aggregate.activities.map((row) => row.environmentId))];
          const allowedEnvironments = new Set<string>();
          for (const environmentId of environmentIds) {
            const environmentLink = yield* links.getForUser({
              userId: job.userId,
              environmentId,
            });
            if (!environmentLink) continue;
            const users = yield* links.listDeliveryUsersForEnvironment({
              environmentId,
              environmentPublicKey: environmentLink.environmentPublicKey,
            });
            if (users.some((user) => user.userId === job.userId && user.notificationsEnabled)) {
              allowedEnvironments.add(environmentId);
            }
          }
          alert = androidAlertForAggregate({
            previousAggregate,
            nextAggregate: {
              ...aggregate,
              activities: aggregate.activities.filter((row) =>
                allowedEnvironments.has(row.environmentId),
              ),
            },
            preferences: preferences.value,
            nowMs: now.epochMilliseconds,
          });
        } else if (
          deliveryUser?.notificationsEnabled &&
          state?.phase === job.state.phase &&
          state.updatedAt === job.state.updatedAt &&
          !isExpiredAgentActivityState(state, now.epochMilliseconds)
        ) {
          alert = androidAlertForState(state, preferences.value, now.epochMilliseconds);
        }
      }
      const ref = job.answeredThread;
      const current =
        ref === undefined
          ? null
          : yield* rows.getForUserThread({
              userId: job.userId,
              environmentId: EnvironmentId.make(ref.environmentId),
              threadId: ThreadId.make(ref.threadId),
            });
      const clearAttention = ref !== undefined && !isAttentionPhase(current?.phase ?? "");
      const displayedAggregate = preferences.value.liveActivitiesEnabled ? aggregate : null;
      const active = (displayedAggregate?.activeCount ?? 0) > 0;
      if (
        !displayedAggregate &&
        !alert &&
        !previousAggregate &&
        !clearAttention &&
        job.state !== null
      )
        return;
      const data: Record<string, string> = {
        t3_kind: "agent_activity",
        ...androidRecipientData(job.userId, job.deviceId, target.app_version),
        updated_at: String(now.epochMilliseconds),
        ...androidActivityData(displayedAggregate),
        ...alert,
        ...(clearAttention
          ? {
              clear_attention_group: threadAlertGroup(ref),
              clear_attention_path: `/threads/${encodeURIComponent(ref.environmentId)}/${encodeURIComponent(ref.threadId)}`,
            }
          : {}),
      };
      if (alert) {
        // Hash the full stable group identity to stay within the payload budget.
        const digest = yield* crypto.digest(
          Digest.sha256,
          new TextEncoder().encode(alert.alert_id),
        );
        data.alert_id = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
      }
      const markDelivery = (delivered: RelayAgentActivityAggregateState | null) =>
        devices.markDelivery({
          userId: job.userId,
          deviceId: job.deviceId,
          kind: active ? "live_activity_update" : "live_activity_end",
          aggregate: delivered,
          deliveredAt: DateTime.formatIso(now),
        });
      const payloads = fitFcmPayloads(data);
      const deliveredRows = new Map(
        previousAggregate?.activities.map((row) => [row.deepLink, row]),
      );
      let unregistered = false;
      for (const [index, payload] of payloads.entries()) {
        const result = yield* client.send({
          token: job.token,
          packageName: target.bundle_id,
          alert: alert !== null || Boolean(clearAttention),
          data: payload,
        });
        if (result.unregistered) {
          unregistered = true;
          break;
        }
        if (!acknowledgeAggregate || !displayedAggregate || index === payloads.length - 1) continue;
        // A failed later packet must leave its rows eligible on retry.
        const members = new Set(
          Option.getOrElse(
            decodeAlertPaths(payload.alert_attention_paths ?? payload.alert_group_paths),
            () => [],
          ),
        );
        for (const row of displayedAggregate.activities) {
          if (members.has(row.deepLink)) deliveredRows.set(row.deepLink, row);
        }
        yield* markDelivery({
          ...displayedAggregate,
          activities: displayedAggregate.activities.flatMap(({ deepLink }) => {
            const row = deliveredRows.get(deepLink);
            return row === undefined ? [] : [row];
          }),
        });
      }
      if (unregistered) {
        yield* db
          .update(relayMobileDevices)
          .set({ pushToken: null })
          .where(
            and(
              eq(relayMobileDevices.userId, job.userId),
              eq(relayMobileDevices.deviceId, job.deviceId),
              eq(relayMobileDevices.pushToken, job.token),
            ),
          )
          .pipe(
            Effect.mapError(
              (cause) => new FcmDeliveryError({ operation: "invalidate-token", cause }),
            ),
          );
      } else if (acknowledgeAggregate) {
        // Keep terminal rows in the baseline so a replay stays quiet.
        yield* markDelivery(displayedAggregate);
      }
    }),
  });
});

export const layer = Layer.effect(FcmDeliveries, make);
