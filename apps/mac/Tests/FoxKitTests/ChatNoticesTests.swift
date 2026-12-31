import Foundation
import Testing

@testable import FoxKit

private func thread(_ fields: String, status: String = "failed") throws -> Chat {
  try JSONDecoder().decode(WireThread.self, from: Data("""
    {"id":"t","projectId":"p","title":"Legend","status":"\(status)","updatedAt":"2026-12-30T10:00:00.000Z",
     "lineage":{},"latestRunId":"run","latestRunCompletedAt":"2026-12-30T10:00:00.000Z"\(fields)}
    """.utf8)).row
}

@Test func usedUpAgentGivesAResetTimeAndAWait() throws {
  let limit = #","lastErrorClass":"usage_limit","usageLimitResetAt":"2026-12-30T15:40:00.000Z""#
  let stopped = try #require(try thread(limit).limit)
  #expect(stopped.runID == "run" && !stopped.waiting)
  #expect(stopped.resetsAt == date("2026-12-30T15:40:00.000Z"))
  #expect(stopped.retryTime == "2026-12-30T15:40:00.000Z")
  let waits = limit + #","limitRecovery":{"runId":"run","resetAt":"2026-12-30T15:40:00.000Z","autoResume":true}"#
  #expect(try thread(waits).limit?.waiting == true)
  let old = limit + #","limitRecovery":{"runId":"earlier","resetAt":"2026-12-30T15:40:00.000Z","autoResume":true}"#
  #expect(try thread(old).limit?.waiting == false)
  #expect(try thread(limit, status: "completed").limit == nil)
  #expect(try thread(limit + #","settledOverride":"settled""#).limit == nil)
  #expect(try thread(#","lastErrorClass":"network""#).limit == nil)
}

@Test func aLimitWithoutAResetTimeTriesAgainSoon() throws {
  let past = #","lastErrorClass":"usage_limit","usageLimitResetAt":"2026-12-30T09:00:00.000Z""#
  let limit = try #require(try thread(past).limit)
  #expect(limit.resetsAt == nil)
  #expect(limit.retryAt == date("2026-12-30T10:02:00.000Z"))
}

@Test func onlySignedInAgentsWithRoomTakeOver() throws {
  let providers = try JSONDecoder().decode([Provider].self, from: Data("""
    [{"instanceId":"codex","driver":"codex","displayName":"Codex","status":"ready","auth":{"status":"authenticated"},
      "usageLimits":{"windows":[],"credentialFingerprint":"one"},"models":[{"slug":"gpt-6","name":"6"}]},
     {"instanceId":"same","driver":"codex","status":"ready","auth":{"status":"authenticated"},
      "usageLimits":{"windows":[],"credentialFingerprint":"one"},"models":[{"slug":"gpt-6","name":"6"}]},
     {"instanceId":"out","driver":"cursor","status":"ready","auth":{"status":"unauthenticated"},
      "models":[{"slug":"auto","name":"Auto"}]},
     {"instanceId":"empty","driver":"kiro","status":"ready","auth":{"status":"authenticated"},
      "usageLimits":{"windows":[{"label":"Week","usedPercent":100}]},"models":[{"slug":"kiro","name":"Kiro"}]},
     {"instanceId":"claudeAgent","driver":"claudeAgent","displayName":"Claude","status":"ready",
      "auth":{"status":"authenticated"},"supportedRuntimeModes":["full-access"],
      "models":[{"slug":"claude-haiku-5","name":"Haiku"},{"slug":"claude-opus-5","name":"Opus"}]}]
    """.utf8))
  let open = Provider.continuations(providers, after: "codex", permission: "full-access", interaction: "default")
  #expect(open.map(\.name) == ["Claude"])
  #expect(open.first?.model.model == "claude-opus-5")
  #expect(Provider.continuations(providers, after: "codex", permission: "approval-required", interaction: nil).isEmpty)
  #expect(Provider.continuations(providers, after: "codex", permission: nil, interaction: "plan").isEmpty)
}

@Test func continuingNamesTheStoppedRunAndTheModel() throws {
  let input = LimitContinuation(chat: "t", run: "run", model: .init(instanceId: "claudeAgent", model: "claude-opus-5"))
  let value = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as? [String: Any])
  #expect(value["type"] as? String == "message.dispatch")
  #expect(value["manualContinuationOfRunId"] as? String == "run")
  #expect((value["modelSelection"] as? [String: Any])?["instanceId"] as? String == "claudeAgent")
  #expect((value["dispatchMode"] as? [String: String])?["type"] == "start_immediately")
}

@Test func movesGuestsAndClashesReachTheChat() throws {
  let moving = try thread(#","handoff":{"state":"pending","handoffId":"h","environmentId":"e","label":"Studio"},"pendingGuestMessageCount":2"#)
  #expect(moving.handoff?.label == "Studio" && moving.handoff?.closesChat == false && moving.guestMessages == 2)
  #expect(ChatHandoff(state: "departed", handoffId: "h", environmentId: "e", label: "Studio", threadId: "x").closesChat)
  let share = try JSONDecoder().decode(GuestShare.self, from: Data("""
    {"id":"s","host":"h","createdAt":"2026-12-30T10:00:00.000Z","expiresAt":"2026-12-31T10:00:00.000Z","guestName":null,
     "messages":[{"id":"a","text":"Old","status":"sent","submittedAt":"2026-12-30T10:00:00.000Z"},
      {"id":"b","text":"Try the short label","status":"pending","submittedAt":"2026-12-30T10:00:00.000Z"}]}
    """.utf8))
  #expect(share.pending.map(\.id) == ["b"])
  let clash = ChatClash(id: "c", symbol: "total()", path: "total.ts",
    left: .init(threadIds: ["t"], title: "Legend", path: "total.ts", before: "a\nb\n", after: "a\nc\n"),
    right: .init(threadIds: ["u"], title: "Round invoices", path: "total.ts", before: "a\nb\n", after: "a\nd\n"))
  #expect(clash.other(than: "t")?.title == "Round invoices")
  #expect(clash.other(than: ComputerID.join("mac", "u"))?.title == "Legend")
  #expect(clash.other(than: "z") == nil)
  #expect(clash.left.patch == "@@ -1,2 +1,2 @@\n a\n-b\n+c")
}
