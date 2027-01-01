import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private func words(_ view: NSView) -> [String] {
  guard !view.isHidden else { return [] }
  let own = (view as? PageControl)?.caption ?? (view as? NSButton)?.title ?? (view as? NSTextField)?.stringValue
  return [own].compactMap { $0 } + view.subviews.flatMap(words)
}

@MainActor private func control(_ caption: String, in view: NSView) -> PageControl? {
  if let button = view as? PageControl, button.caption == caption, !button.isHidden { return button }
  return view.subviews.lazy.compactMap { control(caption, in: $0) }.first
}

@MainActor private func eventually(_ what: String, _ test: () -> Bool) async throws {
  for _ in 0..<400 where !test() { try await Task.sleep(for: .milliseconds(25)) }
  try #require(test(), "\(what)")
}

@MainActor private func stage(_ server: any FoxServer = FixtureServer(sample: true), project: String = "trail", chat: String = "a",
  width: CGFloat = 1440) -> Workspace {
  let w = Workspace(server, Preferences(), Tabs(), live: false)
  w.frame = NSRect(x: 0, y: 0, width: width, height: 900)
  w.update(.init(projects: [Project(id: project, name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: chat, projectID: project, title: "Fix the distance function", status: .idle, updatedAt: .now)]))
  w.open(chat)
  w.connected = true
  w.layoutSubtreeIfNeeded()
  return w
}

private func failed(_ error: String) -> Data {
  Data(#"{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":\#(error)}]}}"#.utf8)
}

@Test func theServersReasonReachesThePerson() {
  #expect(requestFailure(failed(#"{"_tag":"FoxError","reason":"unindexed"}"#)).localizedDescription
    == "This project is not indexed in FoxDB.")
  #expect(requestFailure(failed(#"{"_tag":"FoxError","reason":"timed-out"}"#)).localizedDescription
    == "The fox CLI took too long to answer.")
  #expect(requestFailure(failed(#"{"_tag":"FoxdbIndexProjectError","message":"The disk is full.","cause":{}}"#)).localizedDescription
    == "The disk is full.")
  let general = FoxClientError.rejected("RPC").localizedDescription
  #expect(general.hasPrefix("The server refused this action."))
  #expect(FoxClientError.rejected("Git action").localizedDescription == general)
  #expect(requestFailure(failed(#"{"_tag":"EnvironmentAuthorizationError","message":"Missing scope: terminal:operate"}"#))
    .localizedDescription == general)
}

@Test(.enabled(if: ComputerServer.node != nil), .timeLimit(.minutes(1)))
@MainActor func aProjectWithoutAnIndexCanBeIndexedInThePane() async throws {
  let fake = try await ComputerServer("home", "Home")
  defer { fake.stop() }
  try await fake.ask("unindexed")
  let server = try fake.client()
  let list = Task { for try await _ in server.shell() {} }
  defer { list.cancel() }
  for _ in 0..<200 where await server.directory("chat-1") == nil { try await Task.sleep(for: .milliseconds(25)) }
  let w = stage(server, project: "project-1", chat: "chat-1")
  w.inspectDatabase()
  let panel = try #require(w.inspector)
  try await eventually("the reason") { words(panel).contains("This project is not indexed yet") }
  #expect(!words(panel).contains { $0.contains("Check the connection") })
  w.layoutSubtreeIfNeeded()
  let index = try #require(control("Index project", in: panel))
  index.invoke()
  try await eventually("progress") { words(panel).contains("Indexing…") }
  w.layoutSubtreeIfNeeded()
  #expect(control("Index project", in: panel) == nil)
  try await fake.ask("indexed")
  try await eventually("the content") { w.layoutSubtreeIfNeeded(); return words(panel).contains { $0.hasPrefix("Keep the pinch point fixed") } }
  w.layoutSubtreeIfNeeded()
  #expect(!words(panel).contains("Indexing…"))
  #expect(try await fake.requests("foxdb.indexProject").map { $0["projectId"] as? String } == ["project-1"])
}

