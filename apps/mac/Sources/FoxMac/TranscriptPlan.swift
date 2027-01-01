import AppKit
import FoxKit
import UniformTypeIdentifiers

extension ChatMessage {
  var planMarkdown: String {
    let prefix = "## Proposed plan\n\n"
    return text.hasPrefix(prefix) ? String(text.dropFirst(prefix.count)) : text
  }
}

enum TranscriptPlan {
  static func path(_ value: String) -> String? {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    let parts = trimmed.split(separator: "/", omittingEmptySubsequences: false)
    guard !trimmed.isEmpty, trimmed.utf8.count <= 4096, !trimmed.hasPrefix("~"),
      !trimmed.contains("\\"), !trimmed.contains(":"),
      trimmed.unicodeScalars.allSatisfy({ !CharacterSet.controlCharacters.contains($0) }),
      parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." })
    else { return nil }
    return trimmed
  }
}

extension MessageRow {
  func planCard(
    _ item: ChatMessage, width: CGFloat, style s: Style, open: Bool,
    toggle: @escaping () -> Void
  ) -> Surface {
    let card = Surface()
    card.paintChrome(s.panel, radius: s.corner(Measures.cardRadius), edge: s.windowLine)
    let heading = s.button(
      open ? "Collapse plan" : "Expand plan",
      open ? "chevron.down" : "chevron.right", toggle)
    heading.imagePosition = .imageTrailing
    heading.title = "Plan"
    heading.alignment = .left
    let markdown = item.planMarkdown, menu = planMenu(item)
    let actions = s.button("Plan actions", "ellipsis") {}
    actions.run = { [weak actions] in
      guard let actions else { return }
      menu.popUp(positioning: nil, at: NSPoint(x: 0, y: actions.bounds.maxY), in: actions)
    }
    card.put(heading, 12, 8, max(1, width - 62), 28)
    card.put(actions, width - 36, 8, 26, 28)
    var height: CGFloat = 44
    if open {
      var content = item
      content.text = markdown
      let blocks = renderBlocks(content, s, max(1, width - 28))
      card.put(blocks, 14, 46, width - 28, blocks.frame.height)
      height = 56 + blocks.frame.height
    }
    card.frame.size = NSSize(width: width, height: height)
    return card
  }

  func planMenu(_ item: ChatMessage) -> NSMenu {
    let menu = NSMenu(), markdown = item.planMarkdown
    menu.chatAction("Copy to clipboard") {
      Handover.board.clearContents()
      Handover.board.setString(markdown, forType: .string)
    }
    menu.chatAction("Download as markdown") { [weak self] in self?.downloadPlan(markdown) }
    menu.chatAction("Save to workspace…", enabled: savePlan != nil && savePlanBlock == nil && !item.streaming) {
      [weak self] in
      self?.showPlanPath(markdown)
    }
    if let savePlanBlock {
      menu.items.last?.subtitle(savePlanBlock)
      menu.items.last?.toolTip = savePlanBlock
    }
    return menu
  }

  private func downloadPlan(_ markdown: String) {
    guard let window else { return }
    let panel = NSSavePanel()
    panel.appearance = effectiveAppearance
    panel.nameFieldStringValue = "plan.md"
    if let type = UTType(filenameExtension: "md") { panel.allowedContentTypes = [type] }
    Handover.place(panel, window) { url in
      do { try markdown.write(to: url, atomically: true, encoding: .utf8) } catch {
        window.presentError(error)
      }
    }
  }

  private func showPlanPath(_ markdown: String) {
    guard let window, let savePlan else { return }
    let form = SettingsForm(window.dialogStyle, title: "Save plan to workspace")
    form.note("Enter a relative path in this chat’s workspace. Saving replaces a file at that path.")
    let path = form.field("Workspace path", value: "plan.md")
    form.present(on: window) {
      guard let value = TranscriptPlan.path(path.stringValue) else { return "Enter a workspace-relative file path" }
      savePlan(value, markdown)
      return nil
    }
  }
}
