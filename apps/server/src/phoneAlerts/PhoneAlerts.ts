import type { AuthSessionId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MilestoneEvent } from "@t3tools/contracts/milestones";
import { mutedWith, type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  type PhoneAlertAddress,
  PhoneAlertError,
  PhoneAlertOptions,
  type PhoneAlertSendResult,
  type PhoneAlertStatus,
  PhoneAlertTexts,
  type PhoneAlertTurnOnInput,
  PhonePushSubscription,
  type PhoneQuietHours,
  type TailscaleSignIn,
} from "@t3tools/contracts/phoneAlerts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import * as SessionStore from "../auth/SessionStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { awaitsOutageRetry } from "../orchestration-v2/providerOutage.ts";
import { forkParked } from "../serverActivation.ts";
import { WATCH_FOUND, WATCH_PAGE } from "../workflows/watchPage.ts";
import * as PhoneAddress from "./PhoneAddress.ts";
import * as WebPush from "./WebPush.ts";

const SECRET_NAME = "phone-alerts";
/** An approval Fox gives itself, or a queued message that starts the next turn, is not news. */
const SETTLE_DELAY = "5 seconds";
const TITLE_LENGTH = 120;
const CONTENTS_LENGTH = 240;

const StoredPhone = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  subscription: PhonePushSubscription,
  texts: PhoneAlertTexts,
  addedAt: Schema.String,
  confirmedAt: Schema.NullOr(Schema.String),
});
type StoredPhone = typeof StoredPhone.Type;

const Stored = Schema.Struct({
  vapid: Schema.Struct({ publicKey: Schema.String, privateKey: Schema.String }),
  phones: Schema.Array(StoredPhone),
  options: PhoneAlertOptions,
});
type Stored = typeof Stored.Type;
const StoredJson = Schema.fromJsonString(Stored);
const decodeStored = Schema.decodeEffect(StoredJson);
const encodeStored = Schema.encodeEffect(StoredJson);

/** What the service worker gets. `receipt` asks it to report that the message arrived. */
const PushPayload = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  url: Schema.String,
  tag: Schema.String,
  receipt: Schema.optionalKey(Schema.String),
  /** Takes the place of an alert without a sound. */
  quiet: Schema.optionalKey(Schema.Boolean),
});
type PushPayload = typeof PushPayload.Type;
const encodePayload = Schema.encodeSync(Schema.fromJsonString(PushPayload));

/** Who asks. Only a device that may remove other devices may touch another phone's alerts. */
export interface PhoneAlertCaller {
  readonly sessionId: AuthSessionId;
  readonly managesDevices: boolean;
}
const mayTouch = (caller: PhoneAlertCaller, phone: StoredPhone) =>
  caller.managesDevices || phone.sessionId === caller.sessionId;

/** The browser keeps `auth` to itself, so whoever sends it is that phone. */
const isSameSubscription = (one: PhonePushSubscription, other: PhonePushSubscription) =>
  one.endpoint === other.endpoint &&
  one.keys.auth === other.keys.auth &&
  one.keys.p256dh === other.keys.p256dh;

interface Alert {
  readonly text: Exclude<keyof PhoneAlertTexts, "test" | "answered">;
  readonly title: string;
  readonly url: string;
  readonly tag: string;
  readonly contents: string | undefined;
}

const questionKey = (event: { readonly workflowRunId: string; readonly step: string }) =>
  `${event.workflowRunId}:${event.step}`;

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Hours that end before they start run past midnight. */
export function isQuietAt(hours: PhoneQuietHours | null, now: DateTime.Utc): boolean {
  if (hours === null) return false;
  const local = Option.getOrUndefined(DateTime.setZoneNamed(now, hours.timeZone));
  if (local === undefined) return false;
  const { hour, minute } = DateTime.toParts(local);
  const at = hour * 60 + minute;
  const start = minutesOf(hours.start);
  const end = minutesOf(hours.end);
  return start <= end ? at >= start && at < end : at >= start || at < end;
}

function excerpt(text: string | undefined, length: number): string {
  const line = (text ?? "").replace(/\s+/gu, " ").trim();
  const characters = [...line];
  return characters.length > length ? `${characters.slice(0, length - 1).join("")}…` : line;
}

