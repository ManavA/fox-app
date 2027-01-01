import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct ScheduleOptionsTests {
  private let all: Set<String> = ["scheduledTaskGateScripts", "scheduledTaskCheckChoice", "scheduledTaskWhenAsleep"]
  private func value(_ json: String) throws -> JSONValue { try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)) }
  private func options(_ json: String? = nil, _ offers: Set<String>? = nil) throws -> ScheduleOptions {
    let options = ScheduleOptions(try json.map(value), offers: offers ?? all, style: Style(Preferences()))
    options.show(daily: true)
    return options
  }
  private func type(_ options: ScheduleOptions, _ text: String) {
    options.script.stringValue = text
    options.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: options.script))
  }

  @Test func aNewTaskRunsOnceAfterASleep() throws {
    let options = try options()
    #expect(options.asleep.titleOfSelectedItem == "Run once when it is back" && !options.asleep.isHidden)
    #expect(options.fields == ["whenAsleep": .string("run_once")])
    options.show(daily: false)
    #expect(options.asleep.isHidden && options.fields["whenAsleep"] == nil)
  }

  @Test func anOlderTaskSkipsAndAnUnrelatedEditLeavesItSo() throws {
    let options = try options("{}")
    #expect(options.asleep.titleOfSelectedItem == "Skip" && options.fields.isEmpty)
    options.asleep.selectItem(at: 0)
    options.asleep.change()
    #expect(options.fields == ["whenAsleep": .string("run_once")])
  }

  @Test func aCheckHasItsChoiceAndCanBeCleared() throws {
    let options = try options(#"{"gateScript":"git fetch","gateWhen":"changed","whenAsleep":"skip"}"#)
    #expect(options.script.stringValue == "git fetch" && options.when.titleOfSelectedItem == "Only when its output changed" && !options.tryButton.isHidden)
    #expect(options.fields == ["gateScript": .string("git fetch"), "gateWhen": .string("changed")])
    let tall = options.wanted
    type(options, "  ")
    #expect(options.when.isHidden && options.tryButton.isHidden && options.wanted < tall)
    #expect(options.fields == ["gateScript": .null])
    type(options, "make news")
    #expect(!options.when.isHidden && options.wanted == tall)
  }

  @Test func aTryStartsNoAgentAndSaysWhatWouldHappen() async throws {
    let options = try options()
    type(options, " make news ")
    var asked = [[String: JSONValue]]()
    var answers = try [#"{"outcome":"passed","exitCode":0,"output":"two new issues","detail":null,"outputCut":false}"#,
      #"{"outcome":"nothing_to_do","exitCode":3,"output":"","detail":null,"outputCut":false}"#,
      #"{"outcome":"failed","exitCode":null,"output":"","detail":"It took too long.","outputCut":false}"#].map(value)
    options.run = { asked.append($0); return answers.removeFirst() }
    let low = options.wanted
    await options.tryNow(project: "p", thread: nil, strategy: nil)
    #expect(asked.first == ["gateScript": .string("make news"), "projectId": .string("p"), "workspaceStrategy": .object(["type": .string("root")])])
    #expect(options.result.stringValue == "The agent would start\ntwo new issues" && options.wanted > low)
    await options.tryNow(project: "p", thread: .string("t"), strategy: try value(#"{"type":"existing_worktree","worktreePath":"/sample/copy"}"#))
    #expect(asked.last?["threadId"] == .string("t") && asked.last?["workspaceStrategy"]?["worktreePath"] == .string("/sample/copy"))
    #expect(options.result.stringValue == "Nothing to do (exit code 3)")
    await options.tryNow(project: "p", thread: nil, strategy: nil)
    #expect(options.result.stringValue == "Check failed\nIt took too long.")
    options.run = { _ in throw FoxClientError.disconnected }
    await options.tryNow(project: "p", thread: nil, strategy: nil)
    #expect(options.result.stringValue == FoxClientError.disconnected.localizedDescription && options.tryButton.isEnabled)
  }

  @Test func anOlderServerOffersNothingOfIt() throws {
    let old = try options(#"{"gateScript":"git fetch"}"#, [])
    #expect(old.wanted == 0 && old.fields.isEmpty)
    let middle = try options(nil, ["scheduledTaskGateScripts"])
    type(middle, "make news")
    #expect(middle.when.isHidden && middle.tryButton.isHidden && middle.fields == ["gateScript": .string("make news")])
  }

  @Test func theHistorySaysWhatHappened() {
    let words = [("started", 1), ("start_failed", 1), ("nothing_to_do", 4), ("check_failed", 1), ("ran_late", 1), ("ran_late", 3), ("missed", 1), ("missed", 2), ("later_kind", 1)]
      .map { ScheduleHistory.label($0.0, $0.1) }
    #expect(words == ["Started", "Could not start", "Nothing to do ×4", "Check failed", "Missed 1 time, ran late", "Missed 3 times, ran once late",
      "Missed 1 time", "Missed 2 times", "later kind"])
  }

  @Test func theTaskListOpensTheHistory() async throws {
    let fixture = try SettingsPagesFixture(changes: ["environment": .object(["capabilities": .object(["scheduledTaskWhenAsleep": .bool(true)])])])
    await fixture.open(.scheduling)
    #expect(fixture.views(NSButton.self).contains { $0.accessibilityLabel() == "History Nightly dependency check" })
    let old = try SettingsPagesFixture()
    await old.open(.scheduling)
    #expect(!old.views(NSButton.self).contains { $0.accessibilityLabel()?.hasPrefix("History") == true })
  }
}
