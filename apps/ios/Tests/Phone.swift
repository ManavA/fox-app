import Foundation
import Testing

@testable import FoxKit

@Test func phonePairing() throws {
  let link = try PhonePair("https://host.local:3030/sub/pair#token=a%2Bb", "")
  #expect(link.base.absoluteString == "https://host.local:3030/sub")
  #expect(link.token == "a+b")
  #expect(throws: FoxClientError.self) { try PhonePair("file:///pair#token=a", "") }
  #expect(try PhonePair("mac.local:3333", "123").base.scheme == "http")
}

@Test func phoneOrder() {
  #expect(
    [ChatStatus.idle, .working, .needsYou, .done].sorted { $0.rank < $1.rank } == [
      .needsYou, .working, .done, .idle,
    ])
}

@Test func phoneDetails() async throws {
  let sample = FixtureServer(project: .phone())
  var feed = sample.chat("chat-4").makeAsyncIterator()
  guard case .snapshot(let messages) = try await feed.next() else {
    throw FoxClientError.invalidFrame
  }
  let prompt = try #require(messages.first(where: { $0.waitingForReply }))
  try await sample.send(
    .approve("chat-4", requestID: try #require(prompt.requestID), decision: .accept))
  guard case .upsert(let resolved) = try await feed.next() else {
    throw FoxClientError.invalidFrame
  }
  #expect(!resolved.waitingForReply)
}

@Test func phoneLinks() throws {
  let nested = try PhonePair(
    "foxapp://pair?pairingUrl=https%3A%2F%2Fmac.local%2Fpair%23token%3Dcode", "")
  #expect(nested.base.host == "mac.local")
  #expect(nested.token == "code")
  let hosted = try PhonePair(
    "https://example.com/pair?host=https%3A%2F%2Fmac.local%2F#token=abc", "")
  #expect(hosted.base.host == "mac.local")
  #expect(throws: FoxClientError.self) { try PhonePair("https://host.local", "") }
  #expect(throws: FoxClientError.self) {
    try PhonePair("https://name@host.local/pair#token=abc", "")
  }
}

@Test func phoneSample() async throws {
  let server = FixtureServer()
  var stream = server.chat("chat-3").makeAsyncIterator()
  _ = try await stream.next()
  await server.sampleReply("chat-3", text: "Sample text")
  var values = [ChatMessage]()
  for _ in 0..<3 {
    guard case .upsert(let row) = try await stream.next() else { throw FoxClientError.invalidFrame }
    values.append(row)
  }
  #expect(values.first?.streaming == true)
  #expect(values.last?.text == "Sample text")
  #expect(values.last?.state == .completed)
}

@Test func phoneToolSummary() {
  let row = ChatMessage(
    id: "read", role: .tool, text: "Read MapCamera.swift", createdAt: Date(),
    detail: .tool(input: nil, output: "source", exitCode: 0))
  #expect(row.actionLabel == "Read MapCamera.swift · Done")
}

@Test func trailAtlas() async throws {
  let project = SampleProject.phone()
  #expect(Set(project.shell.chats.map(\.status)) == Set(ChatStatus.allCases))
  #expect(project.shell.chats.first(where: \.needsYou)?.pendingSummary == "Run the compass tests?")
  #expect(project.history["chat-0"]?.contains { $0.role == .diff } == true)
  let server = FixtureServer(project: project)
  let session = server.terminal(
    .init(chatID: "chat-0", terminalID: "sample"), size: .init(cols: 42, rows: 48))
  var events = session.events().makeAsyncIterator()
  guard case .snapshot(let bytes) = try await events.next() else {
    throw FoxClientError.invalidFrame
  }
  #expect(String(decoding: bytes, as: UTF8.self).contains("4 tests passed"))
}
