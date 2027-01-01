import AppKit
import FoxKit

struct TranscriptRun {
  let id: String
  let started: Date
  let elapsed: TimeInterval
  let finished: Bool
  let expanded: Bool
  let ended: Date
  var stopped = false
  var waiting = false
  var activity: String?
  var steps = 0

  @MainActor var title: String {
    if waiting && !finished { return NativeStrings.text("Waiting for you") }
    let seconds = Int(finished ? elapsed : max(elapsed, Date().timeIntervalSince(started)))
    let time = seconds < 60 ? "\(seconds)s" : "\(seconds / 60)m \(seconds % 60)s"
    return said(stopped ? "You stopped after %1$@" : finished ? "Worked for %1$@" : "Working for %1$@", time)
      + (finished ? "" : activity.map { " · " + $0 } ?? "")
      + (steps > 0 ? ", \(steps) step\(steps == 1 ? "" : "s")" : "")
  }
}

/// The step that runs now.
enum TranscriptActivity: Equatable {
  case command(String), step(String)
  var command: String? { if case .command(let text) = self { text } else { nil } }
  var step: String? { if case .step(let text) = self { text } else { nil } }
  var text: String { command ?? step ?? "" }
}

extension ChatMessage {
  var isAnswer: Bool {
    role == .assistant && proposedPlan != true
      && assistantPhase != "commentary" && assistantPhase != "partial_answer"
      && !text.hasPrefix("<think>")
  }
  var isTranscriptWork: Bool {
    role == .tool || role == .diff || (role == .assistant && text.hasPrefix("<think>"))
      || resolvedCommandApproval != nil
  }

  var resolvedCommandApproval: (command: String, state: String)? {
    guard case .approval(_, let input?, _, let decision?) = detail else { return nil }
    let state = switch decision {
    case .accept, .acceptForSession, .acceptAlways: "Approved"
    case .decline: "Declined"
    case .cancel: "Canceled"
    }
    return (Self.shellCommand(input), state)
  }

  @MainActor var presentActivity: String {
    if let words = words(as: .running) { return words }
    let title = activityTitle
    let subject = title.subject.map { String($0.prefix { !$0.isNewline }) } ?? ""
    switch detail {
    case .diff(let path, _):
      let name = (path as NSString).lastPathComponent
      return name.isEmpty ? NativeStrings.text("Editing a file") : NativeStrings.text("Editing %@", name)
    case .tool where isCommand == true && !subject.isEmpty: return NativeStrings.text("Runs %@", subject)
    case .thinking: return NativeStrings.text("Thinks")
    default:
      if activityVerb == "Read", !subject.isEmpty {
        return NativeStrings.text("Reads %@", (subject as NSString).lastPathComponent)
      }
      if text.hasPrefix("<think>") { return NativeStrings.text("Thinks") }
      return subject.isEmpty ? title.verb : title.verb + " " + subject
    }
  }

  var workFailed: Bool {
    if role == .tool, state == .failed || resultFailed == true { return true }
    if case .tool(_, _, let exit?) = detail { return exit != 0 }
    return false
  }

  var repeatsCommand: Bool {
    guard isCommand == true, case .tool(_, let output, _) = detail else { return false }
    return output?.isEmpty != false
  }

  var stepSymbol: ChromeGlyph.Name {
    if role == .diff { return .squarePen }
    if isCommand == true || terminalCommand != nil || resolvedCommandApproval != nil { return .terminal }
    if let step = computerStep { return step.place?.kind == .site ? .globe : .screen }
    if case .thinking = detail { return .brain }
    if text.hasPrefix("<think>") { return .brain }
    switch activityVerb {
    case "Read": return .eye
    case "Searched files": return .search
    case "Searched the web": return .globe
    case "Subagent": return .bot
    default: return .wrench
    }
  }

  static func workSymbol(_ steps: [Self]) -> ChromeGlyph.Name {
    let tools = steps.map(\.stepSymbol).filter { $0 != .brain }
    guard let first = tools.first else { return .brain }
    return tools.allSatisfy { $0 == first } ? first : .hammer
  }

