import Foundation
import Testing

@testable import FoxKit

@Test(
  .enabled(if: ProcessInfo.processInfo.environment["FOX_KIT_LIVE"] == "1"), .timeLimit(.minutes(1)))
func phoneServer() async throws {
  guard let raw = readLine() else { throw FoxClientError.disconnected }
  let pair = try PhonePair(raw, "")
  let server = try RemoteServer(
    base: pair.base, credential: .pairing(pair.token),
    model: .init(instanceId: "devReplay", model: "multi-turn"))
  var list = server.shell().makeAsyncIterator()
  let initial = try #require(try await list.next())
  let project = try #require(initial.projects.first)
  try await server.link.reloadShell()
  #expect(try await list.next() == initial)
  #expect(try await server.providers().contains { $0.instanceId == "devReplay" })
  let id = UUID().uuidString
  let refs: BranchList = try await server.fetch(
    "vcs.listRefs", ["cwd": project.path, "refKind": "local"])
  try await server.create(
    project: project, id: id, title: "Phone replay", ref: refs.refs.first,
    model: .init(instanceId: "devReplay", model: "multi-turn"))
  while let next = try await list.next() {
    if next.chats.contains(where: { $0.id == id }) { break }
  }
  var feed = server.chat(id).makeAsyncIterator()
  guard case .snapshot = try await feed.next() else { throw FoxClientError.invalidFrame }
  try await server.send(.selectModel(id, .init(instanceId: "devReplay", model: "multi-turn")))
  let photo = try await server.upload(Data(contentsOf: URL(filePath: "photo.jpg")), base: pair.base)
  try await server.send(.deliver(id, text: "Hello", attachments: [photo]))
  var received = false
  while let event = try await feed.next() {
    if case .upsert(let row) = event, row.role == .user {
      received =
        row.text == "Hello" && row.attachments.first?.mimeType == photo.mimeType
        && row.attachments.first?.sizeBytes == photo.sizeBytes
      break
    }
  }
  #expect(received)
  try await server.send(.stop(id))
  for model in ["showcase", "question", "bench-stream"] {
    let chat = UUID().uuidString
    try await server.create(
      project: project, id: chat, title: model, ref: nil,
      model: .init(instanceId: "devReplay", model: model))
    var stream = server.chat(chat).makeAsyncIterator()
    guard case .snapshot = try await stream.next() else { throw FoxClientError.invalidFrame }
    try await server.send(
      .message(chat, text: "Add a clamp function next to sum and run the tests."))
    var handled = false
    for _ in 0..<160 {
      guard let update = try await stream.next() else { break }
      guard case .upsert(let row) = update else { continue }
      if row.waitingForReply, let request = row.requestID {
        switch row.detail {
        case .approval(_, _, _, nil):
          try await server.send(.approve(chat, requestID: request, decision: .accept))
        case .questions(let questions):
          let q = try #require(questions.first)
          let option = try #require(q.choices.first)
          try await server.send(
            .respond(chat, requestID: request, answers: [q.id: .text(option.value)]))
        default: throw FoxClientError.invalidFrame
        }
        handled = true
        break
      }
      if model == "bench-stream" && row.role == .assistant {
        try await server.send(.deliver(chat, text: "Later", mode: .queue))
        var check = server.chat(chat).makeAsyncIterator()
        guard case .snapshot(let rows) = try await check.next() else {
          throw FoxClientError.invalidFrame
        }
        #expect(rows.contains { $0.state == .queued })
        let run = try #require(row.runID)
        try await server.send(
          .deliver(chat, text: "Focus on the lower bound.", mode: .steer(runID: run)))
        try await server.send(.stop(chat))
        handled = true
        break
      }
    }
    #expect(handled)
  }
  let ref = TerminalRef(chatID: id, terminalID: UUID().uuidString)
  let size = TerminalSize(cols: 80, rows: 24)
  try await server.send(.openTerminal(ref, cwd: project.path, size: size))
  let session = server.terminal(ref, size: size)
  var result = ""
  for try await event in session.events() {
    switch event {
    case .snapshot: try await session.write(Data("echo $((171+72))works\r".utf8))
    case .output(let bytes): result += String(decoding: bytes, as: UTF8.self)
    case .exit(let code): throw FoxClientError.rejected("Shell exited \(code)")
    case .title: break
    }
    if result.contains("243works") { break }
  }
  #expect(result.contains("243works"))
  try await server.send(.closeTerminal(ref))
  try await server.signOut()
}
