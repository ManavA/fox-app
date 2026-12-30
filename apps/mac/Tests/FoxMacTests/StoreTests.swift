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
  #expect(rows.flatMap(\.attachments).count == 1)
  var shell = server.shell().makeAsyncIterator()
  #expect(try await shell.next()?.groups.first?.workerIDs.count == 2)
  #expect(rows.contains { $0.role == .diff })
  let request = try #require(rows.first { $0.requestID == "verify" })
  try await server.send(.approve("chat-0", requestID: "verify", decision: .accept))
  guard case .upsert(let row) = try await chat.next() else {
    Issue.record("Missing decision")
    return
  }
  #expect(row.id == request.id && row.state == .completed)
}

#if FOX_STORE
  @Test func storeHTTPOrigins() throws {
    for host in [
      "192.168.4.1", "desk.local", "DEV.local", "10.0.0.1", "172.16.0.1",
      "172.31.255.254", "100.64.0.1", "100.127.255.254", "[fdab::1]", "localhost",
      "127.0.0.1", "[::1]",
    ] {
      #expect(throws: Never.self) { try storeLink("http://\(host):8080", code: "abc") }
    }
    for host in [
      "192.169.0.1", "172.15.255.255", "172.32.0.1", "100.63.255.255", "100.128.0.1",
      "[fc00::1]", "[fe80::1]", "10.0.0.1.example.org", "server.local.example.org",
      "server", "10.001.002.003", "10.1", "10.0.0.999", ".local", "a..local",
    ] {
      #expect(throws: FoxClientError.invalidEndpoint) {
        try storeLink("http://\(host)", code: "abc")
      }
    }
  }
#endif
