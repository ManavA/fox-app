import FoxKit
import Testing

struct SourceControlSettingsTests {
  @Test func repositorySettingsInheritAndResetWithoutDiscardingOtherOverrides() {
    let settings: [String: JSONValue] = [
      "defaultAutoPull": .bool(true),
      "pullRequestMergeMethod": .string("merge"),
      "projectSettingsOverrides": .object([
        "trail-map": .object(["pullRequestMergeMethod": .null, "defaultAutoPull": .bool(false)]),
        "field-notes": .object(["reviewGuidesEnabled": .bool(true)]),
      ]),
    ]
    #expect(SourceControlSettingsValues.value("defaultAutoPull", project: "trail-map", in: settings) == .bool(false))
    #expect(SourceControlSettingsValues.value("defaultAutoPull", project: "field-notes", in: settings) == .bool(true))
    #expect(SourceControlSettingsValues.value("pullRequestMergeMethod", project: "trail-map", in: settings) == .null)
    #expect(SourceControlSettingsValues.patch("defaultAutoPull", value: nil, projects: ["trail-map"], in: settings) == [
      "projectSettingsOverrides": .object(["trail-map": .object(["pullRequestMergeMethod": .null])]),
    ])
    #expect(SourceControlSettingsValues.patch("reviewGuidesEnabled", value: nil, projects: ["field-notes"], in: settings) == [
      "projectSettingsOverrides": .object(["field-notes": .null]),
    ])
  }

  @Test func writingStyleChangesOneFieldAndCanInheritOtherHostFields() {
    let settings: [String: JSONValue] = [
      "sourceControlWritingStyle": .object(["mode": .string("repo_conventions"), "followChangeRequestTemplates": .bool(true)]),
      "projectSettingsOverrides": .object(["trail-map": .object([
        "sourceControlWritingStyle": .object(["mode": .string("conventional_commits")]),
      ])]),
    ]
    #expect(SourceControlSettingsValues.value("sourceControlWritingStyle", project: "trail-map", in: settings)?.fields["followChangeRequestTemplates"] == .bool(true))
    #expect(SourceControlSettingsValues.patch("sourceControlWritingStyle", value: .object(["customInstructions": .string("Use short subjects.")]), projects: ["trail-map"], in: settings) == [
      "projectSettingsOverrides": .object(["trail-map": .object([
        "sourceControlWritingStyle": .object(["mode": .string("conventional_commits"),
          "customInstructions": .string("Use short subjects."), "followChangeRequestTemplates": .bool(true)]),
      ])]),
    ])
  }

  @Test func changingProjectWritingModePreservesTheEnvironmentsOtherWritingFields() {
    let settings: [String: JSONValue] = [
      "sourceControlWritingStyle": .object(["mode": .string("custom"),
        "customInstructions": .string("Keep titles short."), "followChangeRequestTemplates": .bool(false)]),
    ]
    let patch = SourceControlSettingsValues.patch("sourceControlWritingStyle",
      value: .object(["mode": .string("conventional_commits")]), projects: ["trail-map"], in: settings)
    let writing = ProjectSettingsValues.overrides("trail-map", in: patch)["sourceControlWritingStyle"]
    #expect(writing?.fields["customInstructions"] == .string("Keep titles short."))
    #expect(writing?.fields["followChangeRequestTemplates"] == .bool(false))
  }

  @Test func inheritingWritingInstructionsPreservesTheCheckoutTemplateChoice() {
    let settings: [String: JSONValue] = [
      "sourceControlWritingStyle": .object(["mode": .string("custom"), "customInstructions": .string("Clear titles.")]),
      "projectSettingsOverrides": .object(["trail-map": .object([
        "sourceControlWritingStyle": .object(["mode": .string("conventional_commits"),
          "customInstructions": .string("Short subjects."), "followChangeRequestTemplates": .bool(false)]),
      ])]),
    ]
    let patch = SourceControlSettingsValues.patch("sourceControlWritingStyle", value: nil,
      projects: ["trail-map"], in: settings, inheritFields: ["mode", "customInstructions"])
    #expect(ProjectSettingsValues.overrides("trail-map", in: patch)["sourceControlWritingStyle"] == .object([
      "mode": .string("custom"), "customInstructions": .string("Clear titles."),
      "followChangeRequestTemplates": .bool(false),
    ]))
  }

  @Test func bindingKeepsTheExistingPrimaryAndUnbindTargetsTheAccount() {
    #expect(SourceControlSettingsValues.binding(project: "trail-map", tracker: "linear", account: "field-notes", existing: ["maps"], selected: ["trails", "maps"]) == [
      "projectId": .string("trail-map"), "binding": .object([
        "tracker": .string("linear"), "accountId": .string("field-notes"), "scope": .string("maps"),
        "additionalScopes": .array([.string("trails")]),
      ]),
    ])
    #expect(SourceControlSettingsValues.binding(project: "trail-map", tracker: "linear", account: "field-notes", existing: ["maps"], selected: []) == [
      "projectId": .string("trail-map"), "accountId": .string("field-notes"), "binding": .null,
    ])
  }

  @Test func nativeGitActionsSelectTheProjectWriterForGeneratedCommitsAndPullRequests() throws {
    let commit = try #require(SourceGitAction(cwd: "/sample/trail-map", branch: "field-notes",
      project: "trail-map", chat: "write", message: nil, paths: ["notes.md"]))
    let request = try JSONValue.encoded(commit).fields
    #expect(request["action"] == .string("commit"))
    #expect(request["commitMessage"] == nil)
    #expect(request["projectId"] == .string("trail-map"))
    #expect(request["threadId"] == .string("write"))
    #expect(request["filePaths"] == .array([.string("notes.md")]))
    #expect(request["expectedBranch"] == .string("field-notes"))
    let pull = try #require(SourceGitAction(cwd: "/sample/trail-map", branch: "field-notes",
      project: "trail-map", chat: "write", message: nil, paths: nil))
    #expect(try JSONValue.encoded(pull).fields["action"] == .string("create_pr"))
    #expect(SourceGitAction(cwd: "/sample/trail-map", branch: "field-notes",
      project: "trail-map", chat: nil, message: nil, paths: []) == nil)
  }
}

