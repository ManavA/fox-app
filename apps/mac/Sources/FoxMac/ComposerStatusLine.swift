import AppKit
import FoxKit

/// The words behind a pull request number, with a colour only when something needs a person.
@MainActor struct RequestWords: Equatable {
  enum Tone { case calm, failed, ready }
  let number: Int
  let url, words: String
  let tone: Tone
  var title: String { "#\(number) " + words }

  init(_ request: SidebarPullRequest) {
    number = request.number
    url = request.url
    let state = request.snapshot
    let found: (String, Tone) = switch state?.state {
    case "merged": ("merged", .calm)
    case "closed": ("closed", .calm)
    case nil: ("open", .calm)
    default:
      if state?.checksState == "failing" { ("checks failing", .failed) }
      else if state?.mergeability == "conflicting" { ("has conflicts", .failed) }
      else if state?.isDraft == true { ("draft", .calm) }
      else if request.readyToMerge { ("ready to merge", .ready) }
      else if state?.checksState == "pending" { ("checks running", .calm) }
      else if state?.reviewDecision == "changes-requested" { ("changes requested", .calm) }
      else if state?.reviewDecision == "review-required" { ("waits for review", .calm) }
      else { ("open", .calm) }
    }
    words = NativeStrings.text(found.0)
    tone = found.1
  }

  init?(_ request: Checkout.PR) {
    guard let number = request.number else { return nil }
    self.number = number
    url = request.url
    words = NativeStrings.text(["merged", "closed"].contains(request.state) ? request.state : "open")
    tone = .calm
  }
}

extension Conversation {
  var requestWords: RequestWords? {
    guard draft.newChat == nil else { return nil }
    let linked = workspace?.shell.chats.first { $0.id == id }?.sidebarPullRequests ?? []
    return (linked.last { $0.snapshot?.state == "open" } ?? linked.last).map(RequestWords.init)
      ?? checkoutStatus?.pr.flatMap(RequestWords.init)
  }

  static func statusLink(_ s: Style, _ run: @escaping () -> Void) -> ActionButton {
    let button = s.button("", nil, run)
    button.setInteraction(hover: s.hover, pressed: s.pressed)
    button.setChromeFocus(s.accent)
    button.isHidden = true
    return button
  }

  func arrangeRequest(x: CGFloat, end: CGFloat, y: CGFloat) {
    let words = isHero ? nil : requestWords
    requestLink.isHidden = words == nil || end - x < 50
    requestLabel.isHidden = requestLink.isHidden
    changesLink.isHidden = changeInsertions.isHidden
    if !changesLink.isHidden {
      let frame = changeInsertions.frame.union(changeDeletions.frame)
      put(changesLink, frame.minX - 3, y + 2, frame.width, 22)
      changesLink.setAccessibilityLabel(said("Show changes: %1$@", changeInsertions.stringValue + " " + changeDeletions.stringValue))
    }
    guard let words, !requestLink.isHidden else { return }
    let ink = switch words.tone {
    case .calm: s.muted
    case .failed: s.red.readable(on: [s.canvas])
    case .ready: s.green.readable(on: [s.canvas])
    }
    requestLabel.stringValue = words.title
    requestLabel.textColor = ink
    requestLink.toolTip = words.title
    requestLink.setAccessibilityLabel(words.title)
    let width = min(ceil(requestLabel.intrinsicContentSize.width) + 8, end - x - 4)
    put(requestLabel, x + 4, changeInsertions.frame.minY, width, 18)
    put(requestLink, x, y + 2, width + 8, 22)
  }

  func openRequest() { requestWords.map { Inspector.openPR($0.url) } }
}
