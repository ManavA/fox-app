import AppKit
import Foundation
import Testing
import WebKit

@testable import FoxKit
@testable import FoxMac

@MainActor private func every<V: NSView>(_ type: V.Type, in view: NSView) -> [V] {
  (view as? V).map { [$0] } ?? [] + view.subviews.flatMap { every(type, in: $0) }
}

private func command(_ id: String, _ text: String, _ exit: Int) -> ChatMessage {
  ChatMessage(id: id, role: .tool, text: text, createdAt: .now, isCommand: true, state: exit == 0 ? .completed : .failed,
    detail: .tool(input: text, output: "", exitCode: exit))
}

@Suite(.serialized) @MainActor struct GuiRound23Tests {
  #if !FOX_STORE
    @Test func anAddressOfThisComputerOpensAndNeverReachesASearchEngine() {
      let style = Style(Preferences())
      for (typed, opened) in [
        ("localhost:8788", "http://localhost:8788"), ("localhost", "http://localhost"),
        ("LOCALHOST:3000/x", "http://LOCALHOST:3000/x"),
        ("127.0.0.1:5173", "http://127.0.0.1:5173"), ("0.0.0.0:80/", "http://0.0.0.0:80/"),
        ("[::1]:9000", "http://[::1]:9000"), ("192.168.1.20:8080", "http://192.168.1.20:8080"),
        ("10.0.0.4", "http://10.0.0.4"), ("172.20.1.1", "http://172.20.1.1"),
        ("my-mac.local:8080", "http://my-mac.local:8080"), ("app.localhost:3000", "http://app.localhost:3000"),
        ("devbox:8080", "http://devbox:8080"), ("example.com", "https://example.com"),
        ("example.com:8443/a", "https://example.com:8443/a"), ("8.8.8.8", "https://8.8.8.8"),
      ] {
        #expect(style.browserSearchURL(typed)?.absoluteString == opened)
      }
      #expect(style.browserSearchURL("localhost refused to connect")?.host == "duckduckgo.com")
      #expect(style.browserSearchURL("note: 5 things")?.host == "duckduckgo.com")
      #expect(style.browserSearchURL("swift")?.host == "duckduckgo.com")
    }
  #endif

  @Test func theLastRunOfTheTestsDecides() {
    var proof = TranscriptProof()
    proof.record(command("one", "node --test", 1))
    proof.record(command("two", "npm test", 0))
    #expect(proof.failed == false)
    proof.record(command("lint", "npm run lint", 1))
    #expect(proof.failed == true)
    proof.record(command("lint again", "npm run lint", 0))
    #expect(proof.failed == false)
    proof.record(command("three", "node --test", 1))
    #expect(proof.failed == true)
  }

  @Test func aCommandOfSeveralLinesStaysInItsRow() throws {
    var proof = TranscriptProof()
    let long = "cd /sample\nnode --test <<'END'\none\ntwo\nEND"
    proof.record(command("one", long, 0))
    let card = proof.view(style: Style(Preferences()), width: 600, expanded: true, toggle: {})
    let row = try #require(every(ProofRow.self, in: card).last)
    row.layoutSubtreeIfNeeded()
    #expect(row.toolTip == long)
    for label in every(NSTextField.self, in: row) where !label.stringValue.isEmpty {
      #expect(row.bounds.contains(label.frame) && !label.stringValue.contains("\n"))
    }
  }
}
