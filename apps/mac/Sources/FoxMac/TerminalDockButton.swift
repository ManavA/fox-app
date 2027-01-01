import AppKit
import FoxKit

class TerminalDockButton: ActionButton {
  var drop: ((NSPoint) -> Void)?
  var source: (() -> DragSource?)?
  var reorders: ((NSPoint) -> Bool)?
  var rename: (() -> Void)?
  var contextMenu: (() -> NSMenu?)?
  var middleClick: (() -> Void)?

  override func menu(for event: NSEvent) -> NSMenu? {
    contextMenu?() ?? super.menu(for: event)
  }

  override func otherMouseUp(with event: NSEvent) {
    if event.buttonNumber == 2, let middleClick { middleClick() }
    else { super.otherMouseUp(with: event) }
  }

  override func mouseDown(with event: NSEvent) {
    if event.clickCount == 2, let rename { rename(); return }
    guard let window, drop != nil || source != nil, isEnabled else { super.mouseDown(with: event); return }
    highlight(true)
    defer { highlight(false) }
    let start = event.locationInWindow
    var moved = false
    let workspace = window.contentView as? Workspace
    while let next = window.nextEvent(matching: [.leftMouseDragged, .leftMouseUp, .keyDown],
      until: .distantFuture, inMode: .eventTracking, dequeue: true)
    {
      if next.type == .keyDown {
        guard next.keyCode == 53 else { continue }
        workspace?.cancelDrag()
        return
      }
      let point = next.locationInWindow
      if !moved, hypot(point.x - start.x, point.y - start.y) >= 5, let source = source?() {
        workspace?.beginDrag(source, at: start)
      }
      moved = moved || hypot(point.x - start.x, point.y - start.y) >= 5
      if next.type == .leftMouseUp {
        if moved, let workspace, workspace.dragSession != nil {
          if reorders?(point) == true { workspace.cancelDrag() } else { workspace.endDrag(at: point) }
        } else if moved { drop?(point) }
        else if bounds.contains(convert(point, from: nil)) { invoke() }
        return
      }
      if moved { workspace?.trackDrag(at: point) }
    }
  }
}

extension Workspace {
  func renameDockTerminal(_ pane: Pane, name: String) {
    guard let ref = pane.terminalRef, allowsWorkspaceOperation("terminal:operate", for: ref.chatID) else { return }
    let name = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(64))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    dispatch(.renameTerminal(ref, name: name.isEmpty ? nil : name), for: ref.chatID)
  }

  func showTerminalProgramInTitle(_ pane: Pane) -> Bool {
    let info = terminals.first { $0.ref == pane.terminalRef }
    return pane.terminalRef?.agent != nil || info?.programName != nil
      || info?.programStatus != nil || info?.notice != nil
  }

  func terminalIndicator(_ pane: Pane) -> (image: NSImage?, suffix: String, attention: String?) {
    let info = terminals.first { $0.ref == pane.terminalRef }
    let program = info?.programName?.lowercased() ?? pane.terminalRef?.agent?.rawValue
    let key: String? = switch program {
    case "codex": "openai"
    case "claude", "claudeagent": "claudeAgent"
    case "gemini", "grok", "deepseek", "muse": program
    default: nil
    }
    let attention: String? = switch info?.programStatus?.state ?? info?.notice?.kind {
    case "blocked": info?.programStatus?.message ?? "Needs attention"
    case "error": info?.programStatus?.message ?? "Terminal error"
    case "done": info?.notice?.title ?? "New result"
    case "bell", "message": info?.notice?.title ?? "Needs attention"
    default: nil
    }
    let symbol = attention == nil ? "terminal" : "exclamationmark.circle"
    let image = key.map { s.providerIcon(driver: $0, name: $0) }
      ?? NSImage(systemSymbolName: symbol, accessibilityDescription: attention)?
        .withSymbolConfiguration(.init(pointSize: 12, weight: .regular))
    var suffix = attention != nil && key != nil ? " ⚠" : ""
    if info?.programStatus?.state == "working", let progress = info?.programStatus?.progress {
      suffix += "  \(progress)%"
    }
    return (image, suffix, attention)
  }
}


final class TerminalDockTitle: MaskingLabel {
  var rename: (() -> Void)?
  var hoverChanged: ((Bool) -> Void)?

  override func mouseDown(with event: NSEvent) {
    if event.clickCount == 2, let rename { rename() }
    else { super.mouseDown(with: event) }
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    addTrackingArea(NSTrackingArea(rect: bounds.insetBy(dx: -30, dy: -4),
      options: [.activeInKeyWindow, .mouseEnteredAndExited], owner: self))
  }

  override func mouseEntered(with event: NSEvent) { hoverChanged?(true) }
  override func mouseExited(with event: NSEvent) { hoverChanged?(false) }
}
