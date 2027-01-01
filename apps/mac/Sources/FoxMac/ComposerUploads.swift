import AppKit
import FoxKit

struct RunningUpload {
  let file: Attachment
  let task: Task<FoxKit.Attachment, Error>
}

extension Draft {
  /// The server removes files of unsent messages after a day.
  static let uploadLife: TimeInterval = 20 * 3600

  func isUploading(_ file: Attachment) -> Bool { runningUploads.contains { $0.file == file } }

  func currentUpload(_ index: Int, now: Date = .now) -> FoxKit.Attachment? {
    guard let done = uploadedFiles[index] else { return nil }
    if let date = uploadDates[done.id], now.timeIntervalSince(date) > Self.uploadLife { return nil }
    return done
  }

  func dropUploads() {
    runningUploads.forEach { $0.task.cancel() }
    runningUploads = []
    uploadedFiles.removeAll()
    failedUploads.removeAll()
    uploadDates.removeAll()
  }
}

extension Conversation {
  /// Files travel while the person writes, so that sending waits only for the rest.
  func startUploads() {
    startUploads(of: draft)
    if fileDraft !== draft { startUploads(of: fileDraft) }
  }

  func startUploads(of target: Draft) {
    guard mayReply, online, let remote = server as? any TeamServer else { return }
    for (index, file) in target.files.enumerated()
    where file.terminalContext == nil && file.legacyFile == nil && target.currentUpload(index) == nil
      && target.failedUploads[index] == nil && !target.isUploading(file) {
      let task = Task { try await remote.upload(name: file.name, mime: file.mime, data: file.data) }
      target.runningUploads.append(.init(file: file, task: task))
      Task { [draft] in
        let result = await task.result
        guard target.isUploading(file) else { return }
        target.runningUploads.removeAll { $0.file == file }
        for index in target.files.indices where target.files[index] == file {
          switch result {
          case .success(let done):
            target.uploadedFiles[index] = done
            target.uploadDates[done.id] = .now
            target.failedUploads[index] = nil
          case .failure(let error):
            if draft.visible?.online == true { target.failedUploads[index] = error.localizedDescription }
          }
        }
        draft.visible?.refresh()
      }
    }
  }

  static let longPaste = 32 * 1024

  /// A long text becomes a file of the message. Undo brings the text back.
  func pasteLong(_ text: String) -> Bool {
    guard text.utf8.count >= Self.longPaste, text.utf8.count <= 10_485_760 else { return false }
    let lines = text.split(separator: "\n", omittingEmptySubsequences: false).count
    let file = Attachment(name: "Pasted text.txt", text: text, pastedLines: lines)
    guard append([file]) else { return false }
    editor.edits.registerUndo(withTarget: self) { chat in
      MainActor.assumeIsolated {
        chat.draft.remove([file])
        chat.editor.insertText(text, replacementRange: chat.editor.selectedRange())
        chat.refresh()
      }
    }
    return true
  }
}

/// A copied passage can bring a picture of itself. A person who copies words wants the words.
enum PastedKind {
  case files, words, pictureAndWords

  @MainActor init(_ board: NSPasteboard) {
    let text = (board.string(forType: .string) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let html = board.string(forType: .html)?.localizedCaseInsensitiveContains("<img") == true
    let isFile = board.canReadObject(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])
    let isAddress = URL(string: text)?.scheme != nil && !text.contains(where: \.isWhitespace)
    self = isFile || text.isEmpty || html && isAddress ? .files : html ? .pictureAndWords : .words
  }
}

extension Attachment {
  @MainActor var title: String {
    guard let pastedLines else { return name }
    return pastedLines == 1 ? NativeStrings.text("Pasted text") : said("Pasted text, %1$@ lines", pastedLines.formatted())
  }
}

/// A thin line that moves while a file travels.
final class UploadLine: Surface {
  private let bar = CALayer()

  init(_ color: NSColor) {
    super.init(frame: .zero)
    wantsLayer = true
    layer?.masksToBounds = true
    bar.backgroundColor = color.cgColor
    layer?.addSublayer(bar)
    setAccessibilityElement(true)
    setAccessibilityRole(.progressIndicator)
    setAccessibilityLabel(NativeStrings.text("Uploading"))
  }
  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    bar.removeAllAnimations()
    guard Motion.runs(in: self) else { bar.frame = bounds; return }
    bar.frame = NSRect(x: 0, y: 0, width: bounds.width * 0.4, height: bounds.height)
    let move = CABasicAnimation(keyPath: "position.x")
    move.fromValue = -bar.frame.width / 2
    move.toValue = bounds.width + bar.frame.width / 2
    move.duration = 1.1
    move.repeatCount = .infinity
    bar.add(move, forKey: "travel")
  }
}
