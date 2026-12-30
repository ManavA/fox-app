import AppKit
import FoxKit
import UniformTypeIdentifiers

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

  func scaledImage(maximum: Int = 2000) -> Self {
    guard let bytes, let source = CGImageSourceCreateWithData(bytes as CFData, nil),
      CGImageSourceGetCount(source) == 1,
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = properties[kCGImagePropertyPixelWidth] as? Int,
      let height = properties[kCGImagePropertyPixelHeight] as? Int,
      max(width, height) > maximum,
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceThumbnailMaxPixelSize: maximum,
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
      ] as CFDictionary) else { return self }
    let resized = NSMutableData()
    guard let writer = CGImageDestinationCreateWithData(resized, UTType.png.identifier as CFString, 1, nil)
    else { return self }
    CGImageDestinationAddImage(writer, image, nil)
    guard CGImageDestinationFinalize(writer) else { return self }
    let label = (name as NSString).deletingPathExtension + ".png"
    return Self(name: label, bytes: resized as Data)
  }
  static func read(_ urls: [URL], remaining: Int) throws -> [Self] {
    var budget = remaining
    return try urls.map { url in
      let access = url.startAccessingSecurityScopedResource()
      defer { if access { url.stopAccessingSecurityScopedResource() } }
      guard url.isFileURL,
        try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
      else { throw CocoaError(.fileReadUnknown) }
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }
      let data = try handle.read(upToCount: min(budget, 52_428_800) + 1) ?? Data()
      guard !data.isEmpty, data.count <= min(budget, 52_428_800) else {
        throw CocoaError(.fileReadTooLarge)
      }
      budget -= data.count
      return Self(name: url.lastPathComponent, bytes: data)
    }
  }
}

final class PreviewButton: NSButton {
  private var popover: NSPopover?
  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    popover?.appearance = effectiveAppearance
  }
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
    pop.appearance = effectiveAppearance
    popover = pop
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
        let resize = resizeImageAttachments
        let files = try await Task.detached {
          let files = try Attachment.read(urls, remaining: 83_886_080)
          return resize ? files.map { $0.scaledImage() } : files
        }.value
        appendPrepared(files)
      } catch { report?("Choose nonempty files up to 50 MB each and 80 MB total.") }
    }
  }
  func append(_ values: [Attachment]) {
    appendPrepared(resizeImageAttachments ? values.map { $0.scaledImage() } : values)
  }

  private func appendPrepared(_ values: [Attachment]) {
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
      button.paint(s.raised, 7)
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
