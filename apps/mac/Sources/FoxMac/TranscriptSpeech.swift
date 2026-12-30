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
    let speech = AVSpeechUtterance(string: text)
    utterance = speech
    message = id
    player.speak(speech)
    changed?(id)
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
