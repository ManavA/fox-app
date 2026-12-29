import AppKit
import FoxKit
import UniformTypeIdentifiers

struct Attachment: Sendable, Equatable {
  let name: String
  let text: String

  static func read(_ urls: [URL], remaining: Int) throws -> [Self] {
    var bytes = remaining
    return try urls.map { url in
      let name = url.lastPathComponent
      guard url.isFileURL, !name.hasPrefix("."),
        ["txt", "md", "swift", "ts", "tsx", "js", "css", "rs", "py", "go", "csv", "html"].contains(
          url.pathExtension.lowercased()),
        try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
      else { throw CocoaError(.fileReadUnsupportedScheme) }
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }
      let data = try handle.read(upToCount: bytes + 1) ?? Data()
      guard data.count <= bytes, let text = String(data: data, encoding: .utf8),
        !text.contains("\0")
      else { throw CocoaError(.fileReadInapplicableStringEncoding) }
      bytes -= data.count
      return Self(name: name, text: text)
    }
  }
}

@MainActor final class Draft {
  var text = ""
  var files = [Attachment]()
  var answers = [String: String]()
  var agent: String
  var model: String
  var sending = false
  init(_ p: Preferences) {
    agent = p.agent
    model = p.model
  }
}

final class Editor: NSTextView {
  var submit: (() -> Void)?
  var sendReturn = true
  override func keyDown(with event: NSEvent) {
    if [36, 76].contains(event.keyCode), !hasMarkedText() {
      if event.modifierFlags.contains(.command)
        || (sendReturn && event.modifierFlags.intersection([.shift, .option, .control]).isEmpty)
      {
        submit?()
        return
      }
      insertNewline(nil)
      return
    }
    super.keyDown(with: event)
  }
}

