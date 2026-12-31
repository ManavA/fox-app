import AppKit
import FoxKit

/// Title with one main button, one quiet line of facts, then the tabs. Problems get lines of their own.
@MainActor final class PullRequestHead: Surface {
  let title: NSTextField
  let facts: NSTextField
  let tabs = PageFlow(gap: 2)
  let tools = PageFlow()
  let review = PageFlow()
  let extra = PageColumn()
  private let rule = Surface()

  init(_ s: Style) {
    title = s.label("", 3, s.text, .semibold)
    facts = s.label("", -2, s.muted)
    super.init(frame: .zero)
    paint(s.canvas)
    rule.paint(s.windowLine)
    title.lineBreakMode = .byTruncatingTail
    title.isSelectable = true
    facts.lineBreakMode = .byTruncatingTail
    subviews = [title, facts, extra, tabs, review, tools, rule]
  }

  required init?(coder: NSCoder) { fatalError() }

  static let side: CGFloat = 20

  func clear() {
    tools.items = []
    tabs.items = []
    review.items = []
    extra.clear()
  }

  private static func wide(_ flow: PageFlow) -> CGFloat {
    flow.items.reduce(0) { $0 + ceil($1.intrinsicContentSize.width) + flow.gap }
  }

  /// What scrolls away above the tabs.
  func lead(_ width: CGFloat) -> CGFloat {
    let more = extra.rows.isEmpty ? 0 : extra.height(for: width - 2 * Self.side) + 6
    return 60 + more
  }
  func height(for width: CGFloat) -> CGFloat { lead(width) + 34 }

  override func layout() {
    super.layout()
    let width = bounds.width, lead = lead(width)
    let actions = min(Self.wide(tools), width * 0.6)
    put(tools, width - Self.side - actions, 8, actions, 28)
    let tall = ceil(title.intrinsicContentSize.height)
    put(title, Self.side - 2, 8 + floor((28 - tall) / 2), max(40, width - 2 * Self.side - actions - 10), tall)
    put(facts, Self.side - 2, 38, width - 2 * Self.side, ceil(facts.intrinsicContentSize.height))
    put(extra, Self.side, 60, width - 2 * Self.side, max(0, lead - 66))
    let right = Self.wide(review)
    put(review, width - Self.side - right, lead, right, 28)
    put(tabs, Self.side - 8, lead, max(0, width - 2 * Self.side - right), 28)
    put(rule, 0, bounds.height - 0.5, width, 0.5)
  }
}
