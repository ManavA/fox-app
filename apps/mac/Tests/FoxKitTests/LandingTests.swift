import Foundation
import Testing

@testable import FoxKit

@Suite struct LandingTests {
  private func checkout(_ fields: [String: Any]) throws -> Checkout {
    var value: [String: Any] = ["isRepo": true, "hasPrimaryRemote": true, "isDefaultRef": false, "refName": "map-legend",
      "hasUpstream": true, "hasWorkingTreeChanges": false, "aheadCount": 0, "behindCount": 0,
      "workingTree": ["files": [Any]()]]
    value.merge(fields) { $1 }
    return try JSONDecoder().decode(Checkout.self, from: JSONSerialization.data(withJSONObject: value))
  }
  private let open: [String: Any] = ["pr": ["url": "https://example.com/pull/7", "state": "open", "number": 7]]

  @Test func theNextStepFollowsTheStateOfTheBranch() throws {
    let dirty: [String: Any] = ["hasWorkingTreeChanges": true]
    #expect(Landing(try checkout(dirty)).main == .git(.commitPushRequest))
    #expect(Landing(try checkout(dirty.merging(open) { $1 })).main == .git(.commitPush))
    #expect(Landing(try checkout(dirty.merging(["isDefaultRef": true]) { $1 })).main == .git(.commitPush))
    #expect(Landing(try checkout(dirty.merging(["hasPrimaryRemote": false]) { $1 })).main == .git(.commit))
    #expect(Landing(try checkout(dirty.merging(["behindCount": 2]) { $1 })).main == .git(.commit))
    #expect(Landing(try checkout(["aheadCount": 1])).main == .git(.request))
    #expect(Landing(try checkout(["aheadCount": 1].merging(open) { $1 })).main == .git(.push))
    #expect(Landing(try checkout(["behindCount": 1])).main == .pull)
    #expect(Landing(try checkout(["aheadOfDefaultCount": 3])).main == .git(.request))
    #expect(Landing(try checkout(["hasUpstream": false, "hasPrimaryRemote": false])).main == .publish)
    #expect(Landing(try checkout(["isRepo": false])).main == .initialize)
  }

  @Test func nothingToDoHasNoButton() throws {
    #expect(Landing(try checkout([:])).main == nil)
    #expect(Landing(try checkout(open)).main == nil)
    #expect(Landing(try checkout(["hasUpstream": false])).main == nil)
    let diverged = Landing(try checkout(["aheadCount": 1, "behindCount": 1]))
    #expect(diverged.main == nil && diverged.note == .diverged)
    #expect(Landing(try checkout(["refName": NSNull(), "hasWorkingTreeChanges": true])).note == .detached)
  }

  @Test func theArrowHoldsOnlyWhatCanRun() throws {
    let landing = Landing(try checkout(["hasWorkingTreeChanges": true, "aheadCount": 1]))
    #expect(landing.others == [.git(.commitPush), .git(.commit), .git(.push), .git(.request)])
    #expect(Landing(try checkout(["hasWorkingTreeChanges": true, "hasPrimaryRemote": false])).others == [.publish])
  }

  @Test func aCopyIsAddedToAProjectWithoutARemote() throws {
    let local: [String: Any] = ["hasWorkingTreeChanges": true, "hasPrimaryRemote": false]
    let landing = Landing(try checkout(local), copy: true)
    #expect(landing.main == .addToProject && landing.others == [.git(.commit), .publish])
    #expect(Landing(try checkout(["hasWorkingTreeChanges": true]), copy: true).others.contains(.addToProject))
    #expect(Landing(try checkout(["hasPrimaryRemote": false, "hasUpstream": false]), copy: true).main == .publish)
    #expect(Landing(try checkout(["hasPrimaryRemote": false, "aheadOfDefaultCount": 1]), copy: true).main == .addToProject)
  }

  @Test func onlyAPushToTheDefaultBranchAsks() throws {
    let main = try checkout(["isDefaultRef": true])
    #expect(Landing.asks(.commitPush, main) && Landing.asks(.push, main) && !Landing.asks(.commit, main))
    #expect(!Landing.asks(.commitPush, try checkout([:])))
  }

  @Test func oneActionCarriesTheWholeStep() throws {
    let action = SourceGitAction(.commitPushRequest, cwd: "/sample", branch: "map-legend", project: "trail", chat: "distance",
      message: nil, paths: ["a.ts"])
    let wire = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(action)) as? [String: Any])
    #expect(wire["action"] as? String == "commit_push_pr")
    #expect(wire["filePaths"] as? [String] == ["a.ts"])
    #expect(wire["commitMessage"] == nil && wire["featureBranch"] == nil)
    let safe = SourceGitAction(.commitPush, cwd: "/sample", branch: "main", newBranch: true)
    #expect(String(decoding: try JSONEncoder().encode(safe), as: UTF8.self).contains(#""featureBranch":true"#))
  }

  @Test func eventsKeepTheHookAndItsReason() throws {
    var reader = GitEventReader()
    func read(_ json: String) throws -> GitEvent? {
      try reader.read(JSONDecoder().decode(GitWireEvent.self, from: Data(json.utf8)))
    }
    #expect(try read(#"{"kind":"action_started","phases":["commit"]}"#) == nil)
    #expect(try read(#"{"kind":"phase_started","phase":"commit","label":"Committing..."}"#) == .phase(.commit))
    #expect(try read(#"{"kind":"hook_started","hookName":"pre-commit"}"#) == .hook("pre-commit"))
    #expect(try read(#"{"kind":"hook_output","hookName":"pre-commit","stream":"stderr","text":"total.ts:12 unused variable"}"#)
      == .output("total.ts:12 unused variable"))
    let failure = #"{"kind":"action_failed","phase":"commit","message":"The commit hook failed."}"#
    #expect(throws: GitFailure(message: "The commit hook failed.", hook: "pre-commit", output: ["total.ts:12 unused variable"])) {
      try read(failure)
    }
  }

  @Test func aHookThatPassedIsNotBlamed() throws {
    var reader = GitEventReader()
    func read(_ json: String) throws { _ = try reader.read(JSONDecoder().decode(GitWireEvent.self, from: Data(json.utf8))) }
    try read(#"{"kind":"hook_started","hookName":"pre-commit"}"#)
    try read(#"{"kind":"hook_output","hookName":"pre-commit","stream":"stdout","text":"fine"}"#)
    try read(#"{"kind":"hook_finished","hookName":"pre-commit","exitCode":0,"durationMs":4}"#)
    #expect(throws: GitFailure(message: "The remote rejected the push.", hook: nil, output: [])) {
      try read(#"{"kind":"action_failed","phase":"push","message":"The remote rejected the push."}"#)
    }
  }
}
