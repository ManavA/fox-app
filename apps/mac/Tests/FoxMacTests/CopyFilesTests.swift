import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct CopyFilesTests {
  private func question(_ json: String) throws -> CopyQuestion { try JSONDecoder().decode(CopyQuestion.self, from: Data(json.utf8)) }

  @Test func aFailedStartOffersTheFiles() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.row { $0.worktreePath = "/sample/copy" }
    box.chat.acceptCopyQuestion(try question(#"{"copyOffer":[{"path":".env.local","bytes":20},{"path":"local.conf","bytes":4}],"leftOutFiles":[]}"#))
    #expect(box.chat.notice.notice?.text == "Copy these files into new copies: .env.local, local.conf")
    #expect(box.chat.notice.buttons.map(\.title) == ["Copy", "Not now", "…"])
    let menu = try #require(box.chat.notice.notice?.actions.last)
    #expect(menu.menu.map(\.0) == [".env.local", "local.conf"] && menu.marks == [".env.local", "local.conf"])
    menu.menu[1].1()
    #expect(box.chat.notice.notice?.text == "Copy these files into new copies: .env.local")
    try box.press("Copy")
    #expect(box.chat.notice.isHidden)
    await box.until { await !box.server.calls.isEmpty }
    #expect(await box.server.calls == ["copy [\".env.local\"] []"])
  }

  @Test func notNowEndsTheOffer() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.chat.acceptCopyQuestion(try question(#"{"copyOffer":[{"path":".env.local","bytes":20}]}"#))
    try box.press("Not now")
    await box.until { await !box.server.calls.isEmpty }
    #expect(await box.server.calls == ["copy [] []"] && box.chat.notice.isHidden)
  }

  @Test func aLargeFolderComesAlongAfterAYes() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.chat.acceptCopyQuestion(try question(#"{"leftOutFiles":[{"path":"link/","bytes":null},{"path":"models/","bytes":900000000},{"path":"data/","bytes":700000000}]}"#))
    #expect(box.chat.notice.notice?.text.hasPrefix("models/") == true && box.chat.notice.notice?.text.contains("900 MB") == true)
    await box.server.fail(true)
    try box.press("Copy")
    await box.until { await !box.server.calls.isEmpty && !box.chat.noticeState.busy }
    #expect(box.chat.notice.notice?.text.hasPrefix("models/") == true)
    await box.server.fail(false)
    try box.press("Copy")
    await box.until { await box.server.calls.count == 2 && !box.chat.noticeState.busy }
    #expect(await box.server.calls.last == "copy [] [\"models/\"]")
    #expect(box.chat.notice.notice?.text.hasPrefix("data/") == true)
    try box.press("Not now")
    #expect(box.chat.notice.isHidden)
    #expect(await box.server.calls.count == 2)
  }
}