export class PhoneAlerts extends Context.Service<
  PhoneAlerts,
  {
    readonly status: (caller: PhoneAlertCaller) => Effect.Effect<PhoneAlertStatus, PhoneAlertError>;
    readonly address: Effect.Effect<PhoneAlertAddress>;
    readonly signInToTailscale: Stream.Stream<TailscaleSignIn>;
    readonly turnOn: (
      sessionId: AuthSessionId,
      input: PhoneAlertTurnOnInput,
    ) => Effect.Effect<{ readonly id: string | null }, PhoneAlertError>;
    readonly remove: (caller: PhoneAlertCaller, id: string) => Effect.Effect<void, PhoneAlertError>;
    readonly setOptions: (options: PhoneAlertOptions) => Effect.Effect<void, PhoneAlertError>;
    /** `gone` also for a phone that the caller may not touch. */
    readonly test: (
      caller: PhoneAlertCaller,
      id: string,
    ) => Effect.Effect<PhoneAlertSendResult, PhoneAlertError>;
    /** A phone reports the test message it got. False for a receipt nobody waits for. */
    readonly received: (receipt: string) => Effect.Effect<boolean, PhoneAlertError>;
    /** The browser replaced a subscription; knowing the old endpoint proves whose it is. */
    readonly renew: (
      oldEndpoint: string,
      subscription: PhonePushSubscription,
    ) => Effect.Effect<boolean, PhoneAlertError>;
    readonly handle: (event: MilestoneEvent) => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/phoneAlerts/PhoneAlerts") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const sessions = yield* SessionStore.SessionStore;
  const policy = yield* BackgroundPolicy.BackgroundPolicy;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const hub = yield* MilestoneHub.MilestoneHub;
  const sql = yield* SqlClient.SqlClient;
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const phoneAddress = yield* PhoneAddress.PhoneAddress;
  const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
  const lock = yield* Semaphore.make(1);
  const receipts = new Map<string, string>();
  /** Questions answered, and runs whose person just answered, within the settle time. */
  const answered = new Set<string>();
  /** Open questions each phone was told of. Of those with one tag it shows only the last. */
  const waiting = new Map<
    string,
    { readonly phoneId: string; readonly question: string; readonly payload: PushPayload }
  >();
  const uuid = random.uuidV4().pipe(Effect.orDie);
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const storage = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.mapError((cause) => new PhoneAlertError({ reason: "storage", cause })));
  const write = (stored: Stored) =>
    storage(
      encodeStored(stored).pipe(
        Effect.flatMap((json) => secrets.set(SECRET_NAME, new TextEncoder().encode(json))),
      ),
    );
  const load = storage(
    secrets
      .get(SECRET_NAME)
      .pipe(
        Effect.flatMap((secret) =>
          Option.isNone(secret)
            ? Effect.undefined
            : decodeStored(new TextDecoder().decode(secret.value)),
        ),
      ),
  );
  let cached: Stored | undefined;
  // Call it with the lock held: the first read makes the keys.
  const read = Effect.gen(function* () {
    if (cached !== undefined) return cached;
    const existing = yield* load;
    if (existing !== undefined) return (cached = existing);
    const fresh: Stored = {
      vapid: WebPush.generateVapidKeys(),
      phones: [],
      options: { chats: "all", onlyWhenNeeded: false, showContents: false, quietHours: null },
    };
    yield* write(fresh);
    return (cached = fresh);
  });
  const current = lock.withPermits(1)(read);
  const update = <A>(change: (stored: Stored) => readonly [A, Stored]) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const before = yield* read;
        const [result, after] = change(before);
        if (after !== before) {
          yield* write(after);
          cached = after;
        }
        return result;
      }),
    );

  /** Phones whose sign-in still counts: revoking a client, or letting it expire, ends its alerts. */
  const signedIn = Effect.fn("PhoneAlerts.signedIn")(function* (
    phones: ReadonlyArray<StoredPhone>,
  ) {
    if (phones.length === 0) return [];
    const active = new Map(
      (yield* storage(sessions.listActive())).map((session) => [
        session.sessionId as string,
        session,
      ]),
    );
    return phones.flatMap((phone) => {
      const session = active.get(phone.sessionId);
      return session === undefined ? [] : [{ phone, session }];
    });
  });

  const push = Effect.fn("PhoneAlerts.push")(function* (
    phone: StoredPhone,
    vapid: WebPush.VapidKeys,
    payload: PushPayload,
  ) {
    const result = yield* WebPush.send(phone.subscription, vapid, {
      payload: encodePayload(payload),
      tag: payload.tag,
    }).pipe(Effect.provideService(HttpClient.HttpClient, http));
    if (result === "gone") yield* forget((stored) => stored.id === phone.id);
    return result;
  });

  const status: PhoneAlerts["Service"]["status"] = Effect.fn("PhoneAlerts.status")(
    function* (caller) {
      const stored = yield* current;
      const shown = stored.phones.filter((phone) => mayTouch(caller, phone));
      return {
        publicKey: stored.vapid.publicKey,
        options: stored.options,
        phones: (yield* signedIn(shown)).map(({ phone, session }) => ({
          id: phone.id,
          label:
            session.client.label ??
            ([session.client.browser, session.client.os].filter(Boolean).join(", ") || null),
          current: phone.sessionId === caller.sessionId,
          addedAt: phone.addedAt,
          confirmedAt: phone.confirmedAt,
        })),
      };
    },
  );

  const turnOn: PhoneAlerts["Service"]["turnOn"] = Effect.fn("PhoneAlerts.turnOn")(function* (
    sessionId,
    { subscription, texts, id },
  ) {
    if (
      !WebPush.isPushServiceEndpoint(subscription.endpoint) ||
      !WebPush.areSubscriptionKeysValid(subscription.keys)
    ) {
      return yield* new PhoneAlertError({ reason: "unsupported-endpoint" });
    }
    const fresh = { id: yield* uuid, addedAt: yield* now, confirmedAt: null };
    const added = yield* update<{ readonly id: string | null } | "taken">((stored) => {
      const isOwn = (phone: StoredPhone) =>
        phone.sessionId === sessionId || isSameSubscription(phone.subscription, subscription);
      const named = stored.phones.find((phone) => phone.id === id);
      if (id !== undefined && named === undefined) return [{ id: null }, stored];
      if (
        stored.phones.some(
          (phone) => phone.subscription.endpoint === subscription.endpoint && !isOwn(phone),
        )
      ) {
        return ["taken", stored];
      }
      const known = named !== undefined && isOwn(named) ? named : undefined;
      const phone: StoredPhone = { ...(known ?? fresh), sessionId, subscription, texts };
      const others = stored.phones.filter(
        (other) =>
          other.id !== phone.id &&
          other.sessionId !== sessionId &&
          other.subscription.endpoint !== subscription.endpoint,
      );
      return [{ id: phone.id }, { ...stored, phones: [...others, phone] }];
    });
    if (added === "taken") return yield* new PhoneAlertError({ reason: "unsupported-endpoint" });
    return added;
  });

  const forget = (which: (phone: StoredPhone) => boolean) =>
    update((stored) => [
      undefined,
      { ...stored, phones: stored.phones.filter((phone) => !which(phone)) },
    ]);
  const remove: PhoneAlerts["Service"]["remove"] = Effect.fn("PhoneAlerts.remove")((caller, id) =>
    forget((phone) => phone.id === id && mayTouch(caller, phone)),
  );

  const setOptions: PhoneAlerts["Service"]["setOptions"] = Effect.fn("PhoneAlerts.setOptions")(
    (options) => update((stored) => [undefined, { ...stored, options }]),
  );

  const test: PhoneAlerts["Service"]["test"] = Effect.fn("PhoneAlerts.test")(
    function* (caller, id) {
      const stored = yield* current;
      const phone = stored.phones.find((candidate) => candidate.id === id);
      if (phone === undefined || !mayTouch(caller, phone)) return { result: "gone" };
      const receipt = yield* uuid;
      receipts.set(receipt, id);
      const result = yield* push(phone, stored.vapid, {
        title: "Fox",
        body: phone.texts.test,
        url: "/settings/general",
        tag: "test",
        receipt,
      });
      return { result };
    },
  );

  const received: PhoneAlerts["Service"]["received"] = Effect.fn("PhoneAlerts.received")(
    function* (receipt) {
      const id = receipts.get(receipt);
      if (id === undefined) return false;
      receipts.delete(receipt);
      const confirmedAt = yield* now;
      return yield* update((stored) => [
        stored.phones.some((phone) => phone.id === id),
        {
          ...stored,
          phones: stored.phones.map((phone) =>
            phone.id === id ? { ...phone, confirmedAt } : phone,
          ),
        },
      ]);
    },
  );

  const renew: PhoneAlerts["Service"]["renew"] = Effect.fn("PhoneAlerts.renew")(
    function* (oldEndpoint, subscription) {
      if (
        !WebPush.isPushServiceEndpoint(subscription.endpoint) ||
        !WebPush.areSubscriptionKeysValid(subscription.keys)
      ) {
        return false;
      }
      return yield* update((stored) => {
        const known = stored.phones.some((phone) => phone.subscription.endpoint === oldEndpoint);
        if (!known) return [false, stored];
        return [
          true,
          {
            ...stored,
            phones: stored.phones.map((phone) =>
              phone.subscription.endpoint === oldEndpoint ? { ...phone, subscription } : phone,
            ),
          },
        ];
      });
    },
  );

  /** Who has one of these chats in front of them and used the app in the last minutes. */
  const watchersOf = Effect.fn("PhoneAlerts.watchersOf")(function* (
    threadIds: ReadonlyArray<string>,
  ) {
    const { leases, updatedAt } = yield* policy.snapshot;
    return leases.filter(
      (lease) =>
        lease.visible &&
        lease.focused &&
        lease.recentlyInteracted &&
        DateTime.isGreaterThan(lease.expiresAt, updatedAt) &&
        lease.scopes.some((scope) => scope.type === "thread" && threadIds.includes(scope.threadId)),
    );
  });

  const isWatched = Effect.fn("PhoneAlerts.isWatched")(function* (
    threadIds: ReadonlyArray<ThreadId>,
  ) {
    const watching = yield* watchersOf(threadIds);
    if (watching.length === 0) return false;
    // Whoever may only watch cannot answer, so the one who can must hear of it.
    const mayAnswer = new Set(
      (yield* storage(sessions.listActive()))
        .filter(({ scopes }) => scopes.includes(AuthOrchestrationOperateScope))
        .map(({ sessionId }) => sessionId),
    );
    return watching.some(({ sessionId }) => mayAnswer.has(sessionId));
  });

  /** The question or the approval's own words. */
  const requestContents = Effect.fn("PhoneAlerts.requestContents")(function* (
    threadId: ThreadId,
    request: NonNullable<
      Effect.Success<ReturnType<ProjectionStore.ProjectionStoreV2["Service"]["getRuntimeRequest"]>>
    >,
  ) {
    const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
      turnItemNodeIds: [request.nodeId],
      turnItemTypes: ["user_input_request", "approval_request"],
    });
    for (const item of turnItems) {
      if (item.type === "user_input_request" && item.requestId === request.id) {
        return item.questions[0]?.question;
      }
      if (item.type === "approval_request" && item.requestId === request.id) {
        return item.prompt ?? item.reason;
      }
    }
    return undefined;
  });

  const answerOf = Effect.fn("PhoneAlerts.answerOf")(function* ({
    threadId,
    runId,
  }: Extract<MilestoneEvent, { readonly type: "thread.run_settled" }>) {
    if (threadId === null) return undefined;
    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageRunIds: [runId],
      messageRoles: ["assistant"],
    });
    return messages.at(-1)?.text;
  });

  /** A muted chat also quiets its subagents, its side chats and the chats it gave work. */
  const isMuted = Effect.fn("PhoneAlerts.isMuted")(function* (from: OrchestrationV2ThreadShell) {
    const seen = new Set<ThreadId>();
    let thread: OrchestrationV2ThreadShell | null = from;
    while (thread !== null && !seen.has(thread.id)) {
      if (thread.muted === true) return true;
      seen.add(thread.id);
      const above: ThreadId | null = mutedWith(thread);
      thread = above === null ? null : yield* projections.getThreadShell(above);
    }
    return false;
  });

  /** The alert for an event that is still news once things have settled, or undefined. */
  const alertFor = Effect.fn("PhoneAlerts.alertFor")(function* (
    event: MilestoneEvent,
    options: PhoneAlertOptions,
  ) {
    const workflow = (text: Alert["text"], contents: string | null): Alert | undefined =>
      options.chats === "pinned" || !("runTitle" in event)
        ? undefined
        : {
            text,
            title: event.runTitle || event.workflow,
            url: `/workflows?env=${encodeURIComponent(environmentId)}&run=${encodeURIComponent(event.workflowRunId)}`,
            tag: event.workflowRunId,
            contents: contents ?? undefined,
          };
    switch (event.type) {
      case "workflow.needs_input":
        // An invoked run's question waits for the person as much as any other.
        if (answered.has(questionKey(event))) return undefined;
        return workflow(
          event.workflow === WATCH_PAGE && event.kind === WATCH_FOUND ? "watch" : "input",
          event.question,
        );
      case "workflow.run_paused":
        return event.isSubagentChild ? undefined : workflow("failed", event.reason);
      case "workflow.run_ended":
        // Whoever just answered its last question knows.
        if (event.isSubagentChild || answered.has(event.workflowRunId)) return undefined;
        if (event.outcome === "completed") {
          return options.onlyWhenNeeded ? undefined : workflow("completed", event.detail);
        }
        return event.outcome === "stopped" ? workflow("failed", event.detail) : undefined;
      case "thread.run_settled":
      case "thread.needs_input":
      case "thread.guest_request":
        break;
      default:
        return undefined;
    }
    if (event.threadId === null) return undefined;
    // Only what a subagent asks reaches the person, through the chat they know.
    if (event.isSubagentChild && event.type !== "thread.needs_input") return undefined;
    const thread = yield* projections.getThreadShell(event.threadId);
    if (thread === null) return undefined;
    const chatId = event.isSubagentChild
      ? thread.lineage.rootThreadId
      : thread.lineage.sideChat === true
        ? thread.lineage.parentThreadId
        : null;
    const chat = chatId === null ? thread : yield* projections.getThreadShell(chatId);
    if (chat === null || chat.archivedAt !== null || chat.deletedAt !== null) return undefined;
    if (options.chats === "pinned" && chat.pinnedAt == null) return undefined;
    if (yield* isMuted(thread)) return undefined;
    if (yield* isWatched([thread.id, chat.id])) return undefined;
    const alert = (text: Alert["text"], contents: string | undefined): Alert => ({
      text,
      title: chat.title,
      url: `/${encodeURIComponent(environmentId)}/${encodeURIComponent(chat.id)}`,
      tag: chat.id,
      contents,
    });
    if (event.type === "thread.guest_request") {
      return (chat.pendingGuestMessageCount ?? 0) > 0 ? alert("guest", undefined) : undefined;
    }
    if (event.type === "thread.needs_input") {
      const request = yield* projections.getRuntimeRequest(thread.id, event.requestId);
      if (request?.status !== "pending") return undefined;
      const contents = options.showContents
        ? yield* requestContents(thread.id, request)
        : undefined;
      return alert(event.kind === "approval" ? "approval" : "input", contents);
    }
    // The workflow tells of its own agent steps.
    if (thread.latestRunId !== event.runId || thread.lineage.workflowStep === true) {
      return undefined;
    }
    if (event.outcome === "failed" && thread.status === "failed") {
      const records = yield* projections.getThreadRecords(thread.id, ["runs", "turnItems"], {
        turnItemTypes: ["error", "run_interrupt_request"],
      });
      if (awaitsOutageRetry(records)) return undefined;
      const limited = thread.lastErrorClass === "usage_limit";
      return alert(limited ? "limited" : "failed", thread.lastError ?? undefined);
    }
    if (event.outcome !== "completed" || options.onlyWhenNeeded) return undefined;
    if (!isFinished(thread, yield* DateTime.now)) return undefined;
    return alert("completed", options.showContents ? yield* answerOf(event) : undefined);
  });

  /** A turn is not the end while Fox works towards the chat's goal and nothing holds it back. */
  const goalDecides = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
    while (
      (yield* sql`
        SELECT 1 FROM fox_goals WHERE thread_id = ${threadId} AND open = 1
          AND json_extract(goal_json, '$.goal.status') IN ('working', 'checking', 'reviewing')
          AND json_extract(goal_json, '$.goal.held') = 0
        LIMIT 1
      `.pipe(Effect.orElseSucceed(() => []))).length > 0 &&
      (yield* projections.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null)))
        ?.latestRunId === runId
    ) {
      yield* Effect.sleep("5 seconds");
    }
  });

  /** Takes a question back that no longer waits, unless the phone shows another one by now. */
  const takeBack = Effect.fn("PhoneAlerts.takeBack")(function* (
    question: string,
    threadId: ThreadId | null,
  ) {
    const { phones, vapid } = yield* current;
    for (const [key, entry] of waiting) {
      if (entry.question !== question) continue;
      const { tag } = entry.payload;
      const isBeside = (other: typeof entry) =>
        other.phoneId === entry.phoneId && other.payload.tag === tag;
      const isShown = [...waiting.values()].findLast(isBeside) === entry;
      waiting.delete(key);
      const phone = phones.find(({ id }) => id === entry.phoneId);
      if (!isShown || phone === undefined) continue;
      // Opening the chat on the phone cleared its alerts.
      const watchers = yield* watchersOf(threadId === null ? [tag] : [tag, threadId]);
      if (watchers.some(({ sessionId }) => sessionId === phone.sessionId)) continue;
      const open = [...waiting.values()].findLast(isBeside);
      const body = open?.payload.body ?? phone.texts.answered;
      if (body === undefined) continue;
      yield* push(phone, vapid, { ...entry.payload, ...open?.payload, body, quiet: true });
    }
  });

  const handle: PhoneAlerts["Service"]["handle"] = Effect.fn("PhoneAlerts.handle")(
    function* (event) {
      if ((yield* current).phones.length === 0) return;
      if (event.type === "thread.input_resolved")
        return yield* takeBack(event.requestId, event.threadId);
      if (event.type === "workflow.input_resolved") {
        yield* takeBack(questionKey(event), null);
        const keys = [
          questionKey(event),
          ...(event.resolution === "answered" ? [event.workflowRunId] : []),
        ];
        for (const key of keys) answered.add(key);
        // Longer than an alert that waits, which looks here at the end of its own delay.
        yield* Effect.sleep("10 seconds");
        for (const key of keys) answered.delete(key);
        return;
      }
      yield* Effect.sleep(SETTLE_DELAY);
      if (
        event.type === "thread.run_settled" &&
        event.outcome === "completed" &&
        event.threadId !== null
      )
        yield* goalDecides(event.threadId, event.runId);
      const { options, phones, vapid } = yield* current;
      if (isQuietAt(options.quietHours, yield* DateTime.now)) return;
      const alert = yield* alertFor(event, options);
      if (alert === undefined) return;
      const question =
        event.type === "thread.needs_input"
          ? event.requestId
          : event.type === "workflow.needs_input"
            ? questionKey(event)
            : undefined;
      yield* Effect.forEach(
        yield* signedIn(phones),
        Effect.fnUntraced(function* ({ phone }) {
          const state = phone.texts[alert.text] ?? phone.texts.input;
          const contents = options.showContents ? excerpt(alert.contents, CONTENTS_LENGTH) : "";
          const title = excerpt(alert.title, TITLE_LENGTH) || "Fox";
          const payload = {
            title,
            body: contents === "" ? state : `${state}\n${contents}`,
            url: alert.url,
            tag: alert.tag,
          };
          if (question === undefined) {
            for (const [key, earlier] of waiting) {
              if (earlier.phoneId === phone.id && earlier.payload.tag === alert.tag)
                waiting.delete(key);
            }
          } else {
            const key = `${phone.id}:${question}`;
            waiting.delete(key);
            waiting.set(key, { phoneId: phone.id, question, payload });
          }
          yield* push(phone, vapid, payload);
        }),
        { concurrency: 4, discard: true },
      );
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("a phone alert failed", { milestoneId: event.id, cause }),
        ),
      ),
  );

  const start: PhoneAlerts["Service"]["start"] = Effect.fn("PhoneAlerts.start")(function* () {
    const events = yield* hub.subscribe({ includeSubagentChildren: true });
    yield* forkParked(
      Effect.scoped(Stream.runForEach(events, (event) => Effect.forkScoped(handle(event)))),
    );
  });

  return PhoneAlerts.of({
    status,
    address: phoneAddress.resolve,
    signInToTailscale: phoneAddress.signIn,
    turnOn,
    remove,
    setOptions,
    test,
    received,
    renew,
    handle,
    start,
  });
});

/** The answer is in, and nobody stopped, muted or snoozed it. Background work reports by itself. */
function isFinished(thread: OrchestrationV2ThreadShell, now: DateTime.Utc): boolean {
  return (
    (thread.status === "completed" || thread.status === "idle") &&
    thread.latestRunQuiet !== true &&
    thread.latestRunStopRequested !== true &&
    !backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []) &&
    !ProjectionStore.isSnoozed(
      {
        snoozedUntil: thread.snoozedUntil ?? null,
        snoozedAt: thread.snoozedAt ?? null,
        latestRunCompletedAt: thread.latestRunCompletedAt ?? null,
        status: thread.status,
        pendingRuntimeRequest: thread.pendingRuntimeRequest,
        pendingGuestMessageCount: thread.pendingGuestMessageCount ?? 0,
      },
      DateTime.toEpochMillis(now),
    )
  );
}

export const layer = Layer.effect(PhoneAlerts, make);
