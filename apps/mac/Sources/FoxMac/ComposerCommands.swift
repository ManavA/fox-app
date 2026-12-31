import AppKit
import FoxKit

extension Conversation {
  // MARK: What to write next

  func watchNextPrompt() {
    nextPromptTask?.cancel()
    guard draft.newChat == nil, let source = server as? any ComposerServer else { return }
    nextPromptTask = Task { [weak self, id] in
      do {
        for try await next in source.promptSuggestions(id) {
          guard !Task.isCancelled, let self else { return }
          offer(next)
        }
      } catch {}
    }
  }

  func offer(_ next: PromptSuggestion?) {
    guard nextPrompt != next else { return }
    nextPrompt = next
    refresh()
  }

  var shownNextPrompt: String? {
    guard let nextPrompt, online, !working, draft.text.isEmpty, draft.files.isEmpty, !planWaits,
      !composerRequest.canDecline, !composerRequest.questionActive, draft.newChat == nil,
      transcript.items.last(where: { $0.runID != nil && $0.role == .assistant })?.runID == nextPrompt.runId
    else { return nil }
    return nextPrompt.text
  }

  /// Tab takes the words. Every other key that writes removes them.
  func takeNextPrompt(_ event: NSEvent) -> Bool {
    guard let text = shownNextPrompt, editor.string.isEmpty else { return false }
    switch event.keyCode {
    case 48:
      nextPrompt = nil
      editor.insertText(text, replacementRange: editor.selectedRange())
      return true
    case 53:
      nextPrompt = nil
      refresh()
      return true
    default: return false
    }
  }

  // MARK: One text for several agents

  func loadTeam() async -> [TeamWorker] {
    guard draft.newChat == nil, let source = server as? any ComposerServer else { return [] }
    return (try? await source.teamWorkers(id)) ?? []
  }

  static func teamChoices(_ workers: [TeamWorker], query: String) -> [TeamAddress] {
    guard !workers.isEmpty else { return [] }
    let idle = workers.filter(\.idle)
    var all = [TeamAddress(title: said("Everyone (%1$@)", "\(workers.count)"), workers: workers)]
    if !idle.isEmpty { all.append(.init(title: said("Idle (%1$@)", "\(idle.count)"), workers: idle)) }
    all += workers.map { .init(title: $0.title, workers: [$0]) }
    return query.isEmpty ? all : all.filter { $0.title.localizedStandardContains(query) }
  }

  /// Returns true when the message is for agents of the group instead of this chat.
  func sendToTeam() -> Bool {
    let addresses = editor.teamAddresses
    guard !addresses.isEmpty, let source = server as? any ComposerServer else { return false }
    var known = Set<String>()
    let workers = addresses.flatMap(\.workers).filter { known.insert($0.id).inserted }
    let text = editor.textWithoutTeam.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return true }
    guard draft.files.isEmpty else {
      report?(NativeStrings.text("Files cannot be sent to a group."))
      return true
    }
    let written = draft.text
    draft.sending = true
    refresh()
    Task {
      var missed = [TeamWorker]()
      for worker in workers {
        do { try await source.tellWorker(worker.id, message: text) } catch { missed.append(worker) }
      }
      draft.sending = false
      let sent = "\(workers.count - missed.count)"
      if let view = draft.visible, draft.text == written {
        view.replaceComposerPrompt(missed.isEmpty ? "" : text)
        if !missed.isEmpty {
          view.editor.insertTeam(.init(title: missed.map(\.title).joined(separator: ", "), workers: missed),
            in: NSRange(location: 0, length: 0), style: view.s)
        }
      }
      draft.visible?.refresh()
      report?(missed.isEmpty ? said("Sent to %1$@", sent)
        : said("Sent to %1$@. Not reached: %2$@", sent, missed.map(\.title).joined(separator: ", ")))
    }
    return true
  }

  // MARK: A prompt that repeats

  struct Repeat { let time: RepeatTime; let prompt: String; let project: Project; let usesLast: Bool }

  var mayRepeat: Bool {
    server is any ComposerServer && !isScratchChat && repeatProject != nil && place.permissions.contains("orchestration:operate")
  }
  private var repeatProject: Project? {
    if draft.newChat != nil { return draftProject }
    guard let project = workspace?.shell.chats.first(where: { $0.id == id })?.projectID else { return nil }
    return workspace?.shell.projects.first { $0.id == project }
  }

  static func repeatWords(_ text: String) -> String? {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard text.lowercased().hasPrefix("/schedule") else { return nil }
    let rest = text.dropFirst(9)
    return rest.isEmpty || rest.first?.isWhitespace == true ? String(rest) : nil
  }

  func readRepeat(_ words: String) -> Repeat? {
    guard let read = RepeatTime.read(words), let project = repeatProject else { return nil }
    if !read.rest.isEmpty { return Repeat(time: read.time, prompt: read.rest, project: project, usesLast: false) }
    guard let last = transcript.items.last(where: { $0.role == .user && !$0.text.isEmpty && $0.state != .queued }) else { return nil }
    return Repeat(time: read.time, prompt: last.promptText, project: project, usesLast: true)
  }

  func describe(_ value: Repeat) -> String {
    let when = value.time.words()
    return value.usesLast ? said("Repeats your last message %1$@ in %2$@", when, value.project.name)
      : said("Runs %1$@ in %2$@", when, value.project.name)
  }

  func explainRepeat(_ words: String) {
    guard mayRepeat else {
      suggestions.explain(NativeStrings.text("Tasks can repeat only in a project."))
      return
    }
    suggestions.explain(readRepeat(words).map(describe)
      ?? NativeStrings.text("Say when and what, for example: every weekday 9:00 Check the links"))
  }

  /// Returns true when the text is a schedule. Such a text is never sent as a message.
  func saveRepeat() -> Bool {
    guard let words = Self.repeatWords(draft.text), mayRepeat, let source = server as? any ComposerServer else { return false }
    guard let value = readRepeat(words), let model = draft.selection else { explainRepeat(words); return true }
    let written = draft.text
    let summary = describe(value)
    draft.sending = true
    dismissSuggestions()
    refresh()
    Task {
      do {
        let title = value.prompt.split(whereSeparator: \.isNewline).first.map(String.init) ?? value.prompt
        try await source.saveSchedule(title: String(title.prefix(60)), prompt: value.prompt,
          project: ComputerID.local(value.project.id), model: model, time: value.time)
        draft.sending = false
        if draft.text == written { (draft.visible ?? self).replaceComposerPrompt("") }
        report?(summary)
      } catch {
        draft.sending = false
        report?(said("Not saved: %1$@", error.localizedDescription))
      }
      draft.visible?.refresh()
    }
    return true
  }

  // MARK: A copy of this chat

  var lastAnswer: ChatMessage? {
    transcript.items.last { $0.role == .assistant && $0.runID != nil && !$0.streaming }
  }

  /// Opens a copy of this chat. With a model, the copy goes on with that agent and takes the text along.
  func continueInCopy(with model: FoxModel? = nil) {
    guard online, let run = lastAnswer?.runID, let source = server as? any ComposerServer else { return }
    let target = UUID().uuidString, text = draft.text
    Task {
      do {
        try await source.forkResponse(chat: id, run: run, target: target)
        let copy = ComputerID.join(ComputerID.computer(id), target)
        guard let workspace else { return }
        workspace.open(copy)
        guard let model, let fresh = workspace.focused, fresh.id == copy else { return }
        fresh.draft.selection = model
        if !text.isEmpty {
          fresh.replaceComposerPrompt(text)
          if draft.text == text { replaceComposerPrompt("") }
        }
        fresh.refresh()
      } catch { report?(error.localizedDescription) }
    }
  }
}

