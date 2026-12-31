import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor
struct SettingsPagesFixture {
  let host: ProjectSettingsTestHost
  let workspace: Workspace
  let settings: Settings

  init(_ preferences: Preferences = Preferences(), changes: [String: JSONValue] = [:],
    settings overrides: [String: JSONValue] = [:], missing: Set<String> = []) throws {
    let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "settings-pages.json")
    var answers = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: file)).fields
    let stored = answers.removeValue(forKey: "settings")?.fields ?? [:]
    answers.merge(answers.removeValue(forKey: "config")?.fields ?? [:]) { _, new in new }
    answers.merge(changes) { _, new in new }
    let source = try SourceSettingsFixture()
    answers["server.discoverSourceControl"] = .object([:])
    host = ProjectSettingsTestHost(settings: stored.merging(overrides) { $1 }, configuration: answers, missing: missing)
    workspace = Workspace(host, preferences, Tabs(), live: false)
    workspace.update(source.shell)
    workspace.providers = source.providers
    workspace.connected = true
    workspace.permissions = ["settings:write", "providers:manage", "access:write", "orchestration:operate"]
    settings = Settings(workspace)
    settings.frame.size = SettingsWindow.initialSize
  }

  var rows: SettingsRows {
    get throws { try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first) }
  }

  func open(_ page: Settings.Page) async {
    settings.select(page)
    if settings.hostState.polls { try? await Task.sleep(for: .milliseconds(20)) }
    let deadline = ContinuousClock.now + .seconds(5)
    while settings.isHostPage, settings.hostScope != .none || page == .computers || page == .access,
      !settings.hostState.loaded.contains("current"), ContinuousClock.now < deadline {
      try? await Task.sleep(for: .milliseconds(5))
    }
    for _ in 0..<20 { await Task.yield() }
    try? await Task.sleep(for: .milliseconds(60))
    settings.layoutSubtreeIfNeeded()
  }

  func views<T: NSView>(_ type: T.Type = NSView.self) -> [T] {
    func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
    return all(settings).compactMap { $0 as? T }
  }

  var texts: [String] { views(NSTextField.self).filter { !$0.isHiddenOrHasHiddenAncestor }.map(\.stringValue) }

  func press(_ label: String) throws {
    let button = try #require(views(NSButton.self).first { $0.accessibilityLabel() == label }, Comment(rawValue: label))
    #expect(button.isEnabled, Comment(rawValue: label))
    button.performClick(nil)
  }
}
