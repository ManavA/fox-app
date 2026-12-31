import Foundation
import Testing

@testable import FoxKit

private func entry(_ number: Int, _ fields: [String: Any] = [:]) -> [String: Any] {
  var row: [String: Any] = ["provider": "github", "host": "github.com", "projectId": "trail-map",
    "projectTitle": "trail-map", "repository": "sample/trail-map", "number": number, "title": "Change \(number)",
    "url": "https://example.test/sample/trail-map/pull/\(number)", "author": ["login": "mira", "name": NSNull(), "avatarUrl": NSNull()],
    "headBranch": "work-\(number)", "baseBranch": "main", "state": "open", "isDraft": false, "mergeability": "mergeable",
    "additions": 0, "deletions": 0, "createdAt": "2026-12-01T10:00:00.000Z", "updatedAt": "2026-12-02T10:00:00Z",
    "viewerReviewRequested": false, "labels": [[String: Any]]()]
  row.merge(fields) { _, new in new }
  return row
}

private func listing(_ rows: [[String: Any]]) throws -> PullRequestListing {
  try JSONDecoder().decode(PullRequestListing.self, from: JSONSerialization.data(withJSONObject: [
    "viewers": ["github.com": "Me"], "providers": [["host": "github.com", "kind": "github", "searchesOnHost": false,
      "projectCount": 1, "configured": true, "detail": NSNull()]], "entries": rows, "errors": [Any](),
    "truncated": false, "nextCursors": [String: String]()]))
}

@Test func searchWordsBecomeFilters() {
  let query = PullRequestQuery.parse(#"label:bug,"needs review" -label:old draft:false author:@Mira review:changes_requested status:failure is:open area:map river "two words""#)
  #expect(query.text == "river two words")
  #expect(query.filters.labels == [["bug", "needs review"], ["area:map"]])
  #expect(query.filters.excluded == ["old"])
  #expect(query.filters.draft == "hide" && query.filters.author == "Mira")
  #expect(query.filters.review == "changes-requested" && query.filters.checks == "failing")
  #expect(PullRequestQuery.parse("author:a author:b").filters.authorsConflict)
  #expect(PullRequestQuery.parse("http://example.test/a").text == "http://example.test/a")
  #expect(PullRequestQuery.parse("draft:maybe label:").text == "draft:maybe label:")
  #expect(PullRequestQuery.removing("draft", from: "map draft:true label:bug") == "map label:bug")
}

@Test func pastedAddressNamesAPullRequest() throws {
  let github = try #require(PullRequestQuery.pullRequestURL(" https://github.com/sample/trail-map/pull/12/files "))
  #expect(github.repository == "sample/trail-map" && github.number == 12 && github.host == "github.com")
  let gitlab = try #require(PullRequestQuery.pullRequestURL("https://gitlab.com/sample/maps/trail/-/merge_requests/7"))
  #expect(gitlab.repository == "sample/maps/trail" && gitlab.number == 7)
  #expect(PullRequestQuery.pullRequestURL("https://github.com/sample/trail-map/issues/12") == nil)
}

@Test func listGroupsFiltersAndRanks() throws {
  let bug = ["name": "Bug", "color": "d73a4a"]
  let list = try listing([
    entry(1, ["checksState": "passing"]),
    entry(2, ["checksState": "passing", "reviewDecision": "approved", "labels": [bug]]),
    entry(3, ["mergeability": "conflicting"]),
    entry(4, ["author": ["login": "me"], "isDraft": true]),
    entry(5, ["viewerReviewRequested": true, "updatedAt": "2026-12-05T10:00:00Z"]),
    entry(6, ["state": "merged"]),
  ])
  var view = PullRequestListPreferences()
  #expect(view.groups(list).map(\.title) == ["Authored", "Review requested", "Others"])
  #expect(view.groups(list).last?.entries.map(\.number) == [2, 1, 3])
  view.sort = "updated"
  view.q = "label:bug"
  #expect(view.groups(list).flatMap(\.entries).map(\.number) == [2])
  view.q = "work-3 trail"
  #expect(view.groups(list).flatMap(\.entries).map(\.number) == [3])
  view.q = "author:@me"
  #expect(view.groups(list).flatMap(\.entries).map(\.number) == [4])
  view.q = nil
  view.involvement = "reviewing"
  #expect(view.groups(list).map(\.title) == [nil] && view.groups(list)[0].entries.map(\.number) == [5])
  view = .init()
  view.state = "merged"
  #expect(view.groups(list).flatMap(\.entries).map(\.number) == [6])
  #expect(list.entries.map { $0.status?.text } == ["Checks passed", "Ready to merge", "Conflicts with main", "Draft",
    "Your review", nil])
}

