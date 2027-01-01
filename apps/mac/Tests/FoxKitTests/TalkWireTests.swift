import Foundation
import Testing

@testable import FoxKit

@Test func aQuestionKeepsTheSampleOfAChoiceAndSaysWhetherItMayBeDismissed() throws {
  for (mode, may) in [(#","responseMode":"message""#, true), ("", false)] {
    var cursor = Cursor(sequence: 0, log: "fixture")
    let wire = try JSONDecoder().decode(WireChat.self, from: Data("""
      {"kind":"snapshot","snapshotSequence":3,"projection":{"runtimeRequests":[],"runs":[],"providerTurns":[],"messages":[],
        "turnItems":[{"id":"ask","type":"user_input_request","requestId":"r","status":"waiting","startedAt":"2026-04-01T10:00:02Z"\(mode),
          "questions":[{"id":"one","question":"Which one?","options":[{"label":"A","description":"First","preview":"let a = 1"}]}]}]}}
      """.utf8))
    guard case .snapshot(let rows) = cursor.apply(wire), let row = rows.first, case .questions(let list)? = row.detail else {
      Issue.record("No question"); return
    }
    #expect(list.first?.choices.first?.preview == "let a = 1")
    #expect(row.mayDismiss == may)
  }
}

@Test func filesTravelWithAnAnswerAndAQueuedEdit() throws {
  let file = Attachment(type: .file, id: "up", name: "notes.txt", mimeType: "text/plain", sizeBytes: 3)
  func fields(_ value: some Encodable) throws -> [String: Any] {
    try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? [String: Any])
  }
  let answer = try fields(WireAnswer(type: Wire.runtimeRequestRespond, commandId: "c", threadId: "t", requestId: "r",
    answers: ["one": .text("")], attachmentsByQuestionId: ["one": [file]], decision: nil, feedback: nil))
  let sent = try #require(answer["attachmentsByQuestionId"] as? [String: [[String: Any]]])
  #expect(sent["one"]?.first?["id"] as? String == "up")
  let words = try fields(WireQueuedEdit(threadId: "t", commandId: "c", runId: "run", text: "New", expectedText: "Old", attachments: nil))
  #expect(words["attachments"] == nil && words["type"] as? String == "queued-run.edit" && words["expectedText"] as? String == "Old")
  let files = try fields(WireQueuedEdit(threadId: "t", commandId: "c", runId: "run", text: "New", expectedText: nil, attachments: [file]))
  #expect((files["attachments"] as? [[String: Any]])?.count == 1)
}

@Test func aCompletedQuestionKeepsItsAnswerFilesWhenReloaded() throws {
  var cursor = Cursor(sequence: 0, log: "fixture")
  let wire = try JSONDecoder().decode(WireChat.self, from: Data("""
    {"kind":"snapshot","snapshotSequence":3,"projection":{"runtimeRequests":[],"runs":[],"providerTurns":[],"messages":[],
      "turnItems":[{"id":"ask","type":"user_input_request","requestId":"r","status":"completed","startedAt":"2026-04-01T10:00:02Z",
        "questions":[{"id":"one","question":"Which one?","options":[{"label":"A"}]}],
        "questionAnswer":{"requestId":"r","answers":{"one":"A"},"attachmentsByQuestionId":{
          "one":[{"type":"file","id":"saved","name":"notes.txt","mimeType":"text/plain","sizeBytes":4}]}}}]}}
    """.utf8))
  guard case .snapshot(let rows) = cursor.apply(wire) else { Issue.record("No question"); return }
  let row = try #require(rows.first { $0.id == "ask" })
  #expect(row.attachments.map(\.id) == ["saved"])
}
