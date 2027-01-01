import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

func controlFoxSampleAccess(lastConnected: String = "2026-12-30T10:00:00Z") throws -> AccessList {
  var access = AccessList()
  let event = try JSONDecoder().decode(JSONValue.self, from: Data("""
    {"type":"snapshot","payload":{"clientSessions":[
      {"sessionId":"outside","subject":"mcp-client","client":{"label":"Map reader","deviceType":"cli"},
        "lastConnectedAt":"\(lastConnected)","scopes":["orchestration:read"]},
      {"sessionId":"computer","subject":"mcp-client","pairedComputer":true,"client":{"label":"Paired Mac","deviceType":"desktop"}},
      {"sessionId":"browser","subject":"owner","client":{"label":"Browser","deviceType":"browser"}}
    ]}}
    """.utf8))
  access.apply(event)
  return access
}

@Test @MainActor func controlFoxSheetShowsScopeAndUsesTheServerForChanges() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let fixture = try SettingsPagesFixture()
  let sheet = ControlFoxSheet(fixture.workspace.s, width: 460, server: fixture.host,
    address: "https://fox.example", mayChange: true, enabled: true, privateDetails: false)
  let view = try #require(sheet.dialog.panel.contentView)
  sheet.show(try controlFoxSampleAccess())
  func labels() -> [String] {
    pageViews(view).compactMap { ($0 as? NSTextField)?.stringValue }
  }
  func button(_ title: String) throws -> NSButton {
    try #require(pageViews(view).compactMap { $0 as? NSButton }.first {
      $0.title == title || $0.accessibilityLabel() == title
    })
  }
  #expect(try button("Outside agents") is SettingsSwitch)
  #expect(labels().contains("Set up"))
  #expect(labels().contains("Connected"))
  #expect(labels().contains { $0.contains("Last used") })
  #expect(labels().contains("Map reader"))
  #expect(labels().contains("Read chats"))
  #expect(!labels().contains("Paired Mac"))
  #expect(!labels().contains("Browser"))
  #expect(try button("Copy command").isEnabled)
  try button("Remove").performClick(nil)
  for _ in 0..<40 where await fixture.host.requests("auth.revoke").isEmpty {
    try await Task.sleep(for: .milliseconds(10))
  }
  #expect(await fixture.host.requests("auth.revoke").last?["sessionId"]?.string == "outside")
  try await briefly("The removal finishes") { (try? button("Outside agents").isEnabled) == true }
  try button("Outside agents").performClick(nil)
  for _ in 0..<40 where await fixture.host.requests("server.updateSettings").isEmpty {
    try await Task.sleep(for: .milliseconds(10))
  }
  #expect(await fixture.host.requests("server.updateSettings").last?["patch"]?["enableOutsideAgents"] == .bool(false))
  try await briefly("Setup is hidden while outside agents are off") {
    pageViews(view).compactMap { $0 as? NSButton }.allSatisfy { $0.title != "Copy command" }
  }
  #expect(!labels().contains("Set up"))
  #expect(!labels().contains("Connected"))
  #expect(!labels().contains("Map reader"))
}

@Test @MainActor func controlFoxSetupTargetsTheSelectedComputer() throws {
  let url = try #require(ControlFoxSheet.endpoint("wss://fox.example:3443/?test=1"))
  #expect(url.absoluteString == "https://fox.example:3443/mcp")
  let command = ControlFoxSheet.setup(url, skill: "Read the person's task.", otherClient: false)
  #expect(command.contains("codex mcp add fox --url 'https://fox.example:3443/mcp'"))
  #expect(command.contains("test -f"))
  #expect(command.contains("'\\''"))
  let other = ControlFoxSheet.setup(url, skill: "Read the task.", otherClient: true)
  #expect(other.contains("set -C"))
  #expect(other.hasSuffix("> .mcp.json)"))
}

@Test @MainActor func lastUseUpdatesKeepTheControlFoxSwitchInPlace() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let fixture = try SettingsPagesFixture()
  let sheet = ControlFoxSheet(fixture.workspace.s, width: 460, server: fixture.host,
    address: "https://fox.example", mayChange: true, enabled: true, privateDetails: false)
  let view = try #require(sheet.dialog.panel.contentView)
  sheet.show(try controlFoxSampleAccess())
  let toggle = try #require(pageViews(view).compactMap { $0 as? SettingsSwitch }.first)
  sheet.show(try controlFoxSampleAccess(lastConnected: "2026-10-01T10:00:00Z"))
  #expect(pageViews(view).contains { $0 === toggle })
  #expect(pageViews(view).compactMap { ($0 as? NSTextField)?.stringValue }
    .contains(NativeStrings.format("Last used %@", NativeStrings.menuAge(try Date("2026-10-01T10:00:00Z", strategy: .iso8601)))))
}
