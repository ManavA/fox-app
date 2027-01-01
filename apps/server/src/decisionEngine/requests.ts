import type { DecisionRequest } from "@t3tools/contracts/decisionEngine";

const REQUEST_FOR_REPLY = [
  /\?|\b(?:need|require|await|wait(?:ing)? for)\b[^\r\n]{0,80}\b(?:authori[sz]ation|approval|permission|confirmation|go-ahead|answer|reply|response|decision|choice|preference|input|you)\b/iu,
  /\b(?:please (?:advise|confirm|choose|clarify|reply|approve|respond|tell me|let me know)|(?:let me know|tell me) (?:what|which|whether|how|if))\b/iu,
  /\b(?:(?:can|could|would|will) you|I(?: would|[’']d) like you to|I ask you to) (?:confirm|approve|clarify|choose|provide|send|decide|reply|respond|tell me|share)\b/iu,
  /\b(?:once|until|before)\s+(?:you|I hear|we hear)\b|\b(?:once|until)\b[^\r\n]{0,100}\b(?:is clear|is decided|make a choice|settle|pick)\b/iu,
  /\b(?:blocked|paused|waiting|on hold|can't continue|cannot continue)\b[^\r\n]{0,100}\b(?:until|pending|for|before)\b|\bstill the matter of\b/iu,
  /\b(?:I need|we need|needs)\b[^\r\n]{0,100}\b(?:version|which|whether|before proceeding|to validate)\b|\b(?:yours|up to you) to (?:choose|pick|decide)\b|\b(?:has to|must|will) wait for\b/iu,
];
export function workerQuestionText(text: string) {
  const paragraphs = text.trim().split(/\n\s*\n/u);
  const paragraph = paragraphs.findLast((part) =>
    REQUEST_FOR_REPLY.some((pattern) => pattern.test(part)),
  );
  if (!paragraph || paragraph.length <= 150) return paragraph;
  const sentences = paragraph.split(/(?<=[.!?])\s+/u);
  const sentence = sentences.findLast((part) =>
    REQUEST_FOR_REPLY.some((pattern) => pattern.test(part)),
  );
  if (!sentence || sentence.length <= 150) return sentence ?? paragraph;
  const match =
    REQUEST_FOR_REPLY.map((pattern) => pattern.exec(sentence)?.index ?? -1)
      .filter((index) => index >= 0)
      .sort((left, right) => left - right)[0] ?? 0;
  const from = Math.max(0, match - 60);
  return from > 0 ? `…${sentence.slice(from)}` : sentence;
}

export function workerQuestionRequest(text: string): DecisionRequest {
  return {
    kind: "worker-question",
    state: {
      text: text.length > 4_000 ? `${text.slice(0, 1_999)}\n…\n${text.slice(-1_998)}` : text,
    },
    options: ["question", "report"],
    fallback: workerQuestionText(text) ? "question" : "report",
  };
}

export function lessonRelevanceRequest(
  task: string,
  lesson: string,
  exact: boolean,
): DecisionRequest {
  return {
    kind: "lesson-relevance",
    state: {
      task: task.slice(0, 8_000),
      lesson: lesson.slice(0, 4_000),
      ...(exact ? { exact: "yes" } : {}),
    },
    options: ["relevant", "unrelated"],
    fallback: exact ? "relevant" : "unrelated",
  };
}

interface Caller {
  readonly path: string;
  readonly caller: string;
  readonly target: string;
}

const callerKind = (path: string) =>
  /(?:^|\/)(?:tests?|__tests__)(?:\/|$)|\.(?:test|spec)\./u.test(path)
    ? "test"
    : /\.[cm]?[jt]sx?$/u.test(path)
      ? "runtime"
      : "other";

export function checkFocusRequest(first: Caller, second: Caller): DecisionRequest {
  return {
    kind: "check-focus",
    state: {
      first: `${first.path}: ${first.caller}`,
      second: `${second.path}: ${second.caller}`,
      firstKind: callerKind(first.path),
      secondKind: callerKind(second.path),
      target: `${first.target} / ${second.target}`,
    },
    options: ["first", "second"],
    fallback: "first",
  };
}
