#if !FOX_STORE
  import AppKit
  import FoxKit
  @preconcurrency import AVFoundation
  @preconcurrency import Speech

  @MainActor final class ComposerDictation {
    private let audio = AVAudioEngine()
    private var recognition: SFSpeechRecognitionTask?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var authorization: Task<Void, Never>?
    private var timer: Task<Void, Never>?
    private var captureID: UUID?
    private var stopping = false
    private var heardSpeech = false
    private(set) var feedback: String?
    private(set) var nearEnd = false
    var level: ((Float) -> Void)?
    var completed: (() -> Void)?
    static let longest = 300, warning = 60
    var status: String? { Self.status(saving: stopping, feedback: nearEnd && !stopping ? NativeStrings.text("One minute left") : feedback) }
    static func status(saving: Bool, feedback: String?) -> String? { saving ? "Saving…" : feedback }
    static func completionNotice(heardSpeech: Bool) -> String? { heardSpeech ? nil : "No speech heard" }
    var active: Bool { captureID != nil }
    var changed: (() -> Void)?
    var result: ((String) -> Void)?
    var report: ((String) -> Void)?

    func start() {
      guard !active, Bundle.main.object(forInfoDictionaryKey: "NSSpeechRecognitionUsageDescription") != nil,
        Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") != nil else { return }
      guard let recognizer = SFSpeechRecognizer(), recognizer.isAvailable,
        recognizer.supportsOnDeviceRecognition
      else { report?("On-device dictation is unavailable for the current language."); return }
      let id = UUID()
      feedback = nil
      heardSpeech = false
      nearEnd = false
      captureID = id
      changed?()
      authorization = Task { [weak self] in
        let speech: SFSpeechRecognizerAuthorizationStatus = await withCheckedContinuation { reply in
          SFSpeechRecognizer.requestAuthorization { reply.resume(returning: $0) }
        }
        guard let self, !Task.isCancelled, captureID == id else { return }
        guard speech == .authorized else { fail("Allow Speech Recognition in System Settings to dictate."); return }
        let microphone = await AVCaptureDevice.requestAccess(for: .audio)
        guard !Task.isCancelled, captureID == id else { return }
        guard microphone else { fail("Allow Microphone in System Settings to dictate."); return }
        begin(recognizer, id: id)
      }
    }

    private func begin(_ recognizer: SFSpeechRecognizer, id: UUID) {
      let input = audio.inputNode
      let format = input.outputFormat(forBus: 0)
      guard format.sampleRate > 0, format.channelCount > 0 else { fail("No microphone input is available."); return }
      let request = SFSpeechAudioBufferRecognitionRequest()
      request.requiresOnDeviceRecognition = true
      request.shouldReportPartialResults = true
      self.request = request
      input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
        request.append(buffer)
        let level = Self.loudness(buffer)
        Task { @MainActor [weak self] in if self?.captureID == id { self?.level?(level) } }
      }
      do { try audio.start() }
      catch { fail("Fox couldn’t start the microphone."); return }
      recognition = recognizer.recognitionTask(with: request) { [weak self] match, error in
        let text = match?.bestTranscription.formattedString
        let finished = match?.isFinal == true
        let failure = error != nil
        Task { @MainActor [weak self] in
          guard let self, captureID == id else { return }
          if let text, !text.isEmpty {
            heardSpeech = true
            result?(text)
          }
          if finished { finish() }
          else if failure {
            if stopping || !heardSpeech { finish() } else { fail("Dictation ended. Try again from the composer.") }
          }
        }
      }
      timer = Task { [weak self] in
        try? await Task.sleep(for: .seconds(Self.longest - Self.warning))
        guard !Task.isCancelled else { return }
        self?.nearEnd = true
        self?.changed?()
        try? await Task.sleep(for: .seconds(Self.warning))
        guard !Task.isCancelled else { return }
        self?.stop()
      }
    }

    func stop() {
      guard let request, !stopping else { cancel(); return }
      stopping = true
      audio.stop()
      audio.inputNode.removeTap(onBus: 0)
      request.endAudio()
      changed?()
      timer?.cancel()
      timer = Task { [weak self] in
        try? await Task.sleep(for: .seconds(3))
        guard !Task.isCancelled else { return }
        self?.finish()
      }
    }

    func finish() {
      feedback = Self.completionNotice(heardSpeech: heardSpeech)
      cancel()
      completed?()
    }

    nonisolated static func loudness(_ buffer: AVAudioPCMBuffer) -> Float {
      guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
      let count = Int(buffer.frameLength)
      let sum = (0..<count).reduce(Float(0)) { $0 + samples[$1] * samples[$1] }
      return min(1, (sum / Float(count)).squareRoot() * 8)
    }

    func cancel() {
      guard active else { return }
      if request != nil && !stopping {
        audio.stop()
        audio.inputNode.removeTap(onBus: 0)
      }
      captureID = nil
      stopping = false
      nearEnd = false
      request = nil
      authorization?.cancel()
      authorization = nil
      recognition?.cancel()
      recognition = nil
      timer?.cancel()
      timer = nil
      changed?()
    }

    private func fail(_ message: String) {
      cancel()
      report?(message)
    }
  }

  extension Conversation {
    func refreshVoiceDownloads() {
      guard let remote = server as? RemoteServer else { return }
      Task {
        let models = try? await remote.settingsVoiceModels()
        let download = models?.models.first { ["downloading", "verifying"].contains($0.state) }
        pendingVoiceDownload = download?.id
        refresh()
      }
    }

    func cancelComposerVoiceDownload() {
      guard let remote = server as? RemoteServer else { return }
      Task {
        do {
          try await cancelVoiceDownloadWith { id in
            _ = try await remote.settingsVoiceModels(action: .cancel, id: id)
          }
        } catch { report?("Could not cancel the voice download.") }
      }
    }

    func cancelVoiceDownloadWith(_ cancel: (String) async throws -> Void) async throws {
      guard let id = pendingVoiceDownload else { return }
      try await cancel(id)
      if pendingVoiceDownload == id { pendingVoiceDownload = nil }
      refresh()
    }

    func toggleDictation() {
      if speech.active { speech.stop(); return }
      voicePlace = VoicePlace(range: editor.selectedRange())
      sendAfterSpeech = nil
      speech.result = { [weak self] text in self?.placeSpeech(text) }
      speech.level = { [weak self] level in
        guard let self else { return }
        microphone.paint(s.accent.withAlphaComponent(0.08 + 0.34 * CGFloat(level)), s.corner(Measures.composerMicrophoneWidth / 2))
      }
      speech.completed = { [weak self] in
        let send = self?.sendAfterSpeech
        self?.sendAfterSpeech = nil
        send?()
      }
      speech.report = { [weak self] message in self?.report?(message) }
      speech.changed = { [weak self] in
        guard let self else { return }
        if !speech.active {
          voicePlace = nil
          microphone.paint(.clear, s.corner(Measures.composerMicrophoneWidth / 2))
        }
        refresh()
      }
      speech.start()
      refreshVoiceDownloads()
    }

    /// Escape takes back what this recording wrote. Words that the person typed stay.
    func discardDictation() {
      sendAfterSpeech = nil
      let place = voicePlace
      speech.cancel()
      voicePlace = nil
      guard let place, let original = place.original, let storage = editor.textStorage,
        NSMaxRange(place.range) <= storage.length else { return }
      storage.replaceCharacters(in: place.range, with: original)
      editor.setSelectedRange(NSRange(location: place.range.location, length: original.length))
      textDidChange(Notification(name: NSText.didChangeNotification))
    }

    /// Writes the words at their own place, so that typing elsewhere goes on.
    func placeSpeech(_ text: String) {
      guard !draft.sending, let storage = editor.textStorage, var place = voicePlace,
        NSMaxRange(place.range) <= storage.length else { return }
      let words = place.words(text, in: storage.string)
      var caret = editor.selectedRange()
      let follows = NSLocationInRange(caret.location, place.range) || caret.location == NSMaxRange(place.range)
      let old = place.range
      if place.original == nil { place.original = storage.attributedSubstring(from: old) }
      editor.undoManager?.disableUndoRegistration()
      storage.replaceCharacters(in: old, with: NSAttributedString(string: words, attributes: editor.typingAttributes))
      editor.undoManager?.enableUndoRegistration()
      place.range.length = (words as NSString).length
      voicePlace = place
      if follows { caret = NSRange(location: NSMaxRange(place.range), length: 0) }
      else if caret.location > old.location { caret.location += place.range.length - old.length }
      editor.setSelectedRange(caret)
      textDidChange(Notification(name: NSText.didChangeNotification))
    }
  }

  /// Where dictated words go. The place moves when text before it changes.
  struct VoicePlace {
    var range: NSRange
    var original: NSAttributedString?
    private var heard = 0
    private var settled = 0

    init(range: NSRange) { self.range = range }

    mutating func edit(_ change: NSRange, length: Int) {
      let delta = length - change.length
      if NSMaxRange(change) <= range.location, range.length == 0 || change.location < range.location {
        range.location += delta
      } else if change.location < NSMaxRange(range) {
        settled = heard
        range = NSRange(location: change.location + length, length: 0)
      }
    }

    /// The words that still belong here. Words that the person changed stay as they are.
    mutating func words(_ text: String, in value: String) -> String {
      let all = text.split(whereSeparator: \.isWhitespace)
      heard = all.count
      let words = all.dropFirst(settled).joined(separator: " ")
      guard !words.isEmpty else { return "" }
      let buffer = value as NSString
      let before = buffer.substring(to: range.location).last
      let after = buffer.substring(from: NSMaxRange(range)).first
      return (before.map { !$0.isWhitespace } == true ? " " : "") + words
        + (after.map { !$0.isWhitespace && !$0.isPunctuation } == true ? " " : "")
    }
  }
#endif
