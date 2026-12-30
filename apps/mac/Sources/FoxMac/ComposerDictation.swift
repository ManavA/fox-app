#if !FOX_STORE
  import AppKit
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
    var active: Bool { captureID != nil }
    var changed: (() -> Void)?
    var result: ((String) -> Void)?
    var report: ((String) -> Void)?

    nonisolated static func inserting(_ text: String, in value: String, at range: NSRange) -> String {
      let buffer = value as NSString
      guard range.location >= 0, range.length >= 0, NSMaxRange(range) <= buffer.length else { return value }
      let prefix = buffer.substring(to: range.location)
      let suffix = buffer.substring(from: NSMaxRange(range))
      let start = prefix.last.map { !$0.isWhitespace } == true ? " " : ""
      let end = suffix.first.map { !$0.isWhitespace && !$0.isPunctuation } == true ? " " : ""
      return prefix + start + text + end + suffix
    }

    func start() {
      guard !active, Bundle.main.object(forInfoDictionaryKey: "NSSpeechRecognitionUsageDescription") != nil,
        Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") != nil else { return }
      guard let recognizer = SFSpeechRecognizer(), recognizer.isAvailable,
        recognizer.supportsOnDeviceRecognition
      else { report?("On-device dictation is unavailable for the current language."); return }
      let id = UUID()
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
      input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
      do { try audio.start() }
      catch { fail("Fox couldn’t start the microphone."); return }
      recognition = recognizer.recognitionTask(with: request) { [weak self] match, error in
        let text = match?.bestTranscription.formattedString
        let finished = match?.isFinal == true
        let failure = error != nil
        Task { @MainActor [weak self] in
          guard let self, captureID == id else { return }
          if let text, !text.isEmpty { result?(text) }
          if finished { cancel() }
          else if failure {
            if stopping { cancel() } else { fail("Dictation ended. Try again from the composer.") }
          }
        }
      }
      timer = Task { [weak self] in
        try? await Task.sleep(for: .seconds(60))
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
      timer?.cancel()
      timer = Task { [weak self] in
        try? await Task.sleep(for: .seconds(3))
        guard !Task.isCancelled else { return }
        self?.cancel()
      }
    }

    func cancel() {
      guard active else { return }
      if request != nil && !stopping {
        audio.stop()
        audio.inputNode.removeTap(onBus: 0)
      }
      captureID = nil
      stopping = false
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
    func toggleDictation() {
      if speech.active { speech.stop(); return }
      let base = editor.string
      let range = editor.selectedRange()
      var last = base
      speech.result = { [weak self] text in
        guard let self, editor.string == last, !draft.sending else { return }
        last = ComposerDictation.inserting(text, in: base, at: range)
        editor.string = last
        editor.setSelectedRange(NSRange(location: (last as NSString).length, length: 0))
        textDidChange(Notification(name: NSText.didChangeNotification))
      }
      speech.report = { [weak self] message in self?.report?(message) }
      speech.changed = { [weak self] in self?.refresh() }
      speech.start()
    }
  }
#endif
