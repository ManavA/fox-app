import AppKit
import Foundation
import FoxKit
import Testing

@testable import FoxMac

@Suite(.serialized, .enabled(if: ComputerServer.node != nil)) struct ComputersTests {
  @Test(.timeLimit(.minutes(1))) func sameNamesReachTheirOwnComputer() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    let home = try a.client(), peer = try b.client()
    try await ready(home)
    try await ready(peer)
    let marked = peer.marked(as: "computer-b")
    home.reach("computer-b", through: peer)

    var shells = marked.shell().makeAsyncIterator()
    let shell = try #require(try await shells.next())
    let chat = try #require(shell.chats.first { ComputerID.local($0.id) == "chat-1" })
    #expect(chat.id != "chat-1" && shell.projects.contains { $0.id == chat.projectID })
    var updates = marked.chat(chat.id).makeAsyncIterator()
    guard case .snapshot(let rows) = try await updates.next() else {
      Issue.record("No messages")
      return
    }
    #expect(rows.last?.text == "This is Laptop.")

    try await marked.send(.message(chat.id, text: "For the laptop"))
    try await home.send(.message("chat-1", text: "For the studio"))
    try await home.send(.message(chat.id, text: "Routed to the laptop"))
    #expect(try await a.requests().compactMap { $0["text"] as? String } == ["For the studio"])
    #expect(try await b.requests().compactMap { $0["text"] as? String } == ["For the laptop", "Routed to the laptop"])
    #expect(try await b.requests().allSatisfy { $0["threadId"] as? String == "chat-1" })

    let found = try await marked.searchChatHistory("river", olderSettled: nil)
    #expect(found.first?.threadId == chat.id && found.first?.snippet.contains("Laptop") == true)
    let link = marked.terminal(.init(chatID: chat.id, terminalID: "one"), size: .init(cols: 80, rows: 24))
    try await link.write(Data("pwd".utf8))
    #expect(try await b.requests("terminal.write").first?["threadId"] as? String == "chat-1")
    #expect(try await a.requests("terminal.write").isEmpty)

    home.leave("computer-b")
    await #expect(throws: FoxClientError.self) { try await home.send(.message(chat.id, text: "Lost")) }
    await #expect(throws: FoxClientError.self) {
      try await marked.send(.message(ComputerID.join("computer-c", "chat-1"), text: "Lost"))
    }
    #expect(try await a.requests().count == 1)
    #expect(try await a.requests("marked").isEmpty)
    #expect(try await b.requests("marked").isEmpty)
  }
}
