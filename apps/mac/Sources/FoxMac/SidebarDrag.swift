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
    NSRect(x: point.x - min(max(6, point.x - 8), picture.size.width - 6), y: point.y - 13 + CGFloat(index) * 28, width: picture.size.width, height: picture.size.height)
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

  func tableView(_ tableView: NSTableView, draggingSession session: NSDraggingSession,
    endedAt screenPoint: NSPoint, operation: NSDragOperation
  ) {
    (tableView.window?.contentView as? Workspace)?.rowDragEnded(session.draggingPasteboard, at: screenPoint, operation)
  }
}

extension Style {
  /// The name that follows the pointer, drawn as for a dragged tab.
  func dragPicture(_ name: String, symbol: String? = nil, note: String? = nil) -> NSImage {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byTruncatingTail
    let words = NSMutableAttributedString(string: name, attributes: [
      .font: font(-2, .medium), .foregroundColor: note == nil ? text : muted, .paragraphStyle: paragraph,
    ])
    let icon = symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }?
      .withSymbolConfiguration(.init(pointSize: 12, weight: .regular)
        .applying(.init(paletteColors: [note == nil ? text : muted])))
    let lead: CGFloat = icon == nil ? 10 : 30
    let reason = note.map { NSAttributedString(string: $0, attributes: [
      .font: font(-2), .foregroundColor: red, .paragraphStyle: paragraph,
    ]) }
    let nameWidth = name.isEmpty ? 0 : min(152, ceil(words.size().width))
    let reasonWidth = reason.map { ceil($0.size().width) + (name.isEmpty ? 0 : 10) } ?? 0
    let size = NSSize(width: max(70, nameWidth + reasonWidth + lead + 14), height: 26)
    let radius = corner(6), fill = panel, edge = line
    return NSImage(size: size, flipped: true) { rect in
      let shape = NSBezierPath(roundedRect: rect.insetBy(dx: 0.5, dy: 0.5), xRadius: radius, yRadius: radius)
      fill.setFill()
      shape.fill()
      edge.setStroke()
      shape.stroke()
      let height = ceil(words.size().height)
      let y = floor((rect.height - height) / 2)
      if let icon {
        icon.draw(in: NSRect(x: 10, y: floor((rect.height - icon.size.height) / 2), width: icon.size.width, height: icon.size.height))
      }
      words.draw(with: NSRect(x: lead, y: y, width: nameWidth + 1, height: height),
        options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
      reason?.draw(with: NSRect(x: rect.width - reasonWidth - 9 + (name.isEmpty ? 0 : 5), y: y, width: reasonWidth + 5, height: height),
        options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
      return true
    }
  }
}
