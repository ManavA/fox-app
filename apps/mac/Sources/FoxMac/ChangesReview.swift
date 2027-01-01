import AppKit
import FoxKit

/// Comments on lines in Changes can go to the review of the pull request instead of the agent.
extension Inspector {
  var reviewRequest: Checkout.PR? {
    guard let request = checkoutStatus?.pr, request.state == "open", PullRequestQuery.pullRequestURL(request.url) != nil else { return nil }
    return request
  }

  /// The pull request knows only the lines that were pushed.
  var reviewObstacle: String? {
    if changesScope != .branch { return NativeStrings.text("Comment on the Branch changes for a review.") }
    if checkoutStatus?.hasWorkingTreeChanges == true || (checkoutStatus?.aheadCount ?? 0) > 0 || (checkoutStatus?.behindCount ?? 0) > 0 {
      return NativeStrings.text("Push the changes first, so that the lines match.")
    }
    return nil
  }

  func addReviewChoice(to menu: NSMenu) {
    guard !reviewComments.isEmpty, let request = reviewRequest else { return }
    let title = NativeStrings.text("Add to review of #%@").replacingOccurrences(of: "%@", with: request.number.map(String.init) ?? "")
    menu.chatAction(title, enabled: reviewObstacle == nil) { [weak self] in self?.addCommentsToReview() }
    (menu.items.last as? ChatMenuItem)?.detail = reviewObstacle
  }

  private func reviewDraft(_ note: Attachment) -> ReviewDraftComment? {
    guard let context = note.terminalContext, context.sectionId == "branch", let path = context.filePath,
      let label = context.rangeLabel, let lines = inlineDiff.excerpt(path) else { return nil }
    let ends = label.components(separatedBy: " to ").compactMap { Int($0.dropFirst()) }
    guard let first = ends.first, let last = ends.last, first <= last else { return nil }
    let old = label.hasPrefix("-")
    let now = lines.filter { (old ? $0.old : $0.new).map((first...last).contains) ?? false }
    if let written = context.diff?.components(separatedBy: "\n").filter({ $0.first != (old ? "+" : "-") }),
      written.map({ String($0.dropFirst()) }) != now.map(\.text) { return nil }
    return ReviewDraftComment(path, old: old, now, context.text)
  }

  /// Opens the pull request with the comments in its review. Nothing leaves this Mac before the person submits it.
  func addCommentsToReview() {
    guard reviewObstacle == nil, let request = reviewRequest, let workspace, let draft = changesDraft else { return }
    let pairs = reviewComments.compactMap { note in reviewDraft(note).map { (note, $0) } }
    if pairs.count < reviewComments.count { workspace.report(NativeStrings.text("Comments on lines that changed stay in Changes.")) }
    guard !pairs.isEmpty else { return }
    if workspace.pageKind != .pulls { workspace.openPage(.pulls) }
    guard let page = workspace.page as? PullRequestsPage, page.submitted(request.url),
      let view = page.details.first(where: { $0.id == page.current })?.view as? PullRequestView,
      view.isFor(request.url) else { return }
    view.take(pairs.map(\.1))
    draft.remove(pairs.map(\.0))
    draft.visible?.refresh()
    inlineDiff.needsLayout = true
    updateBar()
    workspace.changed?()
  }
}

extension ReviewDraftComment {
  init?(_ path: String, old: Bool, _ lines: [ChangesInlineDiff.Line], _ words: String) {
    let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let last = lines.last, !words.isEmpty else { return nil }
    self.init(path: path, anchor: old ? "-\(last.old ?? 0)" : "+\(last.new ?? 0)", position: PullRequestView.position(last, old: old),
      start: lines.count > 1 ? PullRequestView.position(lines[0], old: old) : nil, body: words)
  }
}

extension PullRequestView {
  func isFor(_ url: String) -> Bool {
    guard let link = PullRequestQuery.pullRequestURL(url), case .number(let number)? = ref["number"],
      case .string(let repository)? = ref["repository"] else { return false }
    return Int(number) == link.number && repository.lowercased() == link.repository.lowercased()
  }

  func take(_ comments: [ReviewDraftComment]) {
    state.pending += comments
    state.reviewing = true
    choose("Code")
    diff?.needsLayout = true
  }

  var reviewQuestion: String { NativeStrings.text(state.verdict == "approve" ? "Confirm approve?" : "Submit this review?") }
}
