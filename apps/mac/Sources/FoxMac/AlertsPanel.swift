import AppKit
import FoxKit

@MainActor
final class AlertsPanel: NSPanel {
  private weak var app: Application?
  private var selected: String?
  private var preview: [ChatMessage] = []
  private var previewTask: Task<Void, Never>?

  init(app: Application) {
    self.app = app
    super.init(contentRect: NSRect(x: 0, y: 0, width: 390, height: 430),
      styleMask: [.titled, .closable, .utilityWindow, .nonactivatingPanel],
      backing: .buffered, defer: false)
    title = "Alerts"
    isReleasedWhenClosed = false
    isFloatingPanel = true
    hidesOnDeactivate = false
  }

  func refresh() {
    guard let app else { return }
    let workspace = app.workspace
    let style = workspace.s
    appearance = style.appearance
    let view = Surface()
    view.paint(style.canvas)
    let width = contentView?.bounds.width ?? 390
    let height = contentView?.bounds.height ?? 430
    let list = SettingsRows(style)
    let chats = workspace.shell.chats.filter { chat in
      chat.archivedAt == nil && !(workspace.p.mutedChats ?? []).contains(chat.id)
        && (chat.needsYou || chat.status == .done || chat.belongsToWorkingShelf)
    }.sorted { $0.updatedAt > $1.updatedAt }
    if chats.isEmpty {
      list.section("", framed: false)
      list.text("No agent updates")
    } else {
      for (title, filter): (String, (Chat) -> Bool) in [
        ("Needs you", { $0.needsYou }), ("New results", { $0.status == .done && !$0.belongsToWorkingShelf }),
        ("Working", { $0.belongsToWorkingShelf }),
      ] {
        let group = chats.filter(filter)
        if !group.isEmpty { list.section(title) }
        for chat in group {
          let action = list.action("Show", for: chat.title) { [weak self] in self?.select(chat.id) }
          list.item(chat.title,
            [app.workspace.markStyle(for: chat.id)?.name, chat.pendingSummary].compactMap { $0 }.joined(separator: " · "), controls: [action])
        }
      }
    }
    let hasSelection = chats.contains { $0.id == selected }
    view.put(list, 10, 8, width - 20, hasSelection ? height * 0.42 : height - 16)
    if hasSelection, let selected {
      let body = SettingsRows(style)
      body.section("Agent update")
      if preview.isEmpty { body.text("No agent updates") }
      for update in preview.suffix(6) {
        body.item(update.text, multilineTitle: true)
      }
      let open = style.button("Open chat", "arrow.up.right") { [weak self, weak app] in
        self?.orderOut(nil)
        app?.attention.open(selected)
      }
      view.put(body, 10, height * 0.42 + 12, width - 20, height * 0.58 - 56)
      view.put(open, 14, height - 38, 110, 28)
    }
    contentView = view
  }

  private func select(_ id: String) {
    guard let server = app?.workspace.server else { return }
    previewTask?.cancel()
    selected = id
    preview = []
    refresh()
    previewTask = Task { [weak self] in
      do {
        for try await update in server.chat(id) {
          guard let self, selected == id, !Task.isCancelled else { return }
          if case .snapshot(let messages) = update {
            preview = messages.filter { $0.role == .assistant || $0.role == .question }
            refresh()
            return
          }
        }
      } catch {}
    }
  }

  override func cancelOperation(_ sender: Any?) { orderOut(nil) }
}
