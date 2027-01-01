import Foundation
import Testing

@testable import FoxKit

@Test func shellTaskProgressMatchesWorkingChatAndClearsOnFinish() throws {
  func chat(_ status: String, progress: String) throws -> Chat {
    let data = Data("""
      {"id":"trail","projectId":"map","title":"Trail map","status":"\(status)",
       "updatedAt":"2026-12-01T10:00:00.000Z","lineage":{},"todoProgress":\(progress)}
      """.utf8)
    return try JSONDecoder().decode(WireThread.self, from: data).row
  }

  let count = #"{"current":3,"total":7}"#
  let working = try chat("running", progress: count)
  #expect(working.todoProgress?.current == 3)
  #expect(working.todoProgress?.total == 7)
  #expect(try chat("completed", progress: count).todoProgress == nil)
  #expect(try chat("running", progress: "null").todoProgress == nil)
}

@Test func taskProgressReloadsAndUpdatesFromReportedPlanArtifact() throws {
  let snapshot = Data(#"""
    {"kind":"snapshot","snapshotSequence":2,"projection":{"messages":[],"turnItems":[
      {"id":"item","planId":"trail-plan","runId":"owner","type":"todo_list","status":"completed",
       "steps":[{"id":"read","text":"Read notes","status":"pending"}]}
    ],"plans":[
      {"id":"trail-plan","kind":"todo_list","status":"active","runId":"owner","reportedByRunId":"reporter",
       "steps":[{"id":"read","text":"Read notes","status":"completed","durationMs":42000},
                {"id":"draw","text":"Draw the map","status":"running"}]}
    ]}}
    """#.utf8)
  var cursor = Cursor()
  let decoder = JSONDecoder()
  guard case .snapshot(let rows) = cursor.apply(try decoder.decode(WireChat.self, from: snapshot)) else {
    Issue.record("Missing task list snapshot")
    return
  }
  let row = try #require(rows.first)
  #expect(row.id == "item")
  #expect(row.taskProgress?.current.text == "Draw the map")
  #expect(row.taskProgress?.steps.first?.durationMs == 42000)

  let event = Data(#"""
    {"kind":"event","sequence":3,"event":{"type":"plan.updated","payload":
      {"id":"trail-plan","kind":"todo_list","status":"completed","runId":"owner","reportedByRunId":"reporter",
       "steps":[{"id":"read","text":"Read notes","status":"completed"},
                {"id":"draw","text":"Draw the map","status":"completed"}]}
    }}
    """#.utf8)
  guard case .upsert(let updated) = cursor.apply(try decoder.decode(WireChat.self, from: event)) else {
    Issue.record("Missing reported task list update")
    return
  }
  #expect(updated.id == row.id)
  #expect(updated.taskProgress == nil)
}
