import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private func stage(_ projects: [Project] = [], width: CGFloat = 900, height: CGFloat = 700) throws -> (Workspace, Conversation) {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.frame = NSRect(x: 0, y: 0, width: width, height: height)
  workspace.scratchRoot = "/sample/no-project"
  workspace.update(.init(projects: projects))
  workspace.newChat()
  workspace.layoutSubtreeIfNeeded()
  return (workspace, try #require(workspace.focused))
}

@MainActor private func row(_ chat: Conversation) -> [NSView] {
  [chat.checkout, chat.branch, chat.permission, chat.draftFolder, chat.draftMachineButton,
    chat.heroHeading, chat.heroProject, chat.scratchLink]
}

@Test @MainActor func aChatWithoutAProjectOffersChoicesAboveItsComposer() async throws {
  let (workspace, chat) = try stage()
  let start = chat.draftStart
  let quiet = row(chat).allSatisfy { $0.isHidden }
  #expect(quiet)
  #expect(!start.isHidden && !start.create.isHidden && !start.open.isHidden && !start.scratch.isHidden && start.choose.isHidden)
  #expect(start.create.frame.midY == start.open.frame.midY && start.scratch.frame.minY > start.open.frame.maxY)
  #expect(abs(start.frame.midX - chat.bounds.midX) <= 1)
  #expect(!chat.composer.isHidden && chat.editor.isEditable)
  #expect(start.frame.maxY <= chat.composer.frame.minY)
  chat.draftLinkPort = .init(scratch: { "scratch" }, clone: { _ in throw CancellationError() },
    checkout: { _, _ in throw CancellationError() })
  start.scratch.invoke()
  await chat.scratchTask?.value
  workspace.layoutSubtreeIfNeeded()
  #expect(chat.isScratchChat && start.isHidden && !chat.composer.isHidden && !chat.permission.isHidden)
}

@Test @MainActor func aFolderDroppedOnTheNewChatBringsTheMessageBox() async throws {
  let (workspace, chat) = try stage()
  let url = FileManager.default.temporaryDirectory.appending(path: "fox-start-\(UUID().uuidString)/glacier")
  try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
  let drop = try #require(workspace.pageDrop)
  let middle = workspace.canvas.convert(NSPoint(x: chat.draftStart.bounds.midX, y: chat.draftStart.bounds.midY), from: chat.draftStart)
  #expect(drop.hold([url], at: middle) == .copy)
  drop.leave()
  await workspace.addFolders([url])?.value
  let id = try #require(chat.draft.newChat?.projectID)
  workspace.update(.init(projects: [Project(id: id, name: "glacier", path: url.path)]))
  workspace.layoutSubtreeIfNeeded()
  #expect(chat.draftStart.isHidden && !chat.composer.isHidden && !chat.checkout.isHidden)
}

@Test @MainActor func projectsThatExistStayReachableAndTextKeepsItsBox() throws {
  let (workspace, chat) = try stage([Project(id: "trail", name: "trail-map", path: "/sample/trail-map")])
  chat.draft.newChat?.projectID = nil
  chat.refresh()
  #expect(!chat.draftStart.choose.isHidden && chat.draftStart.open.isHidden && chat.draftStart.create.isHidden)
  chat.replaceComposerPrompt("Check the route")
  chat.refresh()
  #expect(chat.draftStart.isHidden && !chat.composer.isHidden)
  chat.replaceComposerPrompt("")
  chat.selectDraftProject(workspace.shell.projects[0], id: "trail")
  #expect(chat.draftStart.isHidden && !chat.composer.isHidden)
}

@Test(arguments: [(280.0, 640.0), (420.0, 300.0), (900.0, 220.0)])
@MainActor func theChoicesFitASmallWindow(_ width: Double, _ height: Double) throws {
  let start = DraftStart(Style(Preferences()), create: {}, open: {}, choose: {}, scratch: {})
  start.show(projects: false, scratch: true, drops: true, enabled: true)
  let used = start.arrange(width: width - 32, room: height - 24)
  #expect(used <= height - 24)
  for view in start.subviews where !view.isHidden {
    #expect(view.frame.minX >= 0 && view.frame.maxX <= width - 32 && view.frame.maxY <= used + 0.5)
  }
}
