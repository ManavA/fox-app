import Foundation
import FoxKit
import Testing

@testable import FoxMac

@Test func storePairing() throws {
  let link = URL(string: "https://example.org/fox/pair#token=abc")!
  let wrapped = "fox-app://pair?pairingUrl=https%3A%2F%2Fexample.org%2Ffox%2Fpair%23token%3Dabc"
  #expect(try Destination.origin(storeLink(wrapped)) == URL(string: "https://example.org/fox"))
  #expect(try storeLink("https://example.org/fox/", code: "abc") == link)
  for bad in [
    "http://example.org/pair#token=a", "https://user@example.org/pair#token=a",
    "https://example.org/pair#token=a&token=b", wrapped + "&pairingUrl=bad",
  ] {
    #expect(throws: FoxClientError.invalidEndpoint) { try storeLink(bad) }
  }
}

@Test func sampleDecision() async throws {
  let server = FixtureServer(sample: true)
  var chat = server.chat("chat-0").makeAsyncIterator()
  guard case .snapshot(let rows) = try await chat.next() else {
    Issue.record("Missing sample")
    return
  }
  #expect(rows.count < 30)
  #expect(rows.contains { $0.role == .diff })
  let request = try #require(rows.first { $0.requestID == "verify" })
  try await server.send(.approve("chat-0", requestID: "verify", decision: .accept))
  guard case .upsert(let row) = try await chat.next() else {
    Issue.record("Missing decision")
    return
  }
  #expect(row.id == request.id && row.state == .completed)
}
