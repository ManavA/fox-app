import AppKit
import FoxKit

/// Says above the list which work the last restart cut off, until the person decides.
final class InterruptedNotice: Surface {
  static let height: CGFloat = 66
  let label: NSTextField
  private(set) var continueAll: SoftButton
  private(set) var choose: SoftButton
  private let actions: (continueAll: () -> Void, choose: () -> Void)

  init(_ s: Style, continueAll: @escaping () -> Void, choose: @escaping () -> Void) {
    actions = (continueAll, choose)
    label = s.label("", -1, s.sidebarText, .medium)
    self.continueAll = SoftButton("", style: s, height: 24, action: continueAll)
    self.choose = SoftButton("", style: s, height: 24, action: choose)
    super.init(frame: .zero)
    setAccessibilityRole(.group)
    apply(s)
  }
  required init?(coder: NSCoder) { fatalError() }

  func apply(_ s: Style) {
    paint(s.softFill, s.corner(10))
    label.font = s.font(-1, .medium)
    label.textColor = s.sidebarText
    continueAll = SoftButton(NativeStrings.text("Continue all"), .second, style: s, height: 24, action: actions.continueAll)
    choose = SoftButton(NativeStrings.text("Choose"), .plain, style: s, height: 24, action: actions.choose)
    subviews = [label, continueAll, choose]
    needsLayout = true
  }

  func show(_ items: [InterruptedWork]) {
    let chats = items.filter { $0.kind == .chat }.count
    label.stringValue = chats == items.count
      ? NativeStrings.counted(chats, one: "1 chat was interrupted", many: "{count} chats were interrupted")
      : chats == 0
        ? NativeStrings.counted(items.count, one: "1 terminal was interrupted", many: "{count} terminals were interrupted")
        : NativeStrings.counted(items.count, one: "", many: "{count} chats and terminals were interrupted")
    label.toolTip = items.map(\.title).joined(separator: "\n")
    setAccessibilityLabel(label.stringValue)
  }

  override func layout() {
    super.layout()
    put(label, 10, 8, bounds.width - 20, ceil(label.fittingSize.height))
    put(continueAll, 8, 34, continueAll.intrinsicContentSize.width, 24)
    put(choose, continueAll.frame.maxX + 4, 34, choose.intrinsicContentSize.width, 24)
  }
}

extension Workspace {
  /// Asks each connected computer once, and again after it was away.
  func askForInterruptedWork() {
    guard live, owner?.root.workspace === self || owner == nil else { return }
    for place in places {
      let key = place.id ?? ""
      guard place.facts.connected else {
        askedForInterrupted.remove(key)
        interrupted.removeAll { (ComputerID.computer($0.threadId) ?? "") == key }
        continue
      }
      guard place.facts.permissions.contains("environment:maintain"),
        let server = interruptedServer(for: place.id), askedForInterrupted.insert(key).inserted else { continue }
      Task { [weak self] in
        guard let found = try? await server.interruptedWork() else { return }
        self?.receiveInterrupted(found, from: place)
      }
    }
  }

  func interruptedServer(for computer: String?) -> (any InterruptedWorkServer)? {
    interruptedServer ?? server(for: ComputerID.join(computer, "chat")) as? any InterruptedWorkServer
  }

  func receiveInterrupted(_ items: [InterruptedWork], from place: Place) {
    let key = place.id ?? ""
    let allowed = items.filter {
      place.facts.permissions.contains($0.kind == .chat ? "orchestration:operate" : "terminal:operate")
    }
    interrupted = interrupted.filter { (ComputerID.computer($0.threadId) ?? "") != key } + allowed
  }

  @discardableResult
  func finishInterrupted(_ items: [InterruptedWork], continuing: Bool) -> Task<Void, Never> {
    let ids = Set(items.map(\.id))
    interrupted.removeAll { ids.contains($0.id) }
    return Task { [weak self] in
      var failed = [InterruptedWork](), reason = ""
      for item in items {
        guard let self, let server = interruptedServer(for: ComputerID.computer(item.threadId)) else { return }
        do {
          if continuing { try await server.continueWork(item) }
          try await server.resolveWork(item)
        } catch {
          failed.append(item)
          reason = error.localizedDescription
        }
      }
      guard let self, !failed.isEmpty else { return }
      interrupted = failed + interrupted
      report(NativeStrings.text(continuing ? "Some work could not continue." : "Some work could not be dismissed.")
        + " " + reason)
    }
  }

  func chooseInterrupted() {
    guard let window, window.attachedSheet == nil, !interrupted.isEmpty else { return }
    interruptedChooser().present(on: window)
  }

  func interruptedChooser() -> GeneralDialog {
    let items = interrupted
    let dialog = GeneralDialog(s)
    dialog.note("Continue work", heading: true)
    if items.contains(where: { $0.kind == .terminal }) {
      dialog.note("Terminals open a new shell. Run the earlier command from the terminal.")
    }
    var chosen = Set(items.map(\.id))
    var actions = [ActionButton]()
    for item in items {
      let detail = item.kind == .chat ? NativeStrings.text("Chat") : item.command ?? NativeStrings.text("Terminal")
      _ = dialog.option(item.title, detail: detail, on: true) { on in
        if on { chosen.insert(item.id) } else { chosen.remove(item.id) }
        actions.forEach { $0.isEnabled = !chosen.isEmpty }
      }
    }
    dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }.keyEquivalent = "\u{1b}"
    for (title, continuing) in [("Dismiss selected", false), ("Continue selected", true)] {
      let button = dialog.button(title, primary: continuing, footer: true) { [weak self, weak dialog] in
        dialog?.close()
        self?.finishInterrupted(items.filter { chosen.contains($0.id) }, continuing: continuing)
      }
      if continuing { button.keyEquivalent = "\r" }
      actions.append(button)
    }
    dialog.layout()
    return dialog
  }
}