  @MainActor static func workSummary(_ steps: ArraySlice<Self>, declined ids: Set<String> = []) -> String {
    let count = steps.count
    let computer = StepWords.group(Array(steps))
    let commands = steps.count { $0.isCommand == true && !$0.activityInProgress && !ids.contains($0.id) }
    let declined = steps.count { ids.contains($0.id) || $0.resolvedCommandApproval?.state == "Declined" }
    let pending = steps.count { $0.isCommand == true && $0.activityInProgress }
    let files = steps.filter { $0.role == .diff }.count
    let tools = steps.count {
      $0.isCommand != true && !$0.activityInProgress && $0.activityVerb != nil && $0.activityVerb != "Subagent"
        && $0.computerStep?.place == nil
    }
    let agents = steps.filter { $0.activityVerb == "Subagent" && $0.activityInProgress }.count
    let elapsed = Int(
      steps.last.map {
        max(
          0,
          $0.createdAt.timeIntervalSince(steps.first?.createdAt ?? $0.createdAt)
            + ($0.duration ?? 0))
      } ?? 0)
    let time = activityTime(Double(elapsed))
    if let computer, computer.count == count {
      return (count == 1 ? [computer.last ?? computer.steps, time] : [computer.steps, computer.failed, computer.last, time])
        .compactMap { $0 }.joined(separator: " · ")
    }
    let english = NativeStrings.resolvedLanguage == "en"
    let actions = [
      computer.flatMap { english ? $0.used.prefix(1).lowercased() + $0.used.dropFirst() : nil },
      pending > 0 ? "Waiting on \(pending) command\(pending == 1 ? "" : "s")" : nil,
      commands > 0 ? "ran \(commands) command\(commands == 1 ? "" : "s")" : nil,
      declined > 0 ? "declined \(declined) command\(declined == 1 ? "" : "s")" : nil,
      files > 0 ? "changed \(files) file\(files == 1 ? "" : "s")" : nil,
      tools > 0 ? "used \(tools) tool\(tools == 1 ? "" : "s")" : nil,
    ].compactMap { $0 }
    let headline = "\(count) step\(count == 1 ? "" : "s")"
    let active = agents == 0 ? nil : "\(agents) active agent\(agents == 1 ? "" : "s")"
    let sentence = actions.count > 2
      ? actions.dropLast().joined(separator: ", ") + " and " + (actions.last ?? "") : actions.joined(separator: " and ")
    let summary = sentence.isEmpty ? nil : sentence.prefix(1).uppercased() + sentence.dropFirst()
    return [headline, english ? nil : computer?.used, summary, active, computer?.failed, computer?.last, time]
      .compactMap { $0 }.joined(separator: " · ")
  }
}

struct TranscriptTestCounts {
  let passed: Int
  let failed: Int

  static func parse(command: String, output: String) -> Self? {
    guard
      command.firstMatch(of: /(?:^|\s)(?:--test|tests?|pytest|vitest|jest|xcodebuild|ctest)(?:\s|$)/)
        != nil
    else {
      return nil
    }
    let plain = output.replacingOccurrences(
      of: #"\x1B\[[0-9;]*[A-Za-z]"#, with: "", options: .regularExpression).replacingOccurrences(of: "\u{FE0E}", with: "")
      .replacingOccurrences(of: "\u{FE0F}", with: "")
    let lines = plain.components(separatedBy: .newlines)
    for line in lines.reversed() where line.trimmingCharacters(in: .whitespaces).hasPrefix("Tests")
    {
      let passed = line.firstMatch(of: /\b([0-9]+) passed\b/).flatMap { Int($0.1) }
      let failed = line.firstMatch(of: /\b([0-9]+) failed\b/).flatMap { Int($0.1) }
      if passed != nil || failed != nil { return Self(passed: passed ?? 0, failed: failed ?? 0) }
    }
    let node = plain.matches(
      of: /(?m)^(?:[#ℹ][ \t]+)?pass[ \t]+([0-9]+)[ \t]*\r?\n(?:[#ℹ][ \t]+)?fail[ \t]+([0-9]+)\b/
    ).last
    if let node, let passed = Int(node.1), let failed = Int(node.2) {
      return Self(passed: passed, failed: failed)
    }
    return nil
  }
}

enum TranscriptRecovery {
  static func verificationURL(_ value: String?) -> URL? {
    guard let value, value.utf8.count <= 4096,
      let parts = URLComponents(string: value), parts.scheme == "https",
      parts.host == "accounts.google.com",
      ["/signin/continue", "/v3/signin/continue"].contains(parts.path),
      parts.query?.isEmpty == false, parts.fragment == nil, parts.user == nil,
      parts.password == nil, parts.port == nil
    else { return nil }
    return parts.url
  }
}

extension Transcript {
  func retryActivity(_ item: ChatMessage, local: Bool) {
    guard let chat = conversation, let run = item.runID else { return }
    Task { [weak chat] in
      guard let chat else { return }
      do {
        if item.retryPreparation == true, let remote = chat.server as? RemoteServer {
          try await remote.retryTranscriptCheckout(chat: chat.id, run: run, local: local)
        } else {
          try await chat.server.send(.resume(chat.id, runID: run))
        }
      } catch { chat.report?(error.localizedDescription) }
    }
  }
}
