import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { makeAggregateState } from "./agentActivityAggregate.ts";
import * as AgentActivityAlerts from "./agentActivityAlerts.ts";
import {
  attentionTransitionRows,
  terminalTransitionRows,
  shouldAlertForActivity,
} from "./agentActivityAlerts.ts";
import { androidAlertForAggregate } from "./FcmDeliveries.ts";
import { androidActivityData, fitFcmPayloads } from "./fcmPayloads.ts";

const state: RelayAgentActivityState = {
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("thread"),
  projectTitle: "Project",
  threadTitle: "Thread",
  modelTitle: "Model",
  headline: "Working",
  phase: "running",
  updatedAt: "1970-01-01T00:00:00.000Z",
  deepLink: "/threads/env/thread",
};
const preferences = {
  notificationsEnabled: true,
  liveActivitiesEnabled: true,
  notifyOnApproval: true,
  notifyOnInput: true,
  notifyOnCompletion: true,
  notifyOnFailure: true,
};
const aggregate = (states: RelayAgentActivityState[]) =>
  makeAggregateState({ activeStates: states, terminalState: null, nowMs: 0 })!;

describe("shared agent activity policy", () => {
  it.each(["waiting_for_approval"] as const)(
    "keeps an older %s ahead of five running rows",
    (phase) => {
      const running = Array.from({ length: 5 }, (_, i) => ({
        ...state,
        threadId: ThreadId.make(`running-${i}`),
      }));
      const waiting = { ...state, phase, updatedAt: "1969-12-31T23:59:00.000Z" };
      const next = aggregate([...running, waiting]);
      expect(next.activities[0]?.threadId).toBe(state.threadId);
      expect(next.activeCount).toBe(6);
      expect(next.activities).toHaveLength(5);
      expect(
        attentionTransitionRows({
          previousAggregate: aggregate(running),
          nextAggregate: next,
          preferences,
        }),
      ).toMatchObject([{ threadId: state.threadId }]);
    },
  );

  it("allows fresh unobserved completions for events, but not reconciliation or repeats", () => {
    const previousAggregate = aggregate([
      { ...state, threadId: ThreadId.make("old"), phase: "completed" },
    ]);
    const nextAggregate = aggregate([{ ...state, phase: "completed" }]);
    const input = { previousAggregate, nextAggregate, preferences, nowMs: 0 };
    expect(terminalTransitionRows(input)).toEqual([]);
    expect(terminalTransitionRows({ ...input, includeUnobserved: true })).toHaveLength(1);
    expect(
      terminalTransitionRows({
        ...input,
        includeUnobserved: true,
        previousAggregate: nextAggregate,
      }),
    ).toEqual([]);
    expect(terminalTransitionRows({ ...input, includeUnobserved: true, nowMs: 180_000 })).toEqual(
      [],
    );
  });

  it("checks current permission, event preferences, and freshness together", () => {
    const input = { ...state, phase: "completed" as const, preferences, nowMs: 0 };
    expect(shouldAlertForActivity(input)).toBe(true);
    expect(
      shouldAlertForActivity({
        ...input,
        preferences: { ...preferences, notificationsEnabled: false },
      }),
    ).toBe(false);
    expect(
      shouldAlertForActivity({
        ...input,
        preferences: { ...preferences, notifyOnCompletion: false },
      }),
    ).toBe(false);
    expect(shouldAlertForActivity({ ...input, nowMs: 180_000 })).toBe(false);
  });

  it("opens a chat from a grouped phone alert", () => {
    const alert = androidAlertForAggregate({
      previousAggregate: { activities: [] },
      nextAggregate: aggregate([
        { ...state, phase: "waiting_for_approval" },
        {
          ...state,
          threadId: ThreadId.make("second"),
          deepLink: "/threads/env/second",
          phase: "waiting_for_input",
        },
      ]),
      preferences,
      nowMs: 0,
    });
    expect(alert).toMatchObject({ alert_grouped: "true", alert_path: "/threads/env/thread" });
  });
  it("keeps a quiet completion visible and turns off failures by preference", () => {
    const input = {
      preferences: {
        ...preferences,
        alertModes: { needsYouAlert: "sound", doneAlert: "quiet", failedAlert: "off" } as const,
      },
      previousAggregate: aggregate([state]),
      nowMs: 0,
    };
    expect(
      AgentActivityAlerts.alertForNewlyTerminal({
        ...input,
        nextAggregate: aggregate([{ ...state, phase: "completed" }]),
      }),
    ).toMatchObject({ title: "Thread", quiet: true });
    expect(
      AgentActivityAlerts.alertForNewlyTerminal({
        ...input,
        nextAggregate: aggregate([{ ...state, phase: "failed" }]),
      }),
    ).toBeNull();
  });
  const hourMs = 60 * 60 * 1_000;

  it("drops expired rows from the aggregate", () => {
    const fresh: RelayAgentActivityState = {
      ...state,
      threadId: ThreadId.make("thread-fresh"),
      updatedAt: "1970-01-01T03:00:00.000Z",
    };
    const next = makeAggregateState({
      activeStates: [state, fresh],
      terminalState: null,
      nowMs: 3 * hourMs,
    });
    expect(next?.activeCount).toBe(1);
    expect(next?.activities).toMatchObject([{ threadId: "thread-fresh" }]);
  });

  it("still reports the terminal state when active rows have expired", () => {
    const terminalState: RelayAgentActivityState = {
      ...state,
      phase: "completed",
      updatedAt: "1970-01-01T03:00:00.000Z",
    };
    const next = makeAggregateState({
      activeStates: [state],
      terminalState,
      nowMs: 3 * hourMs,
    });
    expect(next?.activeCount).toBe(0);
    expect(next?.activities).toMatchObject([{ phase: "completed" }]);
  });

  it("keeps a recently finished thread visible as Done beside active agents", () => {
    const active: RelayAgentActivityState = {
      ...state,
      threadId: ThreadId.make("thread-active"),
      updatedAt: "1970-01-01T00:58:00.000Z",
    };
    const justCompleted: RelayAgentActivityState = {
      ...state,
      threadId: ThreadId.make("thread-done"),
      phase: "completed",
      updatedAt: "1970-01-01T00:59:00.000Z",
    };
    const next = makeAggregateState({
      activeStates: [active, justCompleted],
      terminalState: null,
      nowMs: hourMs,
    });
    expect(next?.activeCount).toBe(1);
    expect(next?.subtitle).toBe("Agent work in progress");
    expect(next?.activities).toMatchObject([
      { threadId: "thread-active", phase: "running" },
      { threadId: "thread-done", phase: "completed", status: "Done" },
    ]);
    expect(next?.updatedAt).toBe("1970-01-01T00:59:00.000Z");
  });

  it("keeps showing recently finished work when nothing is active and expires it after 15 minutes", () => {
    const lingeringCompleted: RelayAgentActivityState = {
      ...state,
      phase: "completed",
      updatedAt: "1970-01-01T00:59:00.000Z",
    };
    const next = makeAggregateState({
      activeStates: [lingeringCompleted],
      terminalState: null,
      nowMs: hourMs,
    });
    expect(next).toMatchObject({
      activeCount: 0,
      subtitle: "Agent work completed",
      activities: [{ phase: "completed", status: "Done" }],
    });
    expect(
      makeAggregateState({
        activeStates: [{ ...lingeringCompleted, updatedAt: "1970-01-01T00:44:00.000Z" }],
        terminalState: null,
        nowMs: hourMs,
      }),
    ).toBeNull();
  });

  it("alerts on attention transitions and terminal transitions, staying silent without a baseline", () => {
    const base = aggregate([state]);
    const attentionRow = {
      ...base.activities[0]!,
      threadId: ThreadId.make("thread-2"),
      threadTitle: "Blocked thread",
      phase: "waiting_for_approval" as const,
      status: "Approval",
    };
    expect(
      AgentActivityAlerts.alertForAttentionTransition({
        previousAggregate: base,
        nextAggregate: { ...base, activeCount: 2, activities: [...base.activities, attentionRow] },
        preferences,
      }),
    ).toEqual({ title: "Blocked thread", body: "Needs approval · Project" });
    const says = (row: object) =>
      AgentActivityAlerts.alertForActivityRows([{ ...attentionRow, ...row }])?.body;
    expect(says({ asks: "command" })).toBe("Wants to run a command · Project");
    expect(says({ asks: "a newer kind" })).toBe("Needs approval · Project");
    expect(says({ phase: "waiting_for_input", asks: "question" })).toBe("Has a question · Project");
    expect(says({ phase: "waiting_for_input" })).toBe("Needs you · Project");
    expect(says({ phase: "completed", status: "Done" })).toBe("Done: Project");
    expect(
      AgentActivityAlerts.alertForAttentionTransition({
        previousAggregate: null,
        nextAggregate: { ...base, activities: [attentionRow] },
        preferences,
      }),
    ).toBeNull();

    const doneRow = { ...base.activities[0]!, phase: "completed" as const, status: "Done" };
    const next = { ...base, activeCount: 0, activities: [attentionRow, doneRow] };
    expect(
      AgentActivityAlerts.alertForNewlyTerminal({
        previousAggregate: base,
        nextAggregate: next,
        preferences,
        nowMs: 0,
      }),
    ).toEqual({ title: "Thread", body: "Done: Project" });
    expect(
      AgentActivityAlerts.alertForNewlyTerminal({
        previousAggregate: base,
        nextAggregate: next,
        preferences: { ...preferences, notifyOnCompletion: false },
        nowMs: 0,
      }),
    ).toBeNull();
  });

  it.each([{ includeActivity: false }, { includeActivity: true }])(
    "keeps every grouped route within the FCM budget (card=$includeActivity)",
    ({ includeActivity }) => {
      const paths = Array.from(
        { length: 5 },
        (_, i) => `/threads/${"e".repeat(200)}/${i}${"t".repeat(290)}`,
      );
      const nextAggregate = aggregate(
        paths.map((deepLink, i) => ({
          ...state,
          threadId: ThreadId.make(`thread-${i}`),
          threadTitle: "🤖".repeat(120),
          phase: "waiting_for_approval",
          deepLink,
        })),
      );
      const payloads = fitFcmPayloads({
        ...(includeActivity ? androidActivityData(nextAggregate) : {}),
        ...androidAlertForAggregate({
          previousAggregate: { activities: [] },
          nextAggregate,
          preferences,
          nowMs: 0,
        }),
        alert_id: "a".repeat(64),
      });
      expect(payloads.length > 1).toBe(includeActivity);
      expect(new Set(payloads.map((data) => data.alert_id)).size).toBe(payloads.length);
      if (includeActivity) {
        const reversed = fitFcmPayloads({
          ...androidActivityData(nextAggregate),
          ...androidAlertForAggregate({
            previousAggregate: { activities: [] },
            nextAggregate: {
              ...nextAggregate,
              activities: [...nextAggregate.activities].reverse(),
            },
            preferences,
            nowMs: 0,
          }),
          alert_id: "a".repeat(64),
        });
        expect(reversed.map((data) => data.alert_id)).toEqual(
          payloads.map((data) => data.alert_id),
        );
      }
      expect(
        payloads.flatMap((data) => {
          expect(new TextEncoder().encode(JSON.stringify(data)).length).toBeLessThanOrEqual(3800);
          const retainedPaths: string[] = JSON.parse(data.alert_attention_paths!);
          const retainedTitles: string[] = JSON.parse(data.alert_attention_titles!);
          expect(data.alert_path).toBe(retainedPaths[0]);
          expect(retainedTitles).toHaveLength(retainedPaths.length);
          return retainedPaths;
        }),
      ).toEqual(paths);
    },
  );

  it("fits five Unicode rows and a grouped alert in the FCM budget without corrupting text or routes", () => {
    const longTitle = '🤖漢字"\\'.repeat(30);
    const fiveRows = aggregate(
      Array.from({ length: 5 }, (_, i) => ({
        ...state,
        threadId: ThreadId.make(`thread-${i}`),
        threadTitle: longTitle,
        projectTitle: longTitle,
      })),
    );
    const [data] = fitFcmPayloads({
      ...androidActivityData(fiveRows),
      t3_kind: "agent_activity",
      device_id: "d".repeat(128),
      user_id: "u".repeat(128),
      updated_at: "1788780000000",
      alert_id: "a".repeat(64),
      alert_title: "5 agents finished",
      alert_body: Array(5).fill(longTitle).join(", "),
      alert_path: "/threads/env/thread",
    });
    expect(data).toBeDefined();
    if (!data) return;
    expect(new TextEncoder().encode(JSON.stringify(data)).length).toBeLessThanOrEqual(3800);
    expect(data.alert_path).toBe("/threads/env/thread");
    expect(data.activity_path).toBe("/threads/env/thread");
    expect(data.alert_id).toBe("a".repeat(64));
    expect(data.activity_line_4).toContain("Working\t");
    for (const value of Object.values(data)) {
      expect(new TextDecoder().decode(new TextEncoder().encode(value))).toBe(value);
    }
  });
});
