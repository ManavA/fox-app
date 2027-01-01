import FoxKit
import Foundation

/// How a step stands, which decides how its words speak.
enum StepStatus: Int {
  case running, done, failed, declined, stopped

  init(_ state: RowState) {
    switch state {
    case .completed, .idle: self = .done
    case .failed: self = .failed
    case .cancelled, .interrupted: self = .stopped
    default: self = .running
    }
  }
}

/// The words for what a step did, the same as in the other Fox clients.
@MainActor enum StepWords {
  private static let toolWords: [String: [String: [String]]] = {
    guard let url = AppResources.url("ToolWords", "json"), let data = try? Data(contentsOf: url) else { return [:] }
    return (try? JSONDecoder().decode([String: [String: [String]]].self, from: data)) ?? [:]
  }()

  private static func say(_ words: String, _ values: String...) -> String {
    String(format: NativeStrings.text(words), arguments: values)
  }

  private static func counted(_ one: String, _ many: String, _ count: Int, _ values: [String]) -> String {
    let last = count % 10, tens = count % 100
    let key = switch NativeStrings.resolvedLanguage {
    case "ru" where last == 1 && tens != 11: one
    case "pl", "ru": (2...4).contains(last) && !(12...14).contains(tens) ? many + "#few" : count == 1 ? one : many
    case "fr", "pt-BR": count < 2 ? one : many
    default: count == 1 ? one : many
    }
    let words = NativeStrings.text(key)
    return String(format: words == key ? key.replacingOccurrences(of: "#few", with: "") : words, arguments: values)
  }

  private static func outcome(_ words: String, _ status: StepStatus) -> String {
    switch status {
    case .running, .done: words
    case .failed: say("Failed · %@", words)
    case .declined: say("Declined · %@", words)
    case .stopped: say("Stopped · %@", words)
    }
  }

  private static func outcome(_ status: StepStatus, _ done: String, _ running: String, _ values: String...) -> String {
    let words = String(format: NativeStrings.text(status == .done ? done : running), arguments: values)
    return outcome(words, status)
  }

  // MARK: The computer and the browser

  /// A shortcut with the signs of a Mac, in the order of its menus.
  static func keys(_ value: String) -> String {
    let signs = [("Control", "⌃"), ("Option", "⌥"), ("Alt", "⌥"), ("Shift", "⇧"), ("Command", "⌘"), ("Ctrl/Cmd", "⌘")]
    let parts = value.components(separatedBy: "-")
    guard parts.count > 1, let key = parts.last, parts.dropLast().allSatisfy({ part in signs.contains { $0.0 == part } })
    else { return value }
    return signs.filter { parts.dropLast().contains($0.0) }.map(\.1).joined() + key
  }

  private static func words(_ action: ComputerAction, done: Bool, alone: Bool) -> String {
    let name = action.place?.name
    func say(_ past: String, _ now: String, _ value: String? = nil) -> String {
      value.map { self.say(done ? past : now, $0) } ?? NativeStrings.text(done ? past : now)
    }
    switch action.kind {
    case .open: return say("Opened %@", "Opening %@", name ?? "")
    case .click: return action.target.map { say("Clicked %@", "Clicking %@", $0) } ?? say("Clicked", "Clicking")
    case .type:
      guard let count = action.count else { return say("Typed", "Typing") }
      return done ? counted("Typed %@ character", "Typed %@ characters", count, [String(count)])
        : counted("Typing %@ character", "Typing %@ characters", count, [String(count)])
    case .key: return action.keys.map { say("Pressed %@", "Pressing %@", keys($0)) } ?? say("Pressed a key", "Pressing a key")
    case .scroll: return say("Scrolled", "Scrolling")
    case .drag: return say("Dragged", "Dragging")
    case .choose:
      return action.target.map { say("Chose %@", "Choosing %@", $0) } ?? say("Made a selection", "Making a selection")
    case .hover: return say("Moved the pointer", "Moving the pointer")
    case .wait: return say("Waited", "Waiting")
    case .upload: return say("Added files", "Adding files")
    case .list: return say("Looked at the open apps", "Looking at the open apps")
    case .read:
      return name.map { say("Read what %@ shows", "Reading what %@ shows", $0) } ?? say("Read the screen", "Reading the screen")
    case .look:
      guard let name else { return say("Looked at the screen", "Looking at the screen") }
      return alone && action.place?.kind == .app
        ? say("Looked at the screen of %@", "Looking at the screen of %@", name) : say("Looked at %@", "Looking at %@", name)
    }
  }

  private static let namesPlace: Set<ComputerAction.Kind> = [.open, .read, .look, .list]

  private static func placed(_ words: String, _ place: ComputerPlace?) -> String {
    guard let place else { return words }
    return say(place.kind == .site ? "%1$@ on %2$@" : "%1$@ in %2$@", words, place.name)
  }

