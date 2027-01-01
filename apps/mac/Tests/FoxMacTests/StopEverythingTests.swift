import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct StopEverythingTests {
  private func chat(_ id: String, _ status: ChatStatus, run: String? = nil, last: String? = nil, interrupted: Bool = false) -> Chat {
    Chat(id: id, projectID: "p", title: "Chat " + id, status: status, updatedAt: .now, activeRunID: run, resultID: last ?? run, interrupted: interrupted)
  }
  private func stage(_ chats: [Chat], refuses: Bool = false) -> (Application, AnswerServer) {
    let server = AnswerServer(refuses: refuses)
    let app = Application(server: server, live: false)
    app.workspace.connected = true
    show(app, chats)
    return (app, server)
  }
  private func show(_ app: Application, _ chats: [Chat]) {
    app.workspace.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")], chats: chats))
  }

  @Test func everythingThatWorksStopsAndGoesOnLater() async throws {
    let (app, server) = stage([chat("a", .working, run: "one"), chat("b", .needsYou, run: "two"), chat("c", .idle, last: "old", interrupted: true), chat("d", .done)])
    defer { app.main.close() }
    let w = app.workspace
    #expect(w.runningChats.map(\.id) == ["a", "b"] && w.continuableChats.isEmpty)
    #expect(app.menuState("Stop everything").enabled && !app.menuState("Continue everything that I stopped").enabled)
    await w.stopAll(w.runningChats)
    let stopped = await server.sent.compactMap { if case .stop(let id) = $0 { id } else { nil } }
    #expect(Set(stopped) == ["a", "b"])
    // The person wrote something new in b since. That one is left alone.
    show(app, [chat("a", .idle, last: "one", interrupted: true), chat("b", .done, last: "three"), chat("c", .idle, last: "old", interrupted: true)])
    #expect(w.continuableChats.map(\.id) == ["a"])
    #expect(!app.menuState("Stop everything").enabled && app.menuState("Continue everything that I stopped").enabled)
    await w.continueAll(w.continuableChats)
    let sent = await server.sent.suffix(2)
    guard case .resume("a", "one") = sent.first, case .resumeQueue("a") = sent.last else { Issue.record("\(sent)"); return }
  }

  @Test func aRunThatBeganDuringTheStopIsRememberedToo() async throws {
    let (app, _) = stage([chat("a", .working, run: "one")])
    defer { app.main.close() }
    let before = app.workspace.runningChats
    show(app, [chat("a", .working, run: "two")])
    await app.workspace.stopAll(before)
    show(app, [chat("a", .idle, last: "two", interrupted: true)])
    #expect(app.workspace.continuableChats.map(\.id) == ["a"])
  }

  @Test func theQuestionNamesTheChats() throws {
    let (app, _) = stage([])
    defer { app.main.close() }
    let w = app.workspace, many = (1...10).map { chat("\($0)", .working) }
    #expect(w.bulkQuestion(stop: true, many).title == "Stop 10 chats?")
    #expect(w.bulkQuestion(stop: true, many).names.split(separator: "\n").map(String.init) == (1...8).map { "Chat \($0)" } + ["and 2 more"])
    #expect(w.bulkQuestion(stop: false, [many[0]]).title == "Continue \"Chat 1\"?" && w.bulkQuestion(stop: false, [many[0]]).names.isEmpty)
  }

  @Test func whatDidNotStopIsNamed() async throws {
    let (app, _) = stage([chat("a", .working, run: "one")], refuses: true)
    defer { app.main.close() }
    #expect(await app.workspace.stopAll(app.workspace.runningChats).map(\.id) == ["a"])
    show(app, [chat("a", .idle, last: "one", interrupted: true)])
    #expect(app.workspace.continuableChats.isEmpty)
  }

  @Test func aBulkStopNeverSendsAMissingPeersChatToTheHomeServer() async throws {
    let remoteID = ComputerID.join("away", "a")
    let remote = chat(remoteID, .working, run: "one")
    let local = chat("local", .working, run: "two")
    let (app, server) = stage([local])
    defer { app.main.close() }
    let refused = await app.workspace.stopAll([remote, local])
    #expect(refused.map(\.id) == [remoteID])
    let stopped = await server.sent.compactMap { if case .stop(let id) = $0 { id } else { nil } }
    #expect(stopped == [local.id])
  }
}
