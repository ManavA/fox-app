import Testing
import FoxKit

@Test func sampleWorkspace() async throws {
  let server = FixtureServer()
  var shell = server.shell().makeAsyncIterator()
  let state = try #require(try await shell.next())
  #expect(state.projects.count == 2)
  #expect(state.chats.count == 8)
  #expect(Set(state.chats.map(\.status)) == Set(ChatStatus.allCases))
  #expect(state.groups.first?.workerIDs.count == 4)
  guard !state.chats.isEmpty else { return }; var chat = server.chat(state.chats[0].id).makeAsyncIterator()
  guard case .snapshot(let rows) = try await chat.next() else { Issue.record("No history"); return }
  #expect(rows.count >= 5000)
}