  /// The actions worth words: repeats become one, and looking around gives way to doing.
  private static func telling(_ all: [ComputerAction]) -> [ComputerAction] {
    var merged = [ComputerAction]()
    for action in all {
      guard let last = merged.last, last.kind == action.kind, last.place?.name == action.place?.name,
        last.target == action.target || last.target == nil, last.keys == action.keys
      else {
        merged.append(action)
        continue
      }
      if action.kind == .type {
        merged[merged.count - 1].count = last.count.flatMap { count in action.count.map { count + $0 } }
      } else {
        merged[merged.count - 1] = action
      }
    }
    let idle: Set<ComputerAction.Kind> = [.wait, .list, .hover], looks: Set<ComputerAction.Kind> = [.read, .look]
    var actions = merged.contains { !idle.contains($0.kind) } ? merged.filter { !idle.contains($0.kind) } : Array(merged.prefix(1))
    let seen = actions.filter { $0.kind == .look }.map { $0.place?.name }
    actions.removeAll { $0.kind == .read && seen.contains($0.place?.name) }
    return actions.count > 3 && actions.contains { !looks.contains($0.kind) }
      ? actions.filter { !looks.contains($0.kind) } : actions
  }

  private static func lowered(_ words: String, _ action: ComputerAction) -> String {
    [action.keys.map(keys), action.target, action.place?.name].contains { $0.map(words.hasPrefix) ?? false }
      ? words : words.prefix(1).lowercased() + words.dropFirst()
  }

  private static func words(_ all: [ComputerAction], done: Bool) -> String {
    let actions = telling(all)
    let kept = actions.count > 3 ? Array(actions.prefix(2)) : actions
    let more = actions.count - kept.count
    let parts = kept.enumerated().map { index, action in
      let text = words(action, done: done, alone: actions.count == 1)
      let name = action.place?.name
      let said = more > 0 || namesPlace.contains(action.kind)
        || index + 1 < kept.count && kept[index + 1].place?.name == name
        || kept[0].kind == .open && kept[0].place?.name == name
      let full = said ? text : placed(text, action.place)
      return index == 0 ? full : lowered(full, action)
    }
    if more > 0 {
      let list = say("%1$@, %2$@ and %3$@ more", parts[0], parts[1], String(more))
      return namesPlace.contains(kept[0].kind) || Set(actions.map { $0.place?.name }).count > 1 ? list : placed(list, kept[0].place)
    }
    switch parts.count {
    case 2: return say("%1$@ and %2$@", parts[0], parts[1])
    case 3: return say("%1$@, %2$@ and %3$@", parts[0], parts[1], parts[2])
    default: return parts[0]
    }
  }

  /// The step in one line, or nil when neither an action nor a place is known.
  static func words(_ step: ComputerStep, _ status: StepStatus) -> String? {
    let done = status == .done
    let label: String
    if let title = step.title { label = title } else if !step.actions.isEmpty {
      let nowhere = step.place == nil && step.actions.contains { !namesPlace.contains($0.kind) && $0.target == nil }
      let said = words(step.actions, done: done)
      label = nowhere ? say("%@ on this computer", said) : said
    } else if let place = step.place {
      label = say(done ? "Used %@" : "Using %@", place.name)
    } else { return nil }
    return outcome(label, status)
  }

  // MARK: Other steps

  private static func fox(_ tool: String, _ about: String?, _ status: StepStatus) -> String? {
    if tool == "t3_terminal_type" || tool == "t3_terminal_wait" {
      if NativeStrings.resolvedLanguage == "en", let label = toolWords[tool]?["en"]?[status.rawValue] {
        return about.map { label + " · " + $0 } ?? label
      }
      let labels = tool == "t3_terminal_type"
        ? (running: "Typing in a terminal", done: "Typed in a terminal")
        : (running: "Waiting for a terminal", done: "Waited for a terminal")
      let label = outcome(NativeStrings.text(status == .done ? labels.done : labels.running), status)
      return about.map { label + " · " + $0 } ?? label
    }
    if let about, let words = toolWords[tool + "#"] {
      return String(format: (words[NativeStrings.resolvedLanguage] ?? words["en"]!)[status.rawValue], about)
    }
    guard let words = toolWords[tool] else { return nil }
    let label = (words[NativeStrings.resolvedLanguage] ?? words["en"]!)[status.rawValue]
    return about.map { label + " · " + $0 } ?? label
  }

