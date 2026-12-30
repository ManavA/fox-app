// oxlint-disable effecttsgo/global-timers -- The native timer aborts the transport and bounds a model call even when it fails to answer.
import type {
  DecisionAnswer,
  DecisionKind,
  DecisionRequest,
  DecisionStatus,
  DecisionTrialScore,
} from "@t3tools/contracts/decisionEngine";

export type AskModel = (
  request: DecisionRequest,
  signal: AbortSignal,
) => Promise<{ readonly choice: string; readonly confidence: number } | undefined>;

function fixedRule({ kind, state, fallback }: DecisionRequest): string | undefined {
  switch (kind) {
    case "worker-question": {
      if (fallback === "question") return "question";
      const text = state.text ?? "";
      if (
        /^(?:can|could|would|will) you (?:confirm|tell|send|choose|provide|clarify|share)\b[^\n]*\?$/iu.test(
          text,
        )
      )
        return "question";
      return undefined;
    }
    case "lesson-relevance":
      return state.exact === "yes" ? "relevant" : undefined;
    case "check-focus":
      if (state.firstKind === "runtime" && state.secondKind === "test") return "first";
      return undefined;
  }
}

export const decisionRulesVersion = 3;

export class DecisionEngineCore {
  readonly #recent: Array<DecisionStatus["recent"][number]> = [];
  readonly #queues = new Map<DecisionKind, Promise<void>[]>();

  readonly #timeoutMs: number;
  readonly #now: () => number;
  constructor(
    timeoutMs = 1_500,
    now = () => Math.trunc(performance.timeOrigin + performance.now()),
  ) {
    this.#timeoutMs = timeoutMs;
    this.#now = now;
  }

  recent() {
    return this.#recent.slice().reverse();
  }

  async decide(
    request: DecisionRequest,
    ask?: AskModel,
    record = true,
    policyCurrent = () => true,
  ): Promise<DecisionAnswer> {
    const rule = fixedRule(request);
    const fallback = { choice: request.fallback, confidence: 0, by: "fallback" } as const;
    const answer =
      rule !== undefined && request.options.includes(rule)
        ? ({ choice: rule, confidence: 1, by: "rules" } as const)
        : ask === undefined
          ? fallback
          : await this.#ask(request, ask, fallback, policyCurrent);
    if (record) {
      this.#recent.push({
        kind: request.kind,
        by: answer.by,
        confidence: answer.confidence,
        at: this.#now(),
      });
      if (this.#recent.length > 200) this.#recent.shift();
    }
    return answer;
  }

  async #ask(
    request: DecisionRequest,
    ask: AskModel,
    fallback: DecisionAnswer,
    policyCurrent: () => boolean,
  ): Promise<DecisionAnswer> {
    const queue = this.#queues.get(request.kind) ?? [];
    this.#queues.set(request.kind, queue);
    if (queue.length >= 3) return fallback;
    const previous = queue.at(-1);
    const { promise, resolve } = Promise.withResolvers<void>();
    queue.push(promise);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<undefined>((done) => {
        timer = setTimeout(() => {
          controller.abort();
          done(undefined);
        }, this.#timeoutMs);
      });
      if (previous) await Promise.race([previous, timeout]);
      if (controller.signal.aborted || !policyCurrent()) return fallback;
      const answer = await Promise.race([ask(request, controller.signal), timeout]);
      return answer &&
        policyCurrent() &&
        request.options.includes(answer.choice) &&
        Number.isFinite(answer.confidence) &&
        answer.confidence >= 0.85 &&
        answer.confidence <= 1
        ? { ...answer, by: "model" }
        : fallback;
    } catch {
      return fallback;
    } finally {
      clearTimeout(timer);
      const release = () => {
        queue.splice(queue.indexOf(promise), 1);
        resolve();
      };
      if (previous) void previous.then(release);
      else release();
    }
  }
}

export function shouldEnable(rules: DecisionTrialScore, model: DecisionTrialScore) {
  const count = rules.right + rules.wrong;
  return (
    count > 0 &&
    model.right - rules.right >= Math.ceil(count / 10) &&
    model.wrong <= rules.wrong &&
    model.harmful === 0 &&
    model.modelCalls > 0 &&
    model.medianMs < 1_000
  );
}
