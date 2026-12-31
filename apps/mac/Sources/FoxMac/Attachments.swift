import AppKit
import FoxKit
import UniformTypeIdentifiers

struct AttachmentError: LocalizedError {
  let errorDescription: String?
  init(_ text: String) { errorDescription = text }
}

struct Attachment: Codable, Sendable, Equatable {
  let name: String
  var text = ""
  var bytes: Data?
  var data: Data { bytes ?? Data(text.utf8) }
  var mime: String {
    if let source = CGImageSourceCreateWithData(data as CFData, nil),
      let type = CGImageSourceGetType(source)
    {
      return UTType(type as String)?.preferredMIMEType ?? "application/octet-stream"
    }
    let type = UTType(filenameExtension: (name as NSString).pathExtension)
    return type?.conforms(to: .image) == true
      ? "application/octet-stream" : type?.preferredMIMEType ?? "application/octet-stream"
  }
  static func read(_ urls: [URL], remaining: Int) throws -> [Self] {
    var budget = remaining
    return try urls.map { url in
      let name = url.lastPathComponent
      let access = url.startAccessingSecurityScopedResource()
      defer { if access { url.stopAccessingSecurityScopedResource() } }
      guard url.isFileURL,
        try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
      else { throw AttachmentError(name + " is not a regular file.") }
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }
      let data = try handle.read(upToCount: min(budget, 52_428_800) + 1) ?? Data()
      if data.isEmpty { throw AttachmentError(name + " is empty.") }
      if data.count > 52_428_800 { throw AttachmentError(name + " is larger than 50 MB.") }
      if data.count > budget {
        throw AttachmentError("These files are larger than 80 MB together.")
      }
      budget -= data.count
      return Self(name: url.lastPathComponent, bytes: data)
    }
  }
}

final class PreviewButton: NSButton {
  var external: URL?
  var data: Data?
  var task: Task<Void, Never>?
  deinit { task?.cancel() }
  init(_ name: String, style: Style) {
    super.init(frame: .zero)
    title = name
    toolTip = name
    font = style.font(-2, .medium)
    isBordered = false
    contentTintColor = style.accent
    imagePosition = .imageLeading
    imageScaling = .scaleProportionallyDown
    alignment = .left
    lineBreakMode = .byTruncatingMiddle
    target = self
    action = #selector(preview)
  }
  required init?(coder: NSCoder) { fatalError() }
  func show(_ data: Data) {
    self.data = data
    if let source = CGImageSourceCreateWithData(data as CFData, nil),
      let cg = CGImageSourceCreateThumbnailAtIndex(
        source, 0,
        [
          kCGImageSourceThumbnailMaxPixelSize: 1200,
          kCGImageSourceCreateThumbnailFromImageAlways: true,
          kCGImageSourceCreateThumbnailWithTransform: true,
        ] as CFDictionary)
    {
      image = NSImage(cgImage: cg, size: .zero)
    } else {
      image = NSImage(systemSymbolName: "doc", accessibilityDescription: nil)
      imageScaling = .scaleNone
    }
  }
  @objc func preview() {
    if let url = external {
      external = nil
      title = "Loading…"
      task = Task { [weak self] in
        do {
          let session = URLSession(configuration: .ephemeral)
          defer { session.invalidateAndCancel() }
          let (stream, response) = try await session.bytes(from: url)
          guard response.mimeType?.hasPrefix("image/") == true else {
            throw FoxClientError.invalidFrame
          }
          var data = Data()
          for try await b in stream {
            guard data.count < 10_485_760 else { throw FoxClientError.invalidFrame }
            data.append(b)
          }
          self?.title = "Preview"
          self?.show(data)
        } catch {
          self?.external = url
          self?.title = "Retry image"
        }
      }
      return
    }
    guard let data else { return }
    let pop = NSPopover()
    let vc = NSViewController()
    if let image, CGImageSourceCreateWithData(data as CFData, nil) != nil {
      let v = NSImageView(image: image)
      v.imageScaling = .scaleProportionallyUpOrDown
      vc.view = v
    } else {
      let v = NSTextView.scrollableTextView()
      let text = v.documentView as? NSTextView
      text?.isEditable = false
      text?.string =
        String(data: data.prefix(65536), encoding: .utf8) ?? title + " • " + String(data.count)
        + " bytes"
      vc.view = v
    }
    vc.view.frame.size = NSSize(width: 480, height: 320)
    pop.contentViewController = vc
    pop.behavior = .transient
    pop.show(relativeTo: bounds, of: self, preferredEdge: .maxY)
  }
}

extension Conversation {
  func intake(_ board: NSPasteboard) -> Bool {
    if let urls = board.readObjects(
      forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty
    {
      add(urls)
      return true
    }
    if let bytes = board.data(forType: .png)
      ?? board.data(forType: .tiff).flatMap({
        NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:])
      })
    {
      append([Attachment(name: "Paste.png", bytes: bytes)])
      return true
    }
    return false
  }
  func add(_ urls: [URL]) {
    guard urls.count + draft.files.count <= 100 else {
      report?("Choose up to 100 files.")
      return
    }
    draft.loadingFiles += 1
    refresh()
    Task {
      defer {
        draft.loadingFiles -= 1
        draft.visible?.refresh()
      }
      do {
        let files = try await Task.detached { try Attachment.read(urls, remaining: 83_886_080) }
          .value
        append(files)
      } catch { report?(error.localizedDescription) }
    }
  }
  func append(_ values: [Attachment]) {
    let all = draft.files + values
    guard all.count <= 100, all.reduce(0, { $0 + $1.data.count }) <= 83_886_080,
      values.allSatisfy({ $0.data.count <= 10_485_760 || !$0.mime.hasPrefix("image/") })
    else {
      report?("Limit of 100 files, 10 MB per picture and 80 MB total.")
      return
    }
    draft.files = all
    draft.visible?.refresh()
  }
  func previews() {
    files.isHidden = draft.files.isEmpty
    guard displayed != draft.files else { return }
    displayed = draft.files
    let doc = Surface()
    for (i, file) in displayed.enumerated() {
      let x = CGFloat(i) * 184
      let button = PreviewButton(file.name, style: s)
      button.show(file.data)
      button.paint(s.raised, s.terminal ? 0 : 7)
      doc.put(button, x, 0, 150, 48)
      doc.put(
        s.button("Remove " + file.name, "xmark") { [weak self] in
          guard let self, draft.files.indices.contains(i) else { return }
          draft.files.remove(at: i)
          refresh()
        }, x + 151, 10, 26, 26)
    }
    doc.frame.size = NSSize(width: CGFloat(displayed.count) * 184, height: 48)
    files.documentView = doc
    files.drawsBackground = false
    files.hasHorizontalScroller = true
    files.autohidesScrollers = true
  }
}