extension SourceControlSettingsTests {
  @Test func defaultMergeMethodUsesProjectThenDeviceThenAvailableMethods() {
    let methods = ["merge", "squash", "rebase"]
    #expect(SourceControlSettingsValues.mergeMethod(configured: "squash", last: "rebase", allowed: methods) == "squash")
    #expect(SourceControlSettingsValues.mergeMethod(configured: nil, last: "rebase", allowed: methods) == "rebase")
    #expect(SourceControlSettingsValues.mergeMethod(configured: "rebase", last: "squash", allowed: ["merge"]) == "merge")
    #expect(SourceControlSettingsValues.mergeMethod(configured: nil, last: nil, allowed: []) == nil)
  }
}

extension SourceControlSettingsTests {
  @Test func pullRequestReferenceUsesTheRepositoryAndPositiveServerNumber() {
    #expect(SourceControlSettingsValues.pullRequestRef(
      project: "trail-map", repositoryKey: "github.com/field-notes/trail-map", number: 3) == [
        "projectId": .string("trail-map"), "host": .string("github.com"),
        "repository": .string("field-notes/trail-map"), "number": .number(3),
      ])
    #expect(SourceControlSettingsValues.pullRequestRef(project: "trail-map", repositoryKey: "field-notes", number: 3) == nil)
    #expect(SourceControlSettingsValues.pullRequestRef(
      project: "trail-map", repositoryKey: "github.com/field-notes/trail-map", number: 0) == nil)
  }

  @Test func forkPullRequestRoutesToTheRepositoryInItsURL() {
    #expect(SourceControlSettingsValues.pullRequestRef(project: "trail-map",
      repositoryKey: "github.com/sample/trail-map", number: 3,
      url: "https://github.com/field-notes/trail-map/pull/3")?["repository"] == .string("field-notes/trail-map"))
    #expect(SourceControlSettingsValues.matchesPullRequest("https://github.com/field-notes/trail-map/pull/3",
      "https://github.com/field-notes/trail-map/pull/3?tab=files"))
    #expect(!SourceControlSettingsValues.matchesPullRequest("https://github.com/field-notes/trail-map/pull/3",
      "https://github.com/sample/trail-map/pull/3"))
  }
}
