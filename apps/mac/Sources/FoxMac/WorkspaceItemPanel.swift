import AppKit
import FoxKit

final class WorkspaceItemPanel: Surface {
  let scroll = OverlayScroll.forText(wrap: true)
  private let style: Style
  private let tasks = Surface()
  private var text = ""
  private var showingSteps = false
  private struct TaskRow {
    let step: PlanStep
    let icon: NSImageView
    let label: NSTextField
    let time: NSTextField
  }
  private var taskRows = [TaskRow]()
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
      if steps != taskRows.map(\.step) {
        taskRows = steps.map(taskRow)
        tasks.subviews = taskRows.flatMap { [$0.icon, $0.label, $0.time] }
      }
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
    var y: CGFloat = 4
    for row in taskRows {
      let timeWidth = row.time.stringValue.isEmpty ? 0 : min(80, tasks.bounds.width / 3)
      let width = max(0, tasks.bounds.width - 31 - timeWidth)
      let height = taskRowHeight(row.label, width: width)
      tasks.put(row.icon, 2, y + 2, 14, 14)
      tasks.put(row.label, 24, y, width, height)
      tasks.put(row.time, tasks.bounds.width - timeWidth, y, timeWidth, 20)
      y += height + 4
    }
  }

  func updateTaskTimes() {
    for row in taskRows where row.step.status == "running" && row.step.durationAnchorAt != nil {
      row.time.stringValue = taskTime(row.step)
    }
  }

  func taskHeight(for width: CGFloat) -> CGFloat {
    taskRows.reduce(CGFloat(14)) { height, row in
      let timeWidth = row.time.stringValue.isEmpty ? 0 : min(80, max(0, width - 8) / 3)
      return height + taskRowHeight(row.label, width: max(0, width - 39 - timeWidth)) + 4
    }
  }

  private func taskRow(_ step: PlanStep) -> TaskRow {
    let complete = step.status == "completed"
    let running = step.status == "running"
    let status = NativeStrings.text(complete ? "Done" : running ? "Running" : "Waiting")
    let symbol = complete ? "checkmark" : running ? "circle.inset.filled" : "circle"
    let icon = NSImageView(image: NSImage(systemSymbolName: symbol, accessibilityDescription: nil) ?? NSImage())
    icon.contentTintColor = complete ? style.green : running ? style.accent : style.muted
    icon.setAccessibilityElement(false)
    let label = NSTextField(wrappingLabelWithString: step.text)
    label.font = style.font(-2)
    label.textColor = running ? style.text : style.muted
    label.setAccessibilityLabel(status + ": " + step.text)
    let time = style.label(taskTime(step), -3, style.muted)
    time.alignment = .right
    return TaskRow(step: step, icon: icon, label: label, time: time)
  }

  private func taskRowHeight(_ label: NSTextField, width: CGFloat) -> CGFloat {
    max(20, ceil(label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 300)).height ?? 20))
  }

  private func taskTime(_ step: PlanStep) -> String {
    let duration: Duration
    if let milliseconds = step.durationMs, milliseconds >= 0 {
      duration = .milliseconds(milliseconds)
    } else if step.status == "running", let anchor = PageText.date(step.durationAnchorAt) {
      duration = .seconds(max(0, Date.now.timeIntervalSince(anchor)))
    } else {
      return ""
    }
    return duration.formatted(.units(allowed: [.hours, .minutes, .seconds],
      width: .abbreviated).locale(NativeStrings.locale))
  }
}
