import AppKit
import Testing
import WebKit

@testable import FoxKit
@testable import FoxMac

@Test(.enabled(if: ComputerServer.node != nil && ProcessInfo.processInfo.environment["FOX_DEVICE_PICTURES"] != nil),
  .timeLimit(.minutes(2)))
@MainActor func devicePicturesAndInput() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let pictures = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_DEVICE_PICTURES"]))
  let fixture = try await ComputerServer("device-fixture", "Device fixture")
  defer { fixture.stop() }
  let remote = try fixture.client()
  try await ready(remote)
  let chat = "chat-1"
  let phone = DeviceKey(hostId: "local", deviceId: "phone")

  func waitFor(_ what: String, _ found: () async -> Bool) async throws {
    for _ in 0..<140 {
      if await found() { return }
      try await Task.sleep(for: .milliseconds(50))
    }
    Issue.record(Comment(rawValue: what))
    throw FoxClientError.disconnected
  }

  func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }

  for (suffix, mode, width) in [
    ("light", Mode.light, CGFloat(1120)), ("dark", .dark, 1120),
    ("small", .light, 690), ("small-dark", .dark, 690),
  ] {
    var preferences = Preferences()
    preferences.mode = mode
    let workspace = Workspace(remote, preferences, Tabs(), live: false)
    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: 620),
      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.appearance = workspace.s.appearance
    window.contentView = workspace
    defer { window.close() }
    workspace.update(.init(projects: [Project(id: "project-1", name: "Trail map", path: "/sample/trail-map")],
      chats: [Chat(id: chat, projectID: "project-1", title: "Check the app on a phone", status: .idle, updatedAt: .now)]))
    workspace.open(chat)
    try await waitFor("The Split menu offers Device") { workspace.workspaceSplitSurfaces.contains(.device) }

    let pane = Pane.dock(.device, chat)
    workspace.toggleWorkspaceSplit(.device)
    workspace.focus(pane)
    workspace.layoutSubtreeIfNeeded()
    let panel = try #require(workspace.panes[pane]?.content as? DevicePanel)

    func save(_ scene: String, page: WKWebView? = nil, menu: NSMenu? = nil) async throws {
      workspace.layoutSubtreeIfNeeded()
      var overlay: NSView?
      var renderedMenu: WorkspaceMenuView?
      defer { overlay?.removeFromSuperview(); renderedMenu?.removeFromSuperview() }
      if let page {
        let image = try await page.takeSnapshot(configuration: nil)
        let cover = NSImageView(frame: page.frame)
        cover.image = image
        page.superview?.addSubview(cover, positioned: .above, relativeTo: page)
        overlay = cover
      }
      if let menu {
        let view = WorkspaceMenuView(menu, workspace: workspace, width: 230) {}
        workspace.put(view, workspace.bounds.width - 244, 85, 230, view.frame.height)
        renderedMenu = view
      }
      let bitmap = try #require(workspace.bitmapImageRepForCachingDisplay(in: workspace.bounds))
      workspace.cacheDisplay(in: workspace.bounds, to: bitmap)
      try #require(bitmap.representation(using: .png, properties: [:]))
        .write(to: pictures.appending(path: "\(scene)-\(suffix).png"))
    }

    try await waitFor("The device list offers Open") {
      workspace.layoutSubtreeIfNeeded()
      return descendants(panel).compactMap { $0 as? ActionButton }.contains { $0.title == "Open" && $0.isEnabled }
    }
    try await save("list")
    let open = try #require(descendants(panel).compactMap { $0 as? ActionButton }.first { $0.title == "Open" })
    open.performClick(nil)

    try await waitFor("The pane selects the opened device") { panel.selectedSession?.key == phone }
    var page: WKWebView?
    try await waitFor("The phone renders its first frame") {
      workspace.layoutSubtreeIfNeeded()
      page = descendants(panel).compactMap { $0 as? WKWebView }.first
      let result = try? await page?.evaluateJavaScript("""
        document.querySelector("canvas")?.getContext("2d")?.getImageData(1, 1, 1, 1).data[3] ?? 0
        """)
      return (result as? Int ?? 0) > 0
    }
    let web = try #require(page)
    try await save("screen", page: web)
    try await save("options", page: web, menu: panel.deviceMenu())

    if suffix == "light" {
      try await waitFor("Home and Rotate are ready") {
        descendants(panel).compactMap { $0 as? ActionButton }
          .filter { ["Home", "Rotate"].contains($0.title) && $0.isEnabled }.count == 2
      }
      for title in ["Home", "Rotate"] {
        let button = try #require(descendants(panel).compactMap { $0 as? ActionButton }.first { $0.title == title })
        button.performClick(nil)
      }
      _ = try await web.evaluateJavaScript("""
        (() => {
          const screen = document.querySelector('[role="application"]');
          screen.dispatchEvent(new KeyboardEvent('keydown', {code:'KeyA',key:'a'}));
          screen.dispatchEvent(new KeyboardEvent('keyup', {code:'KeyA',key:'a'}));
          screen.setPointerCapture = () => {};
          for (const phase of ['pointerdown', 'pointerup']) {
            const rect = screen.getBoundingClientRect();
            screen.dispatchEvent(new PointerEvent(phase, {pointerId:1,clientX:rect.x+10,clientY:rect.y+10}));
          }
          return true;
        })()
        """)
      try await waitFor("The hub receives Home, Rotate, typing and touch") {
        let requests = (try? await fixture.requests("device-input")) ?? []
        return Set(requests.compactMap { $0["type"] as? Int }).isSuperset(of: [3, 4, 6, 7])
      }
      let menu = try #require(panel.deviceMenu())
      let screenshot = try #require(menu.items.first as? ChatMenuItem)
      screenshot.invokeChatAction()
      try await waitFor("The screenshot appears in the message draft") {
        workspace.drafts[chat]?.files.count == 1
      }
      if let dark = menu.items.compactMap(\.submenu).first?.items.last as? ChatMenuItem {
        dark.invokeChatAction()
      }
      try await waitFor("The hub receives the appearance change") {
        let requests = (try? await fixture.requests("device.action")) ?? []
        return requests.contains { $0["value"] as? String == "dark" }
      }
    }
    try await remote.closeDevice(in: chat, key: phone)
  }
}