extension RepeatTime {
  @MainActor func words(_ calendar: Calendar = .current, locale: Locale = .current) -> String {
    if let everyMs {
      let minutes = everyMs / 60_000
      if minutes % 1440 == 0 { return minutes == 1440 ? NativeStrings.text("every day") : said("every %1$@ days", "\(minutes / 1440)") }
      if minutes % 60 == 0 { return minutes == 60 ? NativeStrings.text("every hour") : said("every %1$@ hours", "\(minutes / 60)") }
      return said("every %1$@ minutes", "\(minutes)")
    }
    let parts = (timeOfDay ?? "").split(separator: ":").compactMap { Int($0) }
    let date = parts.count == 2 ? calendar.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: .now) : nil
    let time = date.map { $0.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: locale)) } ?? timeOfDay ?? ""
    guard let weekdays else { return said("every day at %1$@", time) }
    if weekdays == [1, 2, 3, 4, 5] { return said("weekdays at %1$@", time) }
    let names = weekdays.map { calendar.standaloneWeekdaySymbols[$0] }
    return said("on %1$@ at %2$@", names.formatted(.list(type: .and).locale(locale)), time)
  }
}

struct TeamAddress { let title: String; let workers: [TeamWorker] }

/// The words of an agent whose limit is nearly used, or nil.
@MainActor struct TightLimit {
  let agent: String
  let left: Int
  let resets: Date?

  static func find(_ rows: [UsageBarReading], agent: String) -> Self? {
    guard let row = rows.max(by: { $0.used < $1.used }), row.used >= 80 else { return nil }
    return Self(agent: agent, left: max(0, Int((100 - row.used).rounded())),
      resets: row.resetsAt.flatMap { try? Date($0, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: $0.contains("."))) })
  }

  func words(now: Date = .now) -> String {
    guard let resets, resets > now else { return said("%1$@: %2$@ left", agent, "\(left)%") }
    let time = resets.formatted(Calendar.current.isDate(resets, inSameDayAs: now)
      ? .dateTime.hour().minute() : .dateTime.weekday(.abbreviated).hour().minute())
    return said("%1$@: %2$@ left", agent, "\(left)%") + ", " + said("resets %1$@", time)
  }
}

extension Workspace {
  /// Colours the usage button only when the agent of the open chat is nearly out.
  func showTightLimit(for chat: Conversation) {
    guard (focused ?? primary) === chat, let button = footerButtons.last else { return }
    let known = facts(for: chat.id).providers, providers = known.isEmpty ? chat.catalog : known
    let agent = providers.first { $0.instanceId == chat.draft.selection?.instanceId }
    let tight = agent.flatMap { agent in
      TightLimit.find(UsageBarReading.rows(providers: providers, sources: [], model: chat.draft.selection), agent: agent.title)
    }
    button.contentTintColor = tight == nil ? s.muted : s.amber
    button.toolTip = tight?.words() ?? NativeStrings.text("Usage")
    button.setAccessibilityHelp(tight?.words())
  }
}
