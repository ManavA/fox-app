import AppKit
import FoxKit
import UniformTypeIdentifiers

struct TranscriptFileLink {
  let path: String
  let line: Int?

  init?(_ source: String) {
    guard !source.contains("://"), !source.isEmpty else { return nil }
    let suffix = source.firstMatch(of: /(?::([0-9]+)(?::[0-9]+)?|#L([0-9]+)(?:-L[0-9]+)?)$/)
    self.line = suffix.flatMap { ($0.1 ?? $0.2).flatMap { Int($0) } }
    self.path = suffix.map { String(source[..<$0.range.lowerBound]) } ?? source
  }

  var badge: String {
    switch (path as NSString).pathExtension.lowercased() {
    case "ts", "tsx": "TS"
    case "js", "jsx": "JS"
    case "swift": "SW"
    case "md": "MD"
    case "json": "{}"
    default: "▤"
    }
  }

  var label: String {
    (path as NSString).lastPathComponent + (line.map { " · L\($0)" } ?? "")
  }

  var url: URL? {
    var encoded = URLComponents()
    encoded.scheme = "fox-transcript-file"
    encoded.queryItems = [
      URLQueryItem(name: "path", value: path),
      URLQueryItem(name: "line", value: line.map(String.init)),
    ]
    return encoded.url
  }

  init?(url: URL) {
    guard url.scheme == "fox-transcript-file",
      let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
      let path = query.first(where: { $0.name == "path" })?.value
    else { return nil }
    self.path = path
    line = query.first(where: { $0.name == "line" })?.value.flatMap(Int.init)
  }
}

extension NSAttributedString.Key {
  static let transcriptChip = Self("foxTranscriptChip")
}

extension NSGraphicsContext {
  static func withoutFontSmoothing(_ draw: () -> Void) {
    let context = current?.cgContext
    context?.saveGState()
    context?.setAllowsFontSmoothing(false)
    context?.setShouldSmoothFonts(false)
    draw()
    context?.restoreGState()
  }
}

final class CenteredLines: NSObject, NSLayoutManagerDelegate, Sendable {
  static let shared = CenteredLines()

  func layoutManager(
    _ layoutManager: NSLayoutManager,
    shouldSetLineFragmentRect lineFragmentRect: UnsafeMutablePointer<NSRect>,
    lineFragmentUsedRect: UnsafeMutablePointer<NSRect>,
    baselineOffset: UnsafeMutablePointer<CGFloat>, in textContainer: NSTextContainer,
    forGlyphRange glyphRange: NSRange
  ) -> Bool {
    let index = layoutManager.characterIndexForGlyph(at: glyphRange.location)
    guard let storage = layoutManager.textStorage, index < storage.length,
      let paragraph = storage.attribute(.paragraphStyle, at: index, effectiveRange: nil) as? NSParagraphStyle
    else { return false }
    let range = layoutManager.characterRange(forGlyphRange: glyphRange, actualGlyphRange: nil)
    var natural: CGFloat = 0
    storage.enumerateAttribute(.font, in: range) { font, _, _ in
      if let font = font as? NSFont { natural = max(natural, layoutManager.defaultLineHeight(for: font)) }
    }
    let spare = paragraph.minimumLineHeight - natural
    guard natural > 0, spare > 0 else { return false }
    baselineOffset.pointee -= spare / 2
    return true
  }
}

@MainActor
final class TranscriptLabel: NSTextField {
  override func draw(_ dirtyRect: NSRect) {
    NSGraphicsContext.withoutFontSmoothing { super.draw(dirtyRect) }
  }
}

@MainActor
final class TranscriptText: NSTextView, NSTextViewDelegate {
  var chipRadius = Measures.highlightRadius
  var openFile: ((TranscriptFileLink) -> Void)?
  var openLink: ((ChatLink, Bool) -> Void)?
  var fileActions: ((TranscriptFileLink) -> NSMenu?)?
  var fileDrag: ((TranscriptFileLink) -> FileDrag?)?

  override func mouseDown(with event: NSEvent) {
    if event.clickCount == 1, let file = file(at: event), fileDrag?(file)?.begin(from: self, event: event) == true { return }
    super.mouseDown(with: event)
  }

  override func menu(for event: NSEvent) -> NSMenu? {
    file(at: event).flatMap { fileActions?($0) } ?? super.menu(for: event)
  }

  private func file(at event: NSEvent) -> TranscriptFileLink? {
    let point = convert(event.locationInWindow, from: nil)
    if let layoutManager, let textContainer, let textStorage {
      let origin = textContainerOrigin
      let location = NSPoint(x: point.x - origin.x, y: point.y - origin.y)
      let index = layoutManager.glyphIndex(for: location, in: textContainer)
      if index < layoutManager.numberOfGlyphs,
        layoutManager.boundingRect(forGlyphRange: NSRange(location: index, length: 1),
          in: textContainer).contains(location)
      {
        let character = layoutManager.characterIndexForGlyph(at: index)
        if character < textStorage.length,
          let url = textStorage.attribute(.link, at: character, effectiveRange: nil) as? URL,
          let file = TranscriptFileLink(url: url) { return file }
      }
    }
    return nil
  }

  func bind(_ value: NSAttributedString, width: CGFloat) -> CGFloat {
    guard let container = textContainer, let manager = layoutManager else { return 0 }
    isEditable = false
    isSelectable = true
    drawsBackground = false
    textContainerInset = .zero
    container.lineFragmentPadding = 0
    container.widthTracksTextView = false
    container.containerSize = NSSize(width: max(1, width), height: .greatestFiniteMagnitude)
    linkTextAttributes = [.cursor: NSCursor.pointingHand]
    delegate = self
    manager.delegate = CenteredLines.shared
    let content = NSMutableAttributedString(attributedString: value)
    let all = NSRange(location: 0, length: value.length)
    value.enumerateAttribute(.transcriptChip, in: all) { chip, range, _ in
      guard let chip = chip as? NSColor else { return }
      value.enumerateAttribute(.backgroundColor, in: range) { background, characters, _ in
        if (background as? NSColor) == chip {
          content.removeAttribute(.backgroundColor, range: characters)
        }
      }
    }
    textStorage?.setAttributedString(content)
    manager.ensureLayout(for: container)
    return manager.usedRect(for: container).height
  }

  override func draw(_ dirtyRect: NSRect) {
    NSGraphicsContext.withoutFontSmoothing { super.draw(dirtyRect) }
  }

  override func drawBackground(in rect: NSRect) {
    super.drawBackground(in: rect)
    guard let textStorage, let layoutManager, let textContainer else { return }
    let origin = textContainerOrigin
    let visible = rect.offsetBy(dx: -origin.x, dy: -origin.y)
    let radius = chipRadius
    let glyphs = layoutManager.glyphRange(forBoundingRect: visible, in: textContainer)
    let characters = layoutManager.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
    textStorage.enumerateAttribute(.transcriptChip, in: characters) { value, range, _ in
      guard let color = value as? NSColor else { return }
      let font = textStorage.attribute(.font, at: range.location, effectiveRange: nil) as? NSFont
      guard let font else { return }
      var fullRange = NSRange()
      _ = textStorage.attribute(.transcriptChip, at: range.location, longestEffectiveRange: &fullRange,
        in: NSRange(location: 0, length: textStorage.length))
      let run = layoutManager.glyphRange(forCharacterRange: fullRange, actualCharacterRange: nil)
      let visibleRun = NSIntersectionRange(run, glyphs)
      guard visibleRun.length > 0 else { return }
      layoutManager.enumerateLineFragments(forGlyphRange: visibleRun) {
        fragment, _, _, line, _ in
        let segment = NSIntersectionRange(run, line)
        guard segment.length > 0 else { return }
        let range = layoutManager.characterRange(forGlyphRange: segment, actualGlyphRange: nil)
        let text = (textStorage.string as NSString).substring(with: range)
        guard text.contains(where: { !$0.isWhitespace }) else { return }
        let box = layoutManager.boundingRect(forGlyphRange: segment, in: textContainer)
        let baseline = fragment.minY + layoutManager.location(forGlyphAt: segment.location).y
        let vertical = font.pointSize * Measures.inlineCodeVerticalPadding
        let chip = NSRect(
          x: origin.x + box.minX, y: origin.y + baseline - font.ascender - vertical,
          width: box.width, height: font.ascender - font.descender + 2 * vertical)
        color.setFill()
        NSBezierPath(roundedRect: chip, xRadius: radius, yRadius: radius).fill()
      }
    }
  }

  func textView(_ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
    guard let target = ChatLink(attribute: link) else { return false }
    if let openLink {
      openLink(target, target.opensAlternate(NSApp.currentEvent))
      return true
    }
    if let url = link as? URL, let file = TranscriptFileLink(url: url) {
      openFile?(file)
      return true
    }
    if case .web(let url) = target { NSWorkspace.shared.open(url) }
    return true
  }
}

extension Style {
  var readingMeasure: CGFloat {
    min(column, ceil(85 * ("0" as NSString).size(withAttributes: [.font: font()]).width))
  }
}

@MainActor final class TranscriptCodeWrap {
  var overrides = [String: Bool]()
}

extension Block {
  static func shellCommand(_ language: String, source: String) -> String? {
    guard
      ["sh", "bash", "zsh", "fish", "shell", "powershell", "pwsh"].contains(language.lowercased()),
      !source.unicodeScalars.contains(where: {
        $0.properties.generalCategory == .control || $0.properties.generalCategory == .format
      })
    else { return nil }
    let command = source.trimmingCharacters(in: .whitespaces)
    return command.isEmpty || command.hasSuffix("\\") ? nil : command
  }
}

extension Transcript {
  func runSnippet(_ command: String) {
    guard let chat = conversation, let workspace = chat.workspace,
      let remote = chat.server as? RemoteServer,
      chat.online
    else { return }
    let id = chat.id
    let ref = TerminalRef(chatID: id, terminalID: UUID().uuidString)
    let size = TerminalSize(cols: 90, rows: 28)
    Task { [weak workspace, weak chat] in
      do {
        guard let cwd = await remote.directory(id) else {
          throw FoxClientError.rejected("Folder unavailable")
        }
        try await remote.send(.openTerminal(ref, cwd: cwd, size: size))
        workspace?.showPanel(.terminal(id, ref.terminalID))
        try await remote.terminal(ref, size: size).write(Data((command + "\r").utf8))
      } catch { chat?.report?(error.localizedDescription) }
    }
  }
}

extension Style {
  enum PatchSide { case before, after }

  func isPatch(_ source: String) -> Bool {
    source.hasPrefix("diff --git ") || source.hasPrefix("@@ ") || source.contains("\n@@ ")
      || source.hasPrefix("+") || source.hasPrefix("-")
  }

  func transcriptPatch(_ source: String, limit: Int = 240, numberedSide: PatchSide? = nil) -> NSAttributedString {
    let result = NSMutableAttributedString()
    var old = 1
    var new = 1
    var inHunk = false
    for line in source.components(separatedBy: "\n").prefix(limit) {
      if line.hasPrefix("diff --git ") { inHunk = false }
      if let hunk = line.firstMatch(of: /^@@ -([0-9]+)(?:,[0-9]+)? \+([0-9]+)(?:,[0-9]+)? @@/) {
        inHunk = true
        old = Int(hunk.1) ?? 1
        new = Int(hunk.2) ?? 1
        continue
      }
      if !inHunk, line.hasPrefix("--- ") || line.hasPrefix("+++ ") { continue }
      if line.isEmpty {
        if numberedSide != nil { result.append(NSAttributedString(string: "\n", attributes: [.font: font(-2, mono: true)])) }
        continue
      }
      guard let prefix = line.first, " +-".contains(prefix) else { continue }
      let added = line.hasPrefix("+")
      let removed = line.hasPrefix("-")
      let number = numberedSide == .after || (numberedSide == nil && added) ? new : old
      if !added { old += 1 }
      if !removed { new += 1 }
      let tint = added ? codeAdded : removed ? codeRemoved : code["foreground"] ?? text
      let value = String(format: "%4d  ", number) + String(line.dropFirst()) + "\n"
      result.append(
        NSAttributedString(
          string: value,
          attributes: [
            .font: font(-2, mono: true),
            .foregroundColor: tint,
            .backgroundColor: added || removed
              ? panel.mixed(toward: tint, amount: dark ? 0.16 : 0.12) : panel,
          ]))
    }
    return result
  }
}


extension TranscriptFileLink {
  func workspaceRelative(to root: String?) -> String {
    if let root, path.hasPrefix(root + "/") { return String(path.dropFirst(root.count + 1)) }
    return path
  }
}

extension Workspace {
  func transcriptFileMenu(
    _ file: TranscriptFileLink, root: String?, changed: Bool, write: @escaping @MainActor (NSPasteboardItem) -> Bool = MessageRow.writeClipboard
  ) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let path = file.workspaceRelative(to: root)
    let absolute = file.path.hasPrefix("/") ? file.path : root.map { $0 + "/" + path }
    let local = here.destination?.local == true
    let fileName = (path as NSString).lastPathComponent
    let fileType = UTType(filenameExtension: (fileName as NSString).pathExtension)
    let insideWorkspace = !path.hasPrefix("/") && !path.split(separator: "/").contains("..")
    let canFetchFile = canReadWorkspaceFiles && insideWorkspace && contextChat != nil && fileType != nil
    if canFetchFile, fileType?.conforms(to: .image) == true || fileType?.conforms(to: .movie) == true
      || fileType?.conforms(to: .audio) == true || fileType?.conforms(to: .pdf) == true {
      menu.chatAction("Preview media") { [weak self] in self?.inspectFiles(path: path, line: file.line) }
    }
    if canReadWorkspaceFiles && changed {
      menu.chatAction("Open diff") { [weak self] in
        self?.inspectChanges()
        self?.inspector?.selectedPath = path
      }
    }
    if canReadWorkspaceFiles, let root, let reader = server as? any ProjectFilesReader,
      insideWorkspace
    {
      menu.chatAction("Open in editor") { [weak self] in
        Task { [weak self] in
          do { try await reader.openProjectFile(cwd: root, path: path, line: file.line) }
          catch { self?.report(error.localizedDescription) }
        }
      }
    }
    if canReadWorkspaceFiles, local, let absolute {
      menu.chatAction("Reveal in Finder") {
        NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: absolute)])
      }
    }
    if canFetchFile, let reader = server as? any ProjectReader, let thread = contextChat?.id, let fileType {
      let resource = ["_tag": "workspace-file", "threadId": thread, "path": path]
      menu.chatAction("Download") { [weak self] in
        guard let self, let window else { return }
        let panel = NSSavePanel()
        panel.appearance = appearance
        panel.nameFieldStringValue = fileName
        panel.beginSheetModal(for: window) { [weak self] result in
          guard result == .OK, let url = panel.url else { return }
          Task { [weak self] in
            do {
              let data = try await reader.asset(resource)
              try data.write(to: url, options: .atomic)
            } catch { self?.report(error.localizedDescription) }
          }
        }
      }
      menu.chatAction("Copy file") { [weak self] in
        Task { [weak self] in
          do {
            let data = try await reader.asset(resource)
            let item = NSPasteboardItem()
            item.setData(data, forType: NSPasteboard.PasteboardType(fileType.identifier))
            if fileType.conforms(to: .text), let text = String(data: data, encoding: .utf8) {
              item.setString(text, forType: .string)
            }
            if !write(item) { self?.report("Could not copy this file.") }
          } catch { self?.report(error.localizedDescription) }
        }
      }
    }
    func copy(_ title: String, _ value: String) {
      menu.chatAction(title) {
        let item = NSPasteboardItem()
        item.setString(value, forType: .string)
        _ = write(item)
      }
    }
    let position = file.line.map { ":\($0)" } ?? ""
    if !path.hasPrefix("/") { copy("Copy relative path", path + position) }
    copy("Copy full path", (absolute ?? file.path) + position)
    return menu
  }
}
