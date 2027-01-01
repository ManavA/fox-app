import { assert, describe, it } from "@effect/vitest";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const waiting = (p: OrchestrationV2ThreadProjection) =>
  p.runs
    .filter((run) => run.status === "queued")
    .toSorted((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal))
    .map((run) => ({ run, message: p.messages.find(({ id }) => id === run.userMessageId)! }));
const texts = (p: OrchestrationV2ThreadProjection) => waiting(p).map(({ message }) => message.text);
const file = (index: number): ChatAttachment => ({
  type: "file",
  id: `thread-file-${index}` as ChatAttachment["id"],
  name: `note ${index}.txt`,
  mimeType: "text/plain",
  sizeBytes: 10,
});

describe("Spec: waiting messages sent as one", () => {
  it.effect("joins in order, and undo brings the queue back", () => {
    const story = Story.make({ name: "queue-join" });
    const t1 = Thread.ref("queue-join");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "one", { attachments: [file(1)] })),
      Story.when(Thread.queue(t1, "two")),
      Story.when(Thread.queue(t1, "three", { attachments: [file(3)] })),
      Story.when(Thread.reorderQueued(t1, 2, 1)),
      Story.when(Thread.joinQueued(t1)),
      Story.projection(t1, (p) => {
        assert.deepEqual(texts(p), ["one\n\nthree\n\ntwo"]);
        assert.deepEqual(
          waiting(p)[0]!.message.attachments.map(({ id }) => id),
          [file(1).id, file(3).id],
        );
      }),
      Story.when(Thread.splitQueued(t1)),
      Story.projection(t1, (p) => {
        assert.deepEqual(texts(p), ["one", "three", "two"]);
        assert.deepEqual(
          waiting(p).map(({ message }) => message.attachments.length),
          [1, 1, 0],
        );
        assert.isTrue(waiting(p).every(({ run }) => run.joinedFrom === undefined));
      }),
      Story.when(Thread.joinQueued(t1)),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "one\n\nthree\n\ntwo"),
      Story.emit(Provider.turnCompleted(t1)),
    );
  });

  it.effect("joins what came later too, and keeps commands on their own", () => {
    const story = Story.make({ name: "queue-join-again" });
    const t1 = Thread.ref("queue-join-again");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "one")),
      Story.when(Thread.queue(t1, "two")),
      Story.when(Thread.joinQueued(t1)),
      Story.when(Thread.queue(t1, "three")),
      Story.when(Thread.queue(t1, "/compact")),
      Story.when(Thread.queue(t1, "four")),
      Story.when(Thread.joinQueued(t1)),
      Story.projection(t1, (p) => {
        assert.deepEqual(texts(p), ["one\n\ntwo\n\nthree", "/compact", "four"]);
      }),
      Story.when(Thread.joinQueued(t1)),
      Story.rejected("OrchestratorDispatchError", /cannot be sent as one/),
      Story.when(Thread.splitQueued(t1)),
      Story.projection(t1, (p) => {
        assert.deepEqual(texts(p), ["one", "two", "three", "/compact", "four"]);
      }),
    );
  });

  it.effect("offers no undo after an edit or a start", () => {
    const story = Story.make({ name: "queue-join-late" });
    const t1 = Thread.ref("queue-join-late");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "one")),
      Story.when(Thread.queue(t1, "two")),
      Story.when(Thread.joinQueued(t1)),
      Story.when(Thread.editQueued(t1, 0, { text: "mine", expectedText: "one\n\ntwo" })),
      Story.when(Thread.splitQueued(t1)),
      Story.rejected("OrchestratorDispatchError", /already has this message/),
      Story.emit(Provider.turnCompleted(t1)),
      Story.turnStarts(t1, "mine"),
    );
  });

  // Two windows: the second asks with the list it saw before the first changed it.
  it.effect("joins only what still waits when another window removed one", () => {
    const story = Story.make({ name: "queue-join-two-windows" });
    const t1 = Thread.ref("queue-join-two-windows");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "one")),
      Story.when(Thread.queue(t1, "two")),
      Story.when(Thread.queue(t1, "three")),
      Story.when(Thread.cancelQueued(t1, 1), Thread.joinQueued(t1)),
      Story.projection(t1, (p) => {
        assert.deepEqual(texts(p), ["one\n\nthree"]);
      }),
      Story.when(Thread.splitQueued(t1)),
      Story.projection(t1, (p) => {
        assert.deepEqual(texts(p), ["one", "three"]);
      }),
    );
  });

  it.effect("keeps every message when a window edits what another one joined or took apart", () => {
    const story = Story.make({ name: "queue-join-edit-two-windows" });
    const t1 = Thread.ref("queue-join-edit-two-windows");
    const stays = (...expected: ReadonlyArray<string>) =>
      Story.projection(t1, (p) => assert.deepEqual(texts(p), expected));
    const changed = Story.rejected("OrchestratorCommandRejectedError", /changed in another window/);
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "one")),
      Story.when(Thread.queue(t1, "two")),
      Story.when(Thread.joinQueued(t1)),
      Story.when(Thread.editQueued(t1, 0, { text: "one!", expectedText: "one" })),
      changed,
      // An app from before this check does not say what it saw.
      Story.when(Thread.editQueued(t1, 0, { text: "one!" })),
      changed,
      stays("one\n\ntwo"),
      Story.when(Thread.splitQueued(t1)),
      Story.when(Thread.editQueued(t1, 0, { text: "one\n\ntwo!", expectedText: "one\n\ntwo" })),
      changed,
      stays("one", "two"),
      Story.when(Thread.editQueued(t1, 0, { text: "one!", expectedText: "one" })),
      Story.when(Thread.editQueued(t1, 1, { text: "two!" })),
      stays("one!", "two!"),
    );
  });

  it.effect("fits 200 waiting messages with files into the file limit of a message", () => {
    const story = Story.make({ name: "queue-join-many" });
    const t1 = Thread.ref("queue-join-many");
    const all = Array.from({ length: 200 }, (_, index) => `message ${index + 1}`);
    return story(
      Story.runningTurn(t1, "active"),
      ...all.map((text, index) =>
        Story.when(Thread.queue(t1, text, { attachments: [file(index)] })),
      ),
      Story.when(Thread.joinQueued(t1)),
      Story.projection(t1, (p) => {
        assert.deepEqual(
          waiting(p).map(({ message }) => message.attachments.length),
          [100, 100],
        );
        assert.equal(texts(p).join("\n\n"), all.join("\n\n"));
      }),
      Story.when(Thread.splitQueued(t1, 0)),
      Story.when(Thread.splitQueued(t1, 100)),
      Story.projection(t1, (p) => {
        assert.deepEqual(texts(p), all);
      }),
    );
  });
});

