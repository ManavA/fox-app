import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2LinkOrigin } from "@t3tools/contracts/orchestrationV2";
import {
  PEER_LINK_THREAD_REQUEST_ROUTE,
  type PeerLinkAnswerRefusal,
  PeerLinkAnswerRequest,
} from "@t3tools/contracts/peerLink";
import { requestContentHash, requestItem } from "@t3tools/shared/requestContent";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { WorkOrigin } from "../auth/WorkOrigin.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PairedWorkers from "../pairing/PairedWorkers.ts";
import { admitLink, NO_STORE, refusal } from "./linkThreadHttp.ts";

const MAX_BODY = ByteSize.bytes(64 * 1024);
const decodeAnswer = Schema.decodeUnknownOption(PeerLinkAnswerRequest);

class Refused extends Schema.TaggedError<Refused>()("Refused", { reason: Schema.String }) {}
const refuse = (reason: PeerLinkAnswerRefusal) => new Refused({ reason });

/** A chat that this computer's link started and that nobody here took over. */
const startedBy = (sessionId: string, origin: OrchestrationV2LinkOrigin | undefined) =>
  origin?.sessionId === sessionId && origin.adopted !== true;

const answerable = Effect.fn("linkAnswer.answerable")(function* (
  threadId: ThreadId,
  { requestId, contentHash, answer }: PeerLinkAnswerRequest,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { thread, runtimeRequests, turnItems } = yield* threads.getThreadRecords(
    threadId,
    ["runtimeRequests", "turnItems"],
    { turnItemRequestIds: [requestId] },
  );
  const request = runtimeRequests.find(({ id }) => id === requestId);
  if (request?.status !== "pending") return yield* refuse("settled");
  if (requestContentHash(thread, request, turnItems) !== contentHash) {
    return yield* refuse("changed");
  }
  const item = requestItem(turnItems, request);
  const fits =
    answer.type === "answers"
      ? item?.type === "user_input_request" && request.responseCapability.type !== "not_resumable"
      : item?.type === "approval_request" &&
        request.responseCapability.type === "live" &&
        (item.options === undefined ||
          item.options.some(({ decision }) => decision === answer.decision));
  if (!fits) return yield* refuse("not_answerable");
  return thread.linkOrigin;
});

const answerRoute = Effect.gen(function* () {
  const admitted = yield* admitLink;
  if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
  const { thread, threadId, client } = admitted;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const body = yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_BODY),
    Effect.option,
    Effect.map(Option.flatMap(decodeAnswer)),
  );
  if (Option.isNone(body)) return refusal(400, "invalid_request");
  if (!startedBy(client.sessionId, thread.linkOrigin)) return refusal(403, "not_ours");
  const { requestId, answer } = body.value;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const workers = yield* PairedWorkers.PairedWorkers;
  const random = yield* SecureRandom.SecureRandom;
  const outcome = yield* workers
    .whileAnswering(
      client.sessionId,
      Effect.gen(function* () {
        const origin = yield* answerable(threadId, body.value);
        if (!startedBy(client.sessionId, origin)) return yield* refuse("not_ours");
        yield* threads
          .dispatch({
            type: "runtime-request.respond",
            commandId: CommandId.make(`command:link-answer:${yield* random.uuidV4()}`),
            threadId,
            requestId,
            ...(answer.type === "answers"
              ? { answers: answer.answers }
              : { decision: answer.decision }),
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(Effect.provideService(WorkOrigin, origin));
      }).pipe(Effect.timeout("10 seconds")),
    )
    .pipe(
      Effect.map((done) => (Option.isSome(done) ? null : "off")),
      Effect.catchTags({ Refused: ({ reason }) => Effect.succeed(reason) }),
      Effect.catchCause((cause) =>
        Effect.logWarning("An answer from a paired computer failed", { threadId, cause }).pipe(
          Effect.as("failed"),
        ),
      ),
    );
  yield* Effect.logInfo("A person at a paired computer answered a worker here", {
    computer: client.label,
    client: body.value.client,
    threadId,
    requestId,
    answer: answer.type === "decision" ? answer.decision : "answers",
    outcome: outcome ?? "taken",
  });
  if (outcome === null) return HttpServerResponse.jsonUnsafe({}, { headers: NO_STORE });
  return refusal(outcome === "failed" ? 500 : outcome === "off" ? 403 : 409, outcome);
});

const answeringRoute = Effect.gen(function* () {
  const admitted = yield* admitLink;
  if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
  const { thread, client } = admitted;
  if (!startedBy(client.sessionId, thread.linkOrigin)) return refusal(403, "not_ours");
  const workers = yield* PairedWorkers.PairedWorkers;
  const allowed = yield* workers.whileAnswering(client.sessionId, Effect.void).pipe(Effect.option);
  if (Option.isNone(allowed)) return refusal(500, "failed");
  return Option.isSome(allowed.value)
    ? HttpServerResponse.jsonUnsafe({}, { headers: NO_STORE })
    : refusal(403, "off");
});

/** Where the person at a paired computer answers for the workers it started here. */
export const layer = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const workers = yield* PairedWorkers.PairedWorkers;
    const withWorkers = Effect.provideService(PairedWorkers.PairedWorkers, workers);
    yield* router.add("GET", PEER_LINK_THREAD_REQUEST_ROUTE, withWorkers(answeringRoute));
    yield* router.add("POST", PEER_LINK_THREAD_REQUEST_ROUTE, withWorkers(answerRoute));
  }),
);
