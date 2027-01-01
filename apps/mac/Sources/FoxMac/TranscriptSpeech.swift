import AVFoundation
import AppKit
import FoxKit

@MainActor
final class TranscriptSpeech: NSObject, AVSpeechSynthesizerDelegate {
  private let player = AVSpeechSynthesizer()
  private(set) var message: String?
  private var utterance: AVSpeechUtterance?
  var changed: ((String) -> Void)?
  var paused: Bool { player.isPaused }

  override init() {
    super.init()
    player.delegate = self
  }

  func read(_ id: String, text: String) {
    if message == id && player.isSpeaking {
      if player.isPaused { player.continueSpeaking() } else { player.pauseSpeaking(at: .word) }
      changed?(id)
      return
    }
    stop()
    let speech = AVSpeechUtterance(string: Self.spoken(text))
    utterance = speech
    message = id
    player.speak(speech)
    changed?(id)
  }

  /// The words of an answer without Markdown signs. Code blocks are left out, because nobody can follow them by ear.
  static func spoken(_ text: String) -> String {
    var lines = [String](), code = false
    for line in text.components(separatedBy: "\n") {
      var line = line.trimmingCharacters(in: .whitespaces)
      if line.hasPrefix("```") { code.toggle(); continue }
      if code { continue }
      if line.hasPrefix("|") {
        let cells = line.split(separator: "|").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if cells.allSatisfy({ $0.allSatisfy { "-: ".contains($0) } }) { continue }
        line = cells.joined(separator: ", ")
      }
      line.replace(/^(#{1,6}|>+|[-*+])\s+(\[[ xX]\]\s+)?/, with: "")
      let words = (try? AttributedString(markdown: line, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
        .map { String($0.characters) } ?? line
      lines.append(words)
    }
    return lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
  }

  func stop() {
    let old = message
    message = nil
    utterance = nil
    player.stopSpeaking(at: .immediate)
    if let old { changed?(old) }
  }

  nonisolated func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
  ) {
    let id = ObjectIdentifier(utterance)
    Task { @MainActor [weak self] in
      guard let self, let current = self.utterance, ObjectIdentifier(current) == id else { return }
      let old = message
      message = nil
      self.utterance = nil
      if let old { changed?(old) }
    }
  }
}
