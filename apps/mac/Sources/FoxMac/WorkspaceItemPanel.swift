import AppKit
import FoxKit

final class WorkspaceItemPanel: Surface {
  let scroll = OverlayScroll.forText(wrap: true)
  private let style: Style
  private let tasks = Surface()
  private var text = ""
  private var showingSteps = false
  private var stepRows = [PlanStep]()
  private var started = false

  init(_ style: Style) {
    self.style = style
    super.init(frame: .zero)
    let view = scroll.documentView as? NSTextView
    view?.isEditable = false
    view?.backgroundColor = style.panel
    view?.textContainerInset = NSSize(width: 6, height: 8)
    subviews = [scroll, tasks]
    showStatus("Loading…")
  }
  required init?(coder: NSCoder) { fatalError() }

  func showStatus(_ value: String) {
    showingSteps = false
    (scroll.documentView as? NSTextView)?.textStorage?.setAttributedString(NSAttributedString(
      string: value, attributes: [.foregroundColor: style.muted, .font: style.font(-1)]))
    needsLayout = true
  }

  func append(_ frame: CommandOutputFrame) {
    showingSteps = false
    let follow = !started || scroll.documentVisibleRect.maxY >= (scroll.documentView?.bounds.height ?? 0) - 8
    started = true
    if frame.kind == "replace" { text = "" }
    text.append(frame.text)
    if text.utf8.count > 160_000 { text = String(text.suffix(40_000)) }
    let visible = text
      .replacingOccurrences(of: "\u{001b}\\[[0-?]*[ -/]*[@-~]", with: "", options: .regularExpression)
    let prefix = frame.truncated ? "Earlier output not shown\n" : ""
    let suffix = frame.savedOutputPath.map { "\nOutput truncated\n" + $0 } ?? ""
    let content = visible.isEmpty && !frame.running && suffix.isEmpty ? "No output." : prefix + visible + suffix
    let view = scroll.documentView as? NSTextView
    view?.textStorage?.setAttributedString(NSAttributedString(string: content,
      attributes: [.foregroundColor: style.text, .font: style.font(-2, mono: true)]))
    if follow { view?.scrollToEndOfDocument(nil) }
    needsLayout = true
  }

  func renderPlan(_ item: ChatMessage) {
    showingSteps = item.planSteps != nil
    if let steps = item.planSteps {
      stepRows = steps
    } else {
      var plan = item
      if plan.text.hasPrefix("## Proposed plan\n\n") {
        plan.text = String(plan.text.dropFirst("## Proposed plan\n\n".count))
      }
      (scroll.documentView as? NSTextView)?.textStorage?.setAttributedString(style.rich(plan, asMarkdown: true))
    }
    needsLayout = true
  }

  override func layout() {
    super.layout()
    scroll.isHidden = showingSteps
    tasks.isHidden = !showingSteps
    put(scroll, 0, 0, bounds.width, bounds.height)
    guard showingSteps else { return }
    put(tasks, 4, 6, max(0, bounds.width - 8), max(0, bounds.height - 6))
    tasks.subviews = []
    var y: CGFloat = 4
    for step in stepRows {
      let complete = step.status == "completed"
      let icon = NSImageView(image: NSImage(systemSymbolName: complete ? "checkmark.square" : "square",
        accessibilityDescription: complete ? "Completed" : "Pending") ?? NSImage())
      icon.contentTintColor = complete ? style.green : style.muted
      icon.setAccessibilityRole(.checkBox)
      icon.setAccessibilityLabel(step.text)
      icon.setAccessibilityValue(complete)
      let label = MaskingLabel(wrappingLabelWithString: step.text)
      label.font = style.font()
      label.textColor = style.text
      let width = max(0, tasks.bounds.width - 31)
      let height = ceil(label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 300)).height ?? 22)
      tasks.put(icon, 2, y + 1, 16, 16)
      tasks.put(label, 26, y, width, height)
      y += max(22, height) + 8
    }
  }
}
