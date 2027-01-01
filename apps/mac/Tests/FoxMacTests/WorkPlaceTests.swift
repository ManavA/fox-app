import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct WorkPlaceTests {
  @Test func twoSettingsAreOneChoice() {
    for place in WorkPlace.allCases {
      #expect(WorkPlace(mode: place.mode, ownCopy: place.fields[WorkPlace.own]) == place)
    }
    #expect(WorkPlace(mode: nil, ownCopy: nil) == .folder && WorkPlace(mode: "worktree", ownCopy: .bool(false)) == .copy)
    #expect(WorkPlace(mode: "local", ownCopy: .bool(true)) == .copyWhenTaken)
  }

  private func stage(_ settings: [String: JSONValue], working: Bool, copy: String? = nil, home: Bool = true) throws -> (Application, Conversation) {
    let app = Application(server: AnswerServer(), live: false)
    let w = app.workspace
    w.connected = true
    w.projectDefaults = settings
    w.workspaceCapabilities = try JSONDecoder().decode(WorkspaceCapabilities.self, from: Data(#"{"resultHome":\#(home)}"#.utf8))
    var busy = Chat(id: "a", projectID: "p", title: "One", status: working ? .working : .done, updatedAt: .now)
    busy.worktreePath = copy
    w.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")], chats: [busy]))
    w.newChat("p")
    return (app, try #require(w.focused))
  }

  @Test func aSecondChatGetsItsOwnCopyOfThePresentFiles() throws {
    let own: [String: JSONValue] = ["secondChatOwnCopy": .bool(true)]
    let (app, chat) = try stage(own, working: true)
    defer { app.main.close() }
    let choices = try #require(chat.draft.newChat)
    #expect(choices.worktree && choices.includeChanges == true && choices.startFromOrigin == false)
    let sent = try JSONValue.encoded(choices.launchWorkspace(defaultBranch: "main"))
    #expect(sent["type"] == .string("worktree") && sent["includeChanges"] == .bool(true) && sent["baseRef"] == .string("main"))
    #expect(chat.checkoutExplanation.stringValue == "Fox creates a folder copy when you send.")
    chat.selectCurrentDraftCheckout()
    #expect(chat.draft.newChat?.worktree == false && chat.draft.newChat?.includeChanges == nil)
    chat.selectNewDraftWorktree()
    #expect(chat.draft.newChat?.includeChanges == nil && chat.draft.newChat?.startFromOrigin == nil)
  }

  @Test func otherwiseItWorksInTheFolder() throws {
    for (settings, working, copy, home) in [(["secondChatOwnCopy": JSONValue.bool(false)], true, nil, true), (["secondChatOwnCopy": .bool(true)], false, nil, true),
      (["secondChatOwnCopy": .bool(true)], true, "/sample/copy", true), ([:], true, nil, true), (["secondChatOwnCopy": .bool(true)], true, nil, false)]
      as [([String: JSONValue], Bool, String?, Bool)] {
      let (app, chat) = try stage(settings, working: working, copy: copy, home: home)
      #expect(chat.draft.newChat?.worktree == false && chat.draft.newChat?.includeChanges == nil)
      app.main.close()
    }
  }

  @Test func theChoiceSavesBothSettings() {
    let settings: [String: JSONValue] = ["projectSettingsOverrides": .object(["p": .object(["defaultAutoPull": .bool(true)])])]
    #expect(SourceControlSettingsValues.patch("defaultThreadEnvMode", value: .string("local"), projects: [], in: settings,
      with: WorkPlace.copyWhenTaken.fields) == ["defaultThreadEnvMode": .string("local"), "secondChatOwnCopy": .bool(true)])
    #expect(SourceControlSettingsValues.patch("defaultThreadEnvMode", value: nil, projects: ["p"], in: settings, with: ["secondChatOwnCopy": .null])
      == ["projectSettingsOverrides": .object(["p": .object(["defaultAutoPull": .bool(true)])])])
  }
}
