import Foundation
import Testing

@testable import FoxKit

@Test func hostSettingsReadAndWriteTheSameContractKeys() throws {
  let cases: [(HostPreferences.Flag, String)] = [
    (.continueThreadsAfterServerUpdate, "continueThreadsAfterServerUpdate"),
    (.keepAwakeWhileAgentsWork, "keepAwakeWhileAgentsWork"),
    (.terminalHost, "terminalHost"),
    (.enableProviderUpdateChecks, "enableProviderUpdateChecks"),
    (.autoUpdateProviders, "autoUpdateProviders"),
    (.promptSuggestionsEnabled, "promptSuggestionsEnabled"),
    (.defaultAutoPull, "defaultAutoPull"),
    (.removeAgentCreditsOnMerge, "removeAgentCreditsOnMerge"),
    (.newWorktreesStartFromOrigin, "newWorktreesStartFromOrigin"),
    (.sidebarAutoSettleOnMerge, "sidebarAutoSettleOnMerge"),
    (.sidebarAutoSettleKeepPullRequests, "sidebarAutoSettleKeepPullRequests"),
    (.ghqCloneLayout, "ghqCloneLayout"),
  ]
  #expect(Set(cases.map { $0.0 }) == Set(HostPreferences.Flag.allCases))
  for (flag, key) in cases {
    let data = try JSONEncoder().encode([key: true])
    let preferences = try JSONDecoder().decode(HostPreferences.self, from: data)
    #expect(preferences.value(flag) == true)
    for (other, _) in cases where other != flag { #expect(preferences.value(other) == nil) }
    let update = try JSONEncoder().encode(HostPreferences.FlagUpdate(flag, on: false))
    let patch = try JSONDecoder().decode([String: [String: Bool]].self, from: update)
    #expect(patch == ["patch": [key: false]])
  }
}

@Test func inactivitySettingEncodesOffAsNull() throws {
  for value: Int? in [nil, 1, 7, 90] {
    let update = try HostPreferences.AutoSettleUpdate(days: value)
    let data = try JSONEncoder().encode(update)
    let envelope = try #require(JSONSerialization.jsonObject(with: data) as? [String: [String: Any]])
    let patch = try #require(envelope["patch"])
    #expect(Set(patch.keys) == ["sidebarAutoSettleAfterDays"])
    if let value { #expect(patch["sidebarAutoSettleAfterDays"] as? Int == value) }
    else { #expect(patch["sidebarAutoSettleAfterDays"] is NSNull) }
  }
  #expect(throws: FoxClientError.self) { try HostPreferences.AutoSettleUpdate(days: 0) }
  #expect(throws: FoxClientError.self) { try HostPreferences.AutoSettleUpdate(days: 91) }
}
