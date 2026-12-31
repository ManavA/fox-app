import AppKit
import FoxKit
import Testing

@testable import FoxMac

@MainActor @Suite(.serialized) struct SettingsAdvancedTests {
  private func fixture(_ changes: [String: JSONValue], settings: [String: JSONValue] = [:]) throws -> SettingsPagesFixture {
    try SettingsPagesFixture(changes: changes, settings: settings)
  }
  private func open(_ fixture: SettingsPagesFixture, _ page: Settings.Page) async {
    await fixture.open(page)
    for fold in ["Advanced", "Submodules"] { fixture.settings.hostState.open.insert(page.rawValue + "|" + fold) }
    fixture.settings.redrawHostPage()
    fixture.settings.layoutSubtreeIfNeeded()
  }
  private func patch(_ fixture: SettingsPagesFixture) async throws -> JSONValue {
    await fixture.settings.hostState.write?.value
    return try #require(await fixture.host.requests("server.updateSettings").last?["patch"])
  }

  @Test func aBackgroundSwitchKeepsTheProfileAndTheOtherChanges() async throws {
    let fixture = try fixture([:], settings: ["backgroundActivity": .object(["schemaVersion": .number(1),
      "profile": .string("custom"), "baseProfile": .string("battery-saver"),
      "overrides": .object(["providerHealthRefreshInterval": .number(60_000)])])])
    await open(fixture, .maintenance)
    try fixture.press("Pause on battery")
    let saved = try await patch(fixture)["backgroundActivity"]
    #expect(saved?["profile"] == .string("custom") && saved?["baseProfile"] == .string("battery-saver"))
    #expect(saved?["overrides"] == .object(["providerHealthRefreshInterval": .number(60_000), "pauseWhenOnBattery": .bool(false)]))
  }

  @Test func submodulesOfFolderCopiesCanBeChosen() async throws {
    let fixture = try fixture([:])
    await open(fixture, .worktrees)
    let choice = try #require(fixture.views(SourceSettingsChoice.self).first { $0.accessibilityLabel() == "Submodules" })
    #expect(choice.titleOfSelectedItem == "As the project sets it")
    choice.selectItem(withTitle: "None")
    choice.sendAction(choice.action, to: choice.target)
    #expect(try await patch(fixture)["worktreeSubmodules"] == .string("none"))
  }

  @Test func aServerTurnedOffForAgentsCanComeBack() async throws {
    let fixture = try fixture([:], settings: ["disabledAgentMcpServers": .array([.string("work-tracker"), .string("other")])])
    await fixture.open(.tools)
    try fixture.press("Turn on work-tracker")
    #expect(try await patch(fixture)["disabledAgentMcpServers"] == .array([.string("other")]))
  }

  @Test func rememberedToolApprovalsCanBeTakenBack() async throws {
    let approval: JSONValue = .object(["projectId": .string("trail-map"), "instanceId": .string("codex"),
      "server": .string("t3-code"), "tool": .string("browser_open")])
    let fixture = try fixture([:], settings: ["codexMcpToolApprovals": .array([approval])])
    await fixture.open(.tools)
    try fixture.press("Revoke browser_open")
    #expect(try await patch(fixture)["revokeCodexMcpToolApprovals"] == .array([approval]))
    let empty = try self.fixture([:])
    await empty.open(.tools)
    #expect(!empty.texts.contains("Tools that no longer ask"))
  }

  @Test func measurementsGoOnlyToWebAddresses() async throws {
    let fixture = try fixture([:])
    await open(fixture, .diagnostics)
    let field = try #require(fixture.views(SettingsField.self).first { $0.accessibilityLabel() == "Address for traces" })
    #expect(field.accepts("") && field.accepts("https://collect.example/v1/traces"))
    #expect(!field.accepts("collect.example") && !field.accepts("file:///tmp"))
  }
}
