import Foundation
import Testing

@testable import FoxKit

@Test func conversationProjectsAutomationDeliveryRecoveryAndUsage() throws {
  let decoder = JSONDecoder()
  func read(_ json: String) throws -> WireChat {
    try decoder.decode(WireChat.self, from: Data(json.utf8))
  }
  var cursor = Cursor(sequence: 0, log: "fixture")
  let initial = try read(
    #"""
    {"kind":"snapshot","snapshotSequence":20,"projection":{
      "runtimeRequests":[{"id":"approval","responseCapability":{"type":"not_resumable"}}],
      "runs":[{"id":"run","status":"running","userMessageId":"prompt","activeAttemptId":"attempt"}],
      "providerTurns":[{"id":"turn","runAttemptId":"attempt","turnTokenUsage":{"usageStatus":"complete","inputTokens":90,"outputTokens":10}}],
      "messages":[
        {"id":"prompt","role":"user","text":"Check the fixture","createdAt":"2026-04-01T10:00:00Z","runId":"run","streaming":false},
        {"id":"answer","role":"assistant","text":"Ready","createdAt":"2026-04-01T10:00:10Z","runId":"run","streaming":false}],
      "turnItems":[
        {"id":"input","type":"user_message","messageId":"prompt","runId":"run","scheduledTaskId":"task","inputIntent":"promoted_queued_to_steer","status":"pending"},
        {"id":"request","type":"approval_request","requestId":"approval","runId":"run","status":"waiting","startedAt":"2026-04-01T10:00:02Z"},
        {"id":"error","type":"error","runId":"run","status":"failed","startedAt":"2026-04-01T10:00:03Z","failure":{"class":"usage_limit","message":"Try again later","resetAt":"2026-04-01T12:00:00Z"}},
        {"id":"worker","type":"subagent","runId":"run","status":"completed","startedAt":"2026-04-01T10:00:05Z","driver":"codex","childThreadId":"worker-chat","title":"Fixture review","result":"Passed"},
        {"id":"creation","type":"thread_created","runId":"run","status":"completed","startedAt":"2026-04-01T10:00:06Z","targetThreadId":"created-chat"}]
    }}
    """#)
  guard case .snapshot(let rows) = cursor.apply(initial) else {
    Issue.record("Missing snapshot")
    return
  }
  let byID = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0) })
  #expect(byID["prompt"]?.scheduledTaskID == "task")
  #expect(byID["prompt"]?.inputIntent == "promoted_queued_to_steer")
  #expect(byID["prompt"]?.deliveryState == .pending)
  #expect(byID["request"]?.responseCapability == "not_resumable")
  #expect(byID["error"]?.retryAt != nil)
  #expect(byID["worker"]?.targetChatID == "worker-chat")
  #expect(byID["creation"]?.targetChatID == "created-chat")
  #expect(byID["answer"]?.contextTokens == 100)
  let delivered = try read(
    #"""
    {"kind":"event","sequence":21,"event":{"type":"turn-item.updated","payload":{
      "id":"input","type":"user_message","messageId":"prompt","runId":"run","inputIntent":"promoted_queued_to_steer","status":"completed"
    }}}
    """#)
  guard case .upsert(let prompt) = cursor.apply(delivered) else {
    Issue.record("Missing delivery update")
    return
  }
  #expect(prompt.id == "prompt" && prompt.deliveryState == .completed)
  var changes: [ChatUpdate] = []
  cursor.changes(
    try read(
      #"""
      {"kind":"event","sequence":22,"event":{"type":"provider-turn.updated","payload":{
        "id":"turn","runAttemptId":"attempt","turnTokenUsage":{"usageStatus":"complete","inputTokens":100,"outputTokens":25}
      }}}
      """#)
  ) { changes.append($0) }
  #expect(changes.count == 1)
  guard case .upsert(let reply)? = changes.first else {
    Issue.record("Missing usage update")
    return
  }
  #expect(reply.id == "answer" && reply.contextTokens == 125)
}

@Test func proposedPlanKeepsContractIdentityInSnapshotDeltaAndDispatch() throws {
  let decoder = JSONDecoder()
  let initial = try decoder.decode(WireChatPlans.self, from: Data("""
    {"kind":"snapshot","snapshotSequence":20,"projection":{"messages":[],"turnItems":[
      {"id":"item-one","type":"proposed_plan","planId":"plan-one","markdown":"First plan","streaming":false},
      {"id":"item-two","type":"proposed_plan","planId":"plan-two","markdown":"Second plan","streaming":false}]}}
    """.utf8))
  var cursor = Cursor(sequence: 0)
  guard case .snapshot(let rows) = cursor.apply(initial.chat, planIDs: initial.planIDs) else {
    Issue.record("Expected a plan snapshot")
    return
  }
  #expect(rows.first { $0.id == "item-one" }?.planID == "plan-one")
  #expect(rows.first { $0.id == "item-two" }?.planID == "plan-two")
  let delta = try decoder.decode(WireChatPlans.self, from: Data("""
    {"kind":"event","sequence":21,"event":{"type":"turn-item.updated","payload":
      {"id":"item-two","type":"proposed_plan","planId":"plan-two","markdown":"Revised second plan","streaming":false}}}
    """.utf8))
  guard case .upsert(let revised) = cursor.apply(delta.chat, planIDs: delta.planIDs) else {
    Issue.record("Expected a plan update")
    return
  }
  let message = WireSend(type: Wire.messageDispatch, commandId: "command", threadId: "chat", createdBy: "user",
    creationSource: "web", messageId: "message", text: revised.text, attachments: [],
    dispatchMode: Delivery.immediate.wire, freshContext: nil, manualContinuationOfRunId: nil, context: nil)
  let data = try JSONEncoder().encode(PlanImplementationMessage(message: message, planId: try #require(revised.planID)))
  let command = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
  #expect(command["type"] as? String == "message.dispatch")
  #expect(command["sourcePlanRef"] as? [String: String] == ["threadId": "chat", "planId": "plan-two"])
  #expect((command["text"] as? String)?.contains("Revised second plan") == true)
}