describe("Spec: why the queue waits", () => {
  const reasons = (p: OrchestrationV2ThreadProjection) =>
    waiting(p).map(({ run }) => [run.queueHeld === true, run.queueHeldReason]);

  it.effect("says that the person stopped the agent, also for a message sent later", () => {
    const story = Story.make({ name: "queue-reason-stop" });
    const t1 = Thread.ref("queue-reason-stop");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "waiting")),
      Story.when(Thread.stop(t1)),
      Story.turnInterrupts(t1),
      Story.projection(t1, (p) => {
        assert.deepEqual(reasons(p), [[true, "stopped"]]);
      }),
      Story.when(Thread.resumeQueue(t1)),
      Story.turnStarts(t1, "waiting"),
    );
  });

  it.effect("says that the turn failed", () => {
    const story = Story.make({ name: "queue-reason-failed" });
    const t1 = Thread.ref("queue-reason-failed");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "waiting")),
      Story.emit(
        Provider.turnFailed(t1, { message: "failed", class: "provider_error", code: "failed" }),
      ),
      Story.projection(t1, (p) => {
        assert.deepEqual(reasons(p), [[true, "failed"]]);
      }),
    );
  });

  it.effect("says that Fox restarted", () => {
    const story = Story.make({
      name: "queue-reason-restart",
      continueThreadsAfterServerUpdate: false,
    });
    const t1 = Thread.ref("queue-reason-restart");
    return story(
      Story.runningTurn(t1, "active"),
      Story.when(Thread.queue(t1, "waiting")),
      Story.reconcile("startup"),
      Story.projection(t1, (p) => {
        assert.deepEqual(reasons(p), [[true, "restarted"]]);
      }),
    );
  });
});

it.effect("a stopped chat goes on with its run first and its waiting messages after it", () => {
  const story = Story.make({ name: "stop-and-continue" });
  const t1 = Thread.ref("stop-and-continue");
  return story(
    Story.runningTurn(t1, "active"),
    Story.when(Thread.queue(t1, "later")),
    Story.when(Thread.interrupt(t1, { holdQueue: true })),
    Story.call(Provider.interruptTurn, { threadId: t1 }),
    Story.succeed(Provider.interruptTurn),
    Story.emit(Provider.turnInterrupted(t1, { promptDropped: true })),
    Story.when(Thread.continue(t1)),
    Story.turnStarts(t1, /active$/),
    Story.when(Thread.resumeQueue(t1)),
    Story.projection(t1, (p) => {
      assert.deepEqual(texts(p), ["later"]);
      assert.isTrue(waiting(p).every(({ run }) => run.queueHeld !== true));
    }),
    Story.emit(Provider.turnCompleted(t1)),
    Story.turnStarts(t1, "later"),
    Story.emit(Provider.turnCompleted(t1)),
  );
});
