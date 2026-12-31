import Foundation

/// What the agent expects the person to write next.
package struct PromptSuggestion: Decodable, Sendable, Equatable {
  package let runId, text: String
  package init(runId: String, text: String) {
    self.runId = runId
    self.text = text
  }
}

package struct TeamWorker: Sendable, Equatable {
  package let id, title, state: String
  package init(id: String, title: String, state: String) {
    self.id = id
    self.title = title
    self.state = state
  }
  package var idle: Bool { !["queued", "working", "stopped"].contains(state) }
}

/// When a task from the message box repeats.
package struct RepeatTime: Encodable, Sendable, Equatable {
  package var type = "fixed_time"
  package var timeOfDay: String?
  package var weekdays: [Int]?
  package var everyMs: Int?

  package init(at time: String, weekdays: [Int]?) {
    timeOfDay = time
    self.weekdays = weekdays
  }
  package init(minutes: Int) {
    type = "interval"
    everyMs = minutes * 60_000
  }

  /// Reads "every weekday 9:00", "monday and friday at 14:30" or "every 2 hours", and returns the words that follow.
  package static func read(_ text: String, calendar: Calendar = .current) -> (time: Self, rest: String)? {
    var words = Substring(text).drop(while: \.isWhitespace)
    func next() -> String {
      String(words.prefix { !$0.isWhitespace }).lowercased().trimmingCharacters(in: .punctuationCharacters)
    }
    func skip() { words = words.drop { !$0.isWhitespace }.drop(while: \.isWhitespace) }
    if next() == "every" { skip() }
    if next() == "hour" { skip(); return (.init(minutes: 60), String(words)) }
    if let amount = Int(next()), (1..<10_000).contains(amount) {
      let before = words
      skip()
      let units = ["minute": 1, "minutes": 1, "min": 1, "hour": 60, "hours": 60, "h": 60, "days": 1440]
      if let unit = units[next()] {
        skip()
        return (.init(minutes: amount * unit), String(words))
      }
      words = before
    }
    var days = Set<Int>()
    var every = false
    let sets: [String: Set<Int>] = ["weekday": [1, 2, 3, 4, 5], "weekdays": [1, 2, 3, 4, 5], "weekend": [0, 6], "weekends": [0, 6]]
    var english = Calendar(identifier: .gregorian)
    english.locale = Locale(identifier: "en_US")
    let names = [english.weekdaySymbols, english.shortWeekdaySymbols, calendar.weekdaySymbols, calendar.standaloneWeekdaySymbols]
    while !words.isEmpty {
      let word = next()
      let day = names.lazy.compactMap { list in
        list.firstIndex { $0.lowercased() == word || $0.lowercased() + "s" == word }
      }.first
      if ["day", "daily"].contains(word) { every = true }
      else if let found = sets[word] { days.formUnion(found) }
      else if let day { days.insert(day) }
      else if !["and", "on", "at"].contains(word) { break }
      skip()
    }
    guard let match = words.prefixMatch(of: /(\d{1,2})(?::(\d{2}))?\s*([aApP][mM])?(?=\s|$|[,.])[,.]?/),
      match.output.2 != nil || match.output.3 != nil, var hour = Int(match.output.1) else { return nil }
    let minute = match.output.2.flatMap { Int($0) } ?? 0
    if let half = match.output.3?.lowercased() {
      guard (1...12).contains(hour) else { return nil }
      hour = hour % 12 + (half == "pm" ? 12 : 0)
    }
    guard hour < 24, minute < 60 else { return nil }
    let time = String(format: "%02d:%02d", hour, minute)
    let rest = words[match.range.upperBound...].drop(while: \.isWhitespace)
    return (.init(at: time, weekdays: every || days.isEmpty || days.count == 7 ? nil : days.sorted()), String(rest))
  }
}

package protocol ComposerServer: Sendable {
  func promptSuggestions(_ chat: String) -> AsyncThrowingStream<PromptSuggestion?, Error>
  func teamWorkers(_ lead: String) async throws -> [TeamWorker]
  func tellWorker(_ worker: String, message: String) async throws
  func saveSchedule(title: String, prompt: String, project: String, model: FoxModel, time: RepeatTime) async throws
  func forkResponse(chat: String, run: String, target: String) async throws
}

extension RemoteServer: ComposerServer {
  package func promptSuggestions(_ chat: String) -> AsyncThrowingStream<PromptSuggestion?, Error> {
    decodedStream("orchestration.subscribePromptSuggestion", ["threadId": chat]) {
      try JSONDecoder().decode(Chunk<PromptSuggestion?>.self, from: $0).values
    }
  }

  package func teamWorkers(_ lead: String) async throws -> [TeamWorker] {
    let own = ComputerID.local(lead)
    for try await groups in watchGroups(of: lead, racesOnly: false) {
      return groups.swarms.filter { $0.race == nil && ComputerID.local($0.leadThreadId) == own && $0.stoppedAt == nil }
        .flatMap(\.workers).filter { $0.state != "stopped" }
        .map { TeamWorker(id: $0.workerId, title: $0.title, state: $0.state) }
    }
    return []
  }

  package func tellWorker(_ worker: String, message: String) async throws {
    try await link.call("swarm.send", ["workerId": worker, "message": message])
  }

  package func saveSchedule(title: String, prompt: String, project: String, model: FoxModel, time: RepeatTime) async throws {
    struct Input: Encodable {
      let commandId = UUID().uuidString
      let requireExisting = false, enabled = true
      let title, prompt, projectId: String
      let schedule: RepeatTime
      let workspaceStrategy = NativeSchedule.Checkout.root
      let modelSelection: FoxModel
      let runtimeMode = "approval-required", interactionMode = "default"
    }
    try await link.call("scheduledTasks.upsert", Input(title: title, prompt: prompt, projectId: project,
      schedule: time, modelSelection: model))
  }
}