@Test func primaryButtonFollowsTheRequest() throws {
  func detail(_ change: [String: Any]) throws -> PullRequestDetail {
    var row = entry(1)
    row.merge(["workspaceRoot": "/sample", "body": "", "changedFiles": 1, "mergedAt": NSNull(), "closedAt": NSNull(),
      "reviewers": [Any](), "checks": [Any](), "autoMergeEnabled": false,
      "mergeCapabilities": ["merge": false, "squash": true, "rebase": false],
      "capabilities": ["diff": true, "comment": true, "actions": ["merge", "ready", "enable-auto-merge"],
        "mergeMethods": ["merge", "squash"], "review": ["inlineComment": true, "reply": true, "resolve": true,
          "verdicts": ["comment"]], "reviewers": ["request": true, "listCandidates": true]],
      "viewerPermissions": ["actions": ["merge", "ready", "enable-auto-merge"], "verdicts": ["comment"],
        "comment": true, "resolve": true, "requestReviewers": true]] as [String: Any]) { _, new in new }
    row.merge(change) { _, new in new }
    return try JSONDecoder().decode(PullRequestDetail.self, from: JSONSerialization.data(withJSONObject: row))
  }
  #expect(try detail([:]).primary == .merge(blocked: nil))
  #expect(try detail([:]).allowedMethods == ["squash"])
  #expect(try detail(["mergeability": "conflicting"]).primary == .conflicts)
  #expect(try detail(["isDraft": true]).primary == .ready)
  #expect(try detail(["state": "merged"]).primary == .badge("Merged"))
  let running: [String: Any] = ["name": "build", "status": "pending", "description": NSNull(), "url": NSNull()]
  #expect(try detail(["checks": [running]]).primary == .autoMerge)
  #expect(PullRequestCheck.summary(try detail(["checks": [running]]).checks) == "1 of 1 running")
}

@Test func usageCountsASharedFolderOnce() throws {
  func report(_ read: String, _ host: String, _ cost: Double) throws -> UsageReport {
    let totals = ["uncachedInputTokens": 10, "cachedInputTokens": 20, "cacheCreationTokens": 0, "outputTokens": 5,
      "reasoningTokens": 1]
    return try JSONDecoder().decode(UsageReport.self, from: JSONSerialization.data(withJSONObject: [
      "contractVersion": 6, "readAt": read,
      "buckets": [["day": "2026-12-20", "provider": "codex", "model": "sample", "totals": totals, "costUsd": cost,
        "cacheSavingsUsd": 1, "costSource": "modelPriced", "records": 2, "unpricedRecords": 0, "sessions": 1,
        "sourcePath": "/sample/.codex"]],
      "sources": [["fingerprint": ["hostId": host, "provider": "codex", "resolvedHomePath": "/sample/.codex",
        "volumeId": "1"], "status": "ok", "distinctSessions": 3, "message": NSNull()]],
    ]))
  }
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
  let now = try #require(PageText.date("2026-12-22T12:00:00Z"))
  let window = UsageWindow(days: 7, now: now, calendar: calendar)
  let same = UsageTotals([("Studio", try report("2026-12-22", "a", 2)), ("Laptop", try report("2026-12-21", "a", 2))], window: window)
  #expect(same.cost == 2 && same.sessions == 3 && same.duplicates == ["Laptop: /sample/.codex"])
  let both = UsageTotals([("Studio", try report("2026-12-22", "a", 2)), ("Laptop", try report("2026-12-21", "b", 5))], window: window)
  #expect(both.cost == 7 && both.sessions == 6 && both.tokens.total == 70)
  #expect(both.periods.count == 7 && both.periods[4].cost["codex"] == 7)
  #expect(both.savingsText == "$2.00")
  #expect(UsageTotals([("Studio", try report("2026-12-22", "a", 2))], window: window, hidden: ["codex"]).models.isEmpty)
}

@Test func usageNumbersReadLikeTheWebPage() {
  #expect(UsageText.tokens(999) == "999" && UsageText.tokens(999_999) == "1M" && UsageText.tokens(12_340) == "12.3K")
  #expect(UsageText.percent(0.99996) == ">99.9%" && UsageText.percent(0.0001) == "<0.1%")
  #expect(UsageText.usd(1234.5) == "$1,234.50")
}

@Test func pageAnswersSurviveARestart() throws {
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: folder) }
  let list = try listing((1...2_000).map { entry($0, ["title": String(repeating: "Long title ", count: 20)]) })
  PageCache(folder: folder).save(list, as: "pulls")
  let clock = ContinuousClock()
  var loaded: PullRequestListing?
  let time = clock.measure { loaded = PageCache(folder: folder).load("pulls") }
  #expect(loaded == list)
  print("2,000 pull requests from disk in \(time)")
}
