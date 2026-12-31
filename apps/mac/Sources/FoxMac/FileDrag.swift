import AppKit
import FoxKit
import UniformTypeIdentifiers

/// A file that is fetched only when it is dropped.
@MainActor final class FileDrag: NSObject, NSDraggingSource {
  let name: String
  let load: @Sendable () async throws -> Data

  init(_ name: String, load: @escaping @Sendable () async throws -> Data) {
    self.name = (name as NSString).lastPathComponent
    self.load = load
  }

  func provider() -> NSFilePromiseProvider {
    let type = UTType(filenameExtension: (name as NSString).pathExtension) ?? .data
    let writer = FileDragWriter(name, load)
    let provider = NSFilePromiseProvider(fileType: type.identifier, delegate: writer)
    provider.userInfo = writer
    return provider
  }

  /// Returns false when the press was a click.
  func begin(from view: NSView, event: NSEvent) -> Bool {
    let start = event.locationInWindow
    while let next = view.window?.nextEvent(matching: [.leftMouseDragged, .leftMouseUp], until: .distantFuture,
      inMode: .eventTracking, dequeue: false) {
      if next.type == .leftMouseUp { return false }
      _ = view.window?.nextEvent(matching: .leftMouseDragged)
      let point = next.locationInWindow
      guard hypot(point.x - start.x, point.y - start.y) > 4 else { continue }
      let item = NSDraggingItem(pasteboardWriter: provider())
      let icon = NSWorkspace.shared.icon(for: UTType(filenameExtension: (name as NSString).pathExtension) ?? .data)
      let place = view.convert(point, from: nil)
      item.setDraggingFrame(NSRect(x: place.x - 16, y: place.y - 16, width: 32, height: 32), contents: icon)
      view.beginDraggingSession(with: [item], event: next, source: self)
      return true
    }
    return false
  }

  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext)
    -> NSDragOperation { .copy }
}

final class FileDragWriter: NSObject, NSFilePromiseProviderDelegate, @unchecked Sendable {
  private let name: String
  private let load: @Sendable () async throws -> Data
  private let queue = OperationQueue()

  init(_ name: String, _ load: @escaping @Sendable () async throws -> Data) {
    self.name = name
    self.load = load
  }

  func filePromiseProvider(_ provider: NSFilePromiseProvider, fileNameForType type: String) -> String { name }
  func operationQueue(for provider: NSFilePromiseProvider) -> OperationQueue { queue }

  func filePromiseProvider(_ provider: NSFilePromiseProvider, writePromiseTo url: URL,
    completionHandler: @escaping @Sendable ((any Error)?) -> Void) {
    Task { [load] in
      do {
        try await load().write(to: url, options: .atomic)
        completionHandler(nil)
      } catch { completionHandler(error) }
    }
  }
}

extension MessageRow {
  func fileDrag(_ file: FoxKit.Attachment) -> FileDrag? {
    guard let remote else { return nil }
    return FileDrag(file.name) { try await remote.asset(["_tag": "attachment", "attachmentId": file.id]) }
  }

  func fileDrag(path: String) -> FileDrag? {
    guard let remote, let thread else { return nil }
    return FileDrag(path) { try await remote.asset(["_tag": "workspace-file", "threadId": thread, "path": path]) }
  }
}
