import AppKit
import FoxKit
import Quartz

/// Shows a document, a sound or a film in the system's own view. A file of another computer is fetched first.
@MainActor final class FileViewer: Surface {
  /// Endings that stay text although the system knows a film or a sound by them.
  static let kinds: Set<String> = ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "pages", "numbers", "key", "rtf",
    "rtfd", "odt", "ods", "odp", "epub", "mp4", "m4v", "mov", "mp3", "m4a", "aac", "aif", "aiff", "wav", "flac", "caf",
    "usdz", "ttf", "otf", "psd", "ai", "eps", "ics", "vcf"]
  static func shows(_ path: String) -> Bool { kinds.contains((path as NSString).pathExtension.lowercased()) }

  private var style: Style
  private(set) var preview: QLPreviewView?
  private let words: NSTextField
  private let cancel: SoftButton
  private(set) var fetch: Task<Void, Never>?
  private var folder: URL?
  private(set) var shown: URL?

  init(_ style: Style) {
    self.style = style
    words = style.label("", -2, style.muted)
    cancel = SoftButton(NativeStrings.text("Cancel"), .second, style: style, height: 28) {}
    super.init(frame: .zero)
    words.alignment = .center
    subviews = [words, cancel]
    cancel.run = { [weak self] in self?.stop() }
  }

  required init?(coder: NSCoder) { fatalError() }
  isolated deinit { clear() }

  func apply(_ style: Style) {
    self.style = style
    words.font = style.font(-2)
    words.textColor = style.muted
  }

  func open(_ path: String, cwd: String, chat: String, local: Bool, from remote: any ProjectFilesReader) {
    clear()
    #if !FOX_STORE
      if local {
        let url = URL(filePath: cwd, directoryHint: .isDirectory).appending(path: path)
        if FileManager.default.isReadableFile(atPath: url.path) { show(url, path) } else {
          say(NativeStrings.text("This file is no longer in the folder."))
        }
        return
      }
    #endif
    say(NativeStrings.text("Loading…"), stops: true)
    let tell: @Sendable (FileFetchProgress) -> Void = { [weak self] step in
      guard let self else { return }
      Task { @MainActor in self.tell(step) }
    }
    fetch = Task { [weak self] in
      let folder = FileManager.default.temporaryDirectory.appending(path: "fox-preview-" + UUID().uuidString)
      let file = folder.appending(path: (path as NSString).lastPathComponent)
      do {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try await remote.fetchFile(path, cwd: cwd, chat: chat, to: file, progress: tell)
        try Task.checkCancellation()
        guard let self else { return try FileManager.default.removeItem(at: folder) }
        fetch = nil
        self.folder = folder
        show(file, path)
      } catch {
        try? FileManager.default.removeItem(at: folder)
        guard let self, !Task.isCancelled else { return }
        fetch = nil
        say(error.localizedDescription)
      }
    }
  }

  private func tell(_ step: FileFetchProgress) {
    guard fetch != nil else { return }
    func size(_ value: Int64) -> String { ByteCountFormatter.string(fromByteCount: value, countStyle: .file) }
    say(step.size.map { "\(size(step.loaded)) / \(size($0))" } ?? size(step.loaded), stops: true)
  }

  func stop() {
    fetch?.cancel()
    fetch = nil
    say(NativeStrings.text("Not loaded"))
  }

  private func say(_ text: String, stops: Bool = false) {
    words.stringValue = text
    words.isHidden = false
    cancel.isHidden = !stops
    needsLayout = true
  }

  private func show(_ url: URL, _ path: String) {
    guard let view = QLPreviewView(frame: bounds, style: .normal) else { return }
    view.shouldCloseWithWindow = false
    view.autostarts = false
    view.previewItem = url as NSURL
    view.setAccessibilityLabel(path)
    addSubview(view)
    preview = view
    shown = url
    words.isHidden = true
    cancel.isHidden = true
    needsLayout = true
  }

  func clear() {
    fetch?.cancel()
    fetch = nil
    preview?.close()
    preview?.removeFromSuperview()
    preview = nil
    shown = nil
    if let folder { try? FileManager.default.removeItem(at: folder) }
    folder = nil
  }

  override func layout() {
    super.layout()
    preview?.frame = bounds
    let middle = floor(bounds.height / 2)
    put(words, 12, middle - 24, bounds.width - 24, 20)
    let wide = cancel.intrinsicContentSize.width
    put(cancel, floor((bounds.width - wide) / 2), middle + 4, wide, 28)
  }
}