  static func words(_ line: StepLine, _ status: StepStatus) -> String? {
    switch line {
    case .fox(let tool, let about): fox(tool, about, status)
    case .web(let query?, let site?): outcome(status, "Looked for %1$@ on %2$@", "Looking for %1$@ on %2$@", query, site)
    case .web(let query?, nil): outcome(status, "Searched the web for %@", "Searching the web for %@", query)
    case .web(nil, let site?): outcome(status, "Opened %@", "Opening %@", site)
    case .web(nil, nil): nil
    case .deleted(let file): outcome(status, "Deleted %@", "Deleting %@", file)
    case .moved(let from?, let to): outcome(status, "Moved %1$@ to %2$@", "Moving %1$@ to %2$@", from, to)
    case .moved(nil, let to): outcome(status, "Moved %@", "Moving %@", to)
    case .watch(let name): outcome(status, "Set up a watch: %@", "Setting up a watch: %@", name)
    case .toolSearch(let name): outcome(status, "Looked for tools: %@", "Looking for tools: %@", name)
    case .message(let to?): outcome(status, "Sent a message to %@", "Sending a message to %@", to)
    case .message(nil): outcome(status, "Sent a message to an agent", "Sending a message to an agent")
    case .stoppedTask: outcome(status, "Stopped a background task", "Stopping a background task")
    case .image: outcome(status, "Made an image", "Making an image")
    case .createdChat(let title): say("Created chat: %@", title)
    case .connected(let server, let tool, let about): server + ": " + tool + (about.map { " · " + $0 } ?? "")
    }
  }

  // MARK: The line of a chat that works

  static func words(_ step: ActivityStep) -> String? {
    switch (step.kind, step.text, step.place) {
    case ("web", let text?, let place?): say("Looking for %1$@ on %2$@", text, place)
    case ("web", nil, let place?): say("Opening %@", place)
    case ("web", let text?, nil): say("Searching the web for %@", text)
    case ("web", nil, nil): NativeStrings.text("Searching the web")
    case ("read", let text?, _): say("Reading %@", text)
    case ("search", let text?, let place?): say("Searching for %1$@ in %2$@", text, place)
    case ("search", let text?, nil): say("Searching for %@", text)
    case ("skill", let text?, _): say("Skill: %@", text)
    case ("tool", let text?, _): text
    case ("computer", _, _): words(step.computerStep, .running)
    default: nil
    }
  }

  static func words(_ line: ActivityLine) -> String {
    switch line.kind {
    case "edit": return say("Editing %@", (line.text as NSString).lastPathComponent)
    case "command": return ChatMessage.shellCommand(line.text)
    case "tool":
      if let words = line.step.flatMap(words) { return words }
      return FoxStep.name(line.text).flatMap { fox($0, line.step?.text, .running) } ?? line.text
    default: return line.text
    }
  }

  // MARK: A closed group

  struct Group {
    var used: String
    var steps: String
    var count: Int
    var failed: String?
    var last: String?
  }

  static func group(_ rows: [ChatMessage]) -> Group? {
    let steps = rows.filter { $0.computerStep?.place != nil }
    guard !steps.isEmpty else { return nil }
    let failed = steps.count(where: \.workFailed)
    let worked = steps.filter { !$0.workFailed }
    let last = (worked.last { $0.computerStep?.acts == true } ?? worked.last)?.words(as: .done)
    var names = [String]()
    for place in steps.flatMap({ $0.computerStep?.places ?? [] }) where !names.contains(place.name) { names.append(place.name) }
    if names.count > 3 { names = names.prefix(3) + [say("%@ more", String(names.count - 3))] }
    let list = ListFormatter()
    list.locale = Locale(identifier: NativeStrings.resolvedLanguage)
    let all = list.string(from: names) ?? names.joined(separator: ", ")
    return Group(used: say("Used %@", all),
      steps: counted("Used %1$@, %2$@ step", "Used %1$@, %2$@ steps", steps.count, [all, String(steps.count)]),
      count: steps.count, failed: failed == 0 ? nil : say("%@ failed", String(failed)), last: last)
  }
}

extension ChatMessage {
  @MainActor func words(as status: StepStatus) -> String? {
    if let step = computerStep {
      // A browser step whose page is not known keeps the sentence of its tool.
      let unplaced = if case .fox(let tool, _)? = stepLine {
        tool.hasPrefix("preview_") && step.place == nil && step.actions.allSatisfy { $0.target == nil }
      } else { false }
      if !unplaced, let words = StepWords.words(step, status) { return words }
    }
    return stepLine.flatMap { StepWords.words($0, status) }
  }

  @MainActor var stepWords: String? { words(as: resultFailed == true ? .failed : StepStatus(state)) }

  var terminalCommand: String? {
    guard case .fox(let tool, let command)? = stepLine,
      tool == "t3_terminal_type" || tool == "t3_terminal_wait" else { return nil }
    return command
  }

  /// What the row says: the words of the step, or its verb and what it was about.
  @MainActor var rowTitle: (verb: String, subject: String?) {
    if let command = terminalCommand, case .fox(let tool, _)? = stepLine,
      let words = StepWords.words(.fox(tool: tool, about: nil), resultFailed == true ? .failed : StepStatus(state)) {
      return (words, command)
    }
    if case .diff(let path, _) = detail, activityInProgress, createdFile != true, stepWords == nil {
      return (path.isEmpty ? NativeStrings.text("Editing a file") : NativeStrings.text("Editing %@", path), nil)
    }
    return stepWords.map { ($0, nil) } ?? activityTitle
  }
}
