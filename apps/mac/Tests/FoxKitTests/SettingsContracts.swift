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

@Test func generalPhoneOptionsKeepNullableQuietHoursAndWireValues() throws {
  let json = #"{"phones":[{"id":"phone-sample","label":"iPhone","current":false,"confirmedAt":null}],"options":{"chats":"pinned","onlyWhenNeeded":true,"showContents":false,"quietHours":null}}"#
  let status = try JSONDecoder().decode(GeneralPhoneStatus.self, from: Data(json.utf8))
  #expect(status.phones.first?.confirmedAt == nil)
  var options = status.options
  let encoded = try JSONEncoder().encode(options)
  let fields = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
  #expect(fields["chats"] as? String == "pinned")
  #expect(fields["onlyWhenNeeded"] as? Bool == true)
  #expect(fields["showContents"] as? Bool == false)
  #expect(fields["quietHours"] is NSNull)
  options.quietHours = .init(start: "22:00", end: "07:00", timeZone: "America/Los_Angeles")
  let roundTrip = try JSONDecoder().decode(GeneralPhoneStatus.Options.self, from: JSONEncoder().encode(options))
  #expect(roundTrip.quietHours?.start == "22:00")
  #expect(roundTrip.quietHours?.end == "07:00")
  #expect(roundTrip.quietHours?.timeZone == "America/Los_Angeles")
}

@Test func superAgentApprovalDependsOnTheHostAndAccess() throws {
  let decoder = JSONDecoder()
  let ready = try decoder.decode(GeneralHostConfiguration.SuperAgent.self,
    from: Data(#"{"on":false,"availability":"ready"}"#.utf8))
  let on = try decoder.decode(GeneralHostConfiguration.SuperAgent.self,
    from: Data(#"{"on":true,"availability":"ready","untilQuit":true}"#.utf8))
  #expect(!ready.canChange(local: false, settings: true, operate: true))
  #expect(!ready.canChange(local: true, settings: false, operate: true))
  #expect(ready.canChange(local: true, settings: true, operate: false))
  #expect(on.canChange(local: false, settings: false, operate: true))
  #expect(!on.canChange(local: true, settings: true, operate: false))
}