@Test @MainActor func theDatabasePaneHasTheHeaderOfTheOtherPanes() async throws {
  let w = stage()
  w.inspectDatabase()
  w.layoutSubtreeIfNeeded()
  let panel = try #require(w.inspector), pane = Pane.dock(.ready, "a")
  await panel.loadTask?.value
  w.layoutSubtreeIfNeeded()
  let host = try #require(w.panes[pane]), chat = try #require(w.panes[.chat("a")])
  #expect(!host.header.isHidden && !chat.header.isHidden)
  #expect(host.header.frame.height == chat.header.frame.height)
  #expect(host.header.layer?.backgroundColor == chat.header.layer?.backgroundColor)
  #expect(host.label.stringValue == "FoxDB" && host.label.frame.minX == chat.label.frame.minX)
  #expect(host.bounds.width - host.close.frame.maxX == chat.bounds.width - chat.close.frame.maxX)
  #expect(panel.titleLabel.isHidden && panel.close.isHidden && panel.maximize.isHidden)
  #expect(panel.refresh.superview === host.header && panel.refresh.alphaValue == 0)
  #expect(panel.frame.minY == PaneView.headerHeight)
  panel.show("Scale the offset from the fingers.")
  let font = (panel.detail.documentView as? NSTextView)?.textStorage?.attribute(.font, at: 0, effectiveRange: nil) as? NSFont
  #expect(font?.isFixedPitch == false)
}

@Test @MainActor func searchClosesAnOpenMenu() throws {
  for panes in [false, true] {
    let w = stage()
    let menu = NSMenu()
    menu.chatAction("Terminal") {}
    let shell = Pane.terminal("a", "one")
    menu.items[0].representedObject = WorkspaceMenuRowActions(menu: NSMenu(), close: NSMenuItem(), pane: shell, name: "Terminal", rename: { _ in })
    w.showWorkspaceMenu(menu, at: w.newTab, trailing: false)
    #expect(w.workspaceMenu != nil)
    w.showPalette(panes: panes)
    #expect(w.workspaceMenu == nil && w.palette != nil)
    w.hidePalette()

    let chat = try #require(w.focused)
    chat.showDraftFloatingMenu(NSViewController(view: NSView()), anchor: chat.attach, placement: .leading)
    #expect(chat.draftFloatingMenu != nil)
    w.showPalette(panes: panes)
    #expect(chat.draftFloatingMenu == nil)
  }
}

private extension NSViewController {
  convenience init(view: NSView) {
    self.init(nibName: nil, bundle: nil)
    self.view = view
  }
}

@Test @MainActor func startWithoutAProjectKeepsItsDistanceInANarrowPane() throws {
  func gap(_ width: CGFloat) throws -> CGFloat {
    let w = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    w.frame = NSRect(x: 0, y: 0, width: width, height: 700)
    w.scratchRoot = "/sample/no-project"
    w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")]))
    w.newChat("trail")
    w.layoutSubtreeIfNeeded()
    let chat = try #require(w.focused)
    #expect(!chat.scratchLink.isHidden && !chat.composer.isHidden)
    #expect(chat.heroProject.frame.maxY <= chat.scratchLink.frame.minY)
    #expect(chat.heroHeading.frame.minY >= 0)
    return chat.composer.frame.minY - chat.scratchLink.frame.maxY
  }
  #expect(try gap(520) == gap(1300))
}

@Test(arguments: ["Fast everyday work", "Fast, go-to model for coding and everyday work.",
  "Our most capable and intuitive model.", "Even faster, more expensive", "Costs more per token",
  "Balances speed and reasoning depth for everyday tasks", "2x speed, increased usage",
  "xhigh effort plus multi-agent workflow orchestration"])
@MainActor func modelDescriptionsAreInEveryLanguage(_ text: String) {
  for language in NativeStrings.languages where language != "en" {
    #expect(NativeStrings.text(text, language: language) != text, "\(language)")
  }
}
