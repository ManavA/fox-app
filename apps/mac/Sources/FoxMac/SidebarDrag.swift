import AppKit
import FoxKit

extension SourceList {
  static let projectType = NSPasteboard.PasteboardType("com.foxapp.palette-project")

  /// A row for the list itself, and for the panes: the chat type of the palette or `projectType`.
  func dragItem(_ row: Int) -> NSPasteboardItem? {
    guard entries.indices.contains(row) else { return nil }
    let entry = entries[row]
    let item = NSPasteboardItem()
    if let chat = entry.chat {
      item.setString("chat:" + chat.id, forType: Self.dragType)
      item.setString(chat.id, forType: PaletteBackdrop.chatType)
    } else if let project = entry.project {
      item.setString("project:" + project.id, forType: Self.dragType)
      item.setString(project.id, forType: Self.projectType)
    } else {
      return nil
    }
    return item
  }

  func dragProject(_ id: String, with event: NSEvent) {
    guard let row = entries.firstIndex(where: { $0.project?.id == id }), let writer = dragItem(row) else { return }
    let item = NSDraggingItem(pasteboardWriter: writer)
    let picture = s.dragPicture(entries[row].name)
    item.setDraggingFrame(Self.pictureFrame(picture, at: table.convert(event.locationInWindow, from: nil)), contents: picture)
    table.beginDraggingSession(with: [item], event: event, source: table)
  }

  static func pictureFrame(_ picture: NSImage, at point: NSPoint, index: Int = 0) -> NSRect {
    NSRect(x: point.x + 12, y: point.y + 13 + CGFloat(index) * 28, width: picture.size.width, height: picture.size.height)
  }

  func tableView(_ tableView: NSTableView, draggingSession session: NSDraggingSession,
    willBeginAt screenPoint: NSPoint, forRowIndexes rows: IndexSet
  ) {
    guard let window = tableView.window else { return }
    let point = tableView.convert(window.convertPoint(fromScreen: screenPoint), from: nil)
    let names = rows.filter(entries.indices.contains).map { entries[$0].name }
    session.enumerateDraggingItems(options: [], for: tableView, classes: [NSPasteboardItem.self], searchOptions: [:]) {
      [s] item, index, _ in
      guard names.indices.contains(index) else { return }
      let picture = s.dragPicture(names[index])
      item.setDraggingFrame(Self.pictureFrame(picture, at: point, index: index), contents: picture)
    }
  }
}

extension Style {
  /// The name that follows the pointer, drawn as for a dragged tab.
  func dragPicture(_ name: String) -> NSImage {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byTruncatingTail
    let words = NSAttributedString(string: name, attributes: [
      .font: font(-2, .medium), .foregroundColor: text, .paragraphStyle: paragraph,
    ])
    let size = NSSize(width: min(176, max(70, ceil(words.size().width) + 24)), height: 26)
    let radius = corner(6), fill = panel, edge = line
    return NSImage(size: size, flipped: true) { rect in
      let shape = NSBezierPath(roundedRect: rect.insetBy(dx: 0.5, dy: 0.5), xRadius: radius, yRadius: radius)
      fill.setFill()
      shape.fill()
      edge.setStroke()
      shape.stroke()
      let height = ceil(words.size().height)
      words.draw(with: NSRect(x: 10, y: floor((rect.height - height) / 2), width: rect.width - 20, height: height),
        options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
      return true
    }
  }
}