final class Conversation: Surface, NSTextViewDelegate {
  let id: String
  let draft: Draft
  let transcript: Transcript
  let composer = Surface()
  let editor = Editor()
  let scroll = NSScrollView()
  let hint: NSTextField
  let attach, send, stop, files: ActionButton
  let agent, model: Choice
  let s: Style
  let server: any FoxServer
  var stream: Task<Void, Never>?
  var report: ((String) -> Void)?
  var working = false {
    didSet {
      stop.isHidden = !working
      needsLayout = true
    }
  }
  static let agents = ["Codex", "Claude Code", "OpenCode"]
  static func models(_ name: String) -> [String] {
    switch name {
    case "Codex": ["GPT-6.2", "GPT-6.2-Sol"]
    case "Claude Code": ["Sonnet", "Haiku"]
    default: ["Default"]
    }
  }
  init(_ id: String, _ draft: Draft, _ p: Preferences, _ server: any FoxServer, live: Bool) {
    self.id = id
    self.draft = draft
    self.server = server
    let s = Style(p)
    self.s = s
    transcript = Transcript(s)
    hint = s.label(s.terminal ? "> Ask Fox…" : "Message Fox…", 0, s.muted)
    attach = s.button("Attach files", "paperclip") {}
    files = s.button("Attachments") {}
    send = s.button("Send", "arrow.up") {}
    stop = s.button("Stop", "stop.fill") {}
    agent = Choice("Agent · preview only", Self.agents, draft.agent) { _ in }
    model = Choice("Model · preview only", Self.models(draft.agent), draft.model) {
      draft.model = $0
    }
    super.init(frame: .zero)
    paint(s.canvas)
    transcript.answers = draft.answers
    transcript.answer = { [weak self] key, value in self?.answer(key, value) }
    composer.paint(s.panel, s.terminal ? 0 : 14, s.line.withAlphaComponent(0.6))
    editor.isRichText = false
    editor.drawsBackground = false
    editor.font = s.font()
    editor.textColor = s.text
    editor.insertionPointColor = s.accent
    editor.allowsUndo = true
    editor.isVerticallyResizable = true
    editor.autoresizingMask = [.width]
    editor.textContainer?.widthTracksTextView = true
    editor.string = draft.text
    editor.delegate = self
    editor.sendReturn = p.sendReturn
    editor.setAccessibilityLabel("Message Fox")
    scroll.drawsBackground = false
    scroll.documentView = editor
    hint.isHidden = !draft.text.isEmpty
    editor.submit = { [weak self] in self?.submit() }
    attach.run = { [weak self] in self?.pick() }
    files.run = { [weak self] in self?.clearFiles() }
    send.run = { [weak self] in self?.submit() }
    stop.run = { [weak self] in self?.stopRun() }
    stop.contentTintColor = s.red
    stop.isHidden = true
    agent.choose = { [weak self] value in
      draft.agent = value
      let choices = Self.models(value)
      draft.model = choices[0]
      self?.model.removeAllItems()
      self?.model.addItems(withTitles: choices)
    }
    for choice in [agent, model] {
      choice.font = s.font(-2)
      choice.isBordered = false
      choice.contentTintColor = s.text
    }
    refresh()
    if live {
      stream = Task { [weak self] in
        do {
          for try await change in server.chat(id) {
            if Task.isCancelled { return }
            self?.transcript.accept(change)
          }
        } catch { if !Task.isCancelled { self?.report?(error.localizedDescription) } }
      }
    }
  }
  required init?(coder: NSCoder) { fatalError() }
  deinit { stream?.cancel() }
  func textDidChange(_ notification: Notification) {
    draft.text = editor.string
    refresh()
  }
  func refresh() {
    hint.isHidden = !draft.text.isEmpty
    send.isEnabled =
      !draft.sending
      && (!draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || !draft.files.isEmpty)
    send.paint(send.isEnabled ? s.accent : s.raised, s.terminal ? 0 : 15)
    send.contentTintColor = send.isEnabled ? s.canvas : s.muted
    files.title = "×  " + draft.files.map(\.name).joined(separator: "  ·  ")
    files.lineBreakMode = .byTruncatingTail
    files.alignment = .left
    files.toolTip = "Remove all attached text files"
    files.isHidden = draft.files.isEmpty
    needsLayout = true
  }
  func pick() {
    guard let window else { return }
    let picker = NSOpenPanel()
    picker.allowsMultipleSelection = true
    picker.allowedContentTypes = [.plainText, .sourceCode, .commaSeparatedText, .html]
    picker.message =
      "Include the contents of UTF-8 text or source files in your message (128 KB total)."
    picker.beginSheetModal(for: window) { [weak self] result in
      guard let self, result == .OK else { return }
      let urls = picker.urls
      let previous = draft.files
      let remaining = 131072 - previous.reduce(0) { $0 + $1.text.utf8.count }
      Task {
        do {
          let values = try await Task.detached(priority: .userInitiated) {
            try Attachment.read(urls, remaining: remaining)
          }.value
          guard draft.files == previous else { return }
          draft.files += values
          refresh()
        } catch { report?("Choose UTF-8 text or source files under 128 KB total.") }
      }
    }
  }
  func clearFiles() {
    draft.files = []
    refresh()
  }
  func stopRun() {
    Task { do { try await server.send(.stop(id)) } catch { report?(error.localizedDescription) } }
  }
  func answer(_ key: String, _ value: String) {
    guard draft.answers[key] == nil else { return }
    draft.answers[key] = value
    transcript.answered(key, value)
    Task {
      do { try await server.send(.answer(id, requestID: key, answers: [key: value])) } catch {
        draft.answers[key] = nil
        transcript.answered(key, nil)
        report?(error.localizedDescription)
      }
    }
  }
  func submit() {
    guard send.isEnabled else { return }
    let text = draft.text
    let urls = draft.files
    let payload = ([text] + urls.map { "File: " + $0.name + "\n" + $0.text }).joined(
      separator: "\n")
    draft.sending = true
    refresh()
    Task {
      defer {
        draft.sending = false
        refresh()
      }
      do {
        try await server.send(.message(id, text: payload))
        if draft.text == text && draft.files == urls {
          draft.text = ""
          draft.files = []
          editor.string = ""
          editor.undoManager?.removeAllActions(withTarget: editor)
        }
      } catch { report?(error.localizedDescription) }
    }
  }
  override func layout() {
    super.layout()
    let w = min(780, bounds.width - 32)
    let h: CGFloat = (draft.files.isEmpty ? 0 : 28) + (bounds.height < 355 ? 84 : 110)
    let base = bounds.height - h - 14
    put(transcript, 0, 0, bounds.width, base - 6)
    put(composer, floor((bounds.width - w) / 2), base, w, h)
    composer.put(files, 12, 5, w - 24, 24)
    let top: CGFloat = draft.files.isEmpty ? 12 : 36
    composer.put(hint, 13, top, w - 26, s.size + 6)
    composer.put(scroll, 10, top, w - 20, h - top - 41)
    let y = h - 38
    composer.put(attach, 8, y, 28, 28)
    let available = w - (working ? 120 : 88)
    let a = min(124, floor(available * 0.45))
    composer.put(agent, 39, y, a, 28)
    composer.put(model, 39 + a, y, min(156, available - a), 28)
    composer.put(stop, w - 72, y, 28, 28)
    composer.put(send, w - 39, y - 1, 30, 30)
  }
}
