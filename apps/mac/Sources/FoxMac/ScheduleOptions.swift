import AppKit
import FoxKit

/// What a scheduled task does after a sleep, and the check that lets its agent start.
final class ScheduleOptions: Surface, NSTextFieldDelegate {
  private static let sleeps = [("Run once when it is back", "run_once"), ("Skip", "skip")]
  private static let moments = [("Each time the check succeeds", "succeeds"), ("Only when its output changed", "changed")]

  let asleep: Choice, when: Choice
  let script = LiteralTextField()
  let tryButton: SoftButton
  let result: NSTextField
  var changed: () -> Void = {}
  /// Asks the computer to run the check once.
  var run: (([String: JSONValue]) async throws -> JSONValue)?
  private let saved: (isNew: Bool, asleep: String, script: String)
  private let offers: Set<String>
  private let style: Style
  private let labels: [NSTextField]
  private let hint: NSTextField
  private var daily = false
  private var webhook = false
  private var checking = false

  init(_ task: JSONValue?, offers: Set<String>, style: Style) {
    self.offers = offers
    self.style = style
    let sleeps = task?["whenAsleep"]?.string ?? (task == nil ? "run_once" : "skip")
    saved = (task == nil, sleeps, task?["gateScript"]?.string ?? "")
    func choice(_ title: String, _ options: [(String, String)], _ value: String?) -> Choice {
      Choice(title, options.map(\.0), options.first { $0.1 == value }?.0 ?? options[0].0) { _ in }
    }
    asleep = choice("If the computer was asleep", Self.sleeps, sleeps)
    when = choice("Start the agent", Self.moments, task?["gateWhen"]?.string)
    tryButton = SoftButton(NativeStrings.text("Try the check now"), .second, style: style, height: 26) {}
    result = MaskingLabel(wrappingLabelWithString: "")
    hint = MaskingLabel(wrappingLabelWithString: NativeStrings.text("Runs before each scheduled run. The agent starts only if it exits 0."))
    labels = ["If the computer was asleep", "Check before the run", "Start the agent"].map {
      style.label(NativeStrings.text($0), -1, style.muted, .medium)
    }
    super.init(frame: .zero)
    script.stringValue = saved.script
    script.cell = ProjectNameCell(textCell: saved.script)
    script.isEditable = true
    script.isSelectable = true
    script.isBezeled = false
    script.drawsBackground = false
    script.cell?.isScrollable = true
    script.cell?.usesSingleLineMode = true
    script.font = style.font(-1, mono: true)
    script.textColor = style.text
    script.placeholderString = "git status --porcelain | grep ."
    script.paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    script.setAccessibilityLabel(NativeStrings.text("Check before the run"))
    script.delegate = self
    for choice in [asleep, when] { choice.useSettingsStyle(style) }
    for label in labels { label.setAccessibilityElement(false) }
    hint.font = style.font(-2)
    hint.textColor = style.muted
    result.font = style.font(-2, mono: true)
    result.isSelectable = true
    subviews = labels + [asleep, script, hint, when, tryButton, result]
    refresh()
  }
  required init?(coder: NSCoder) { fatalError() }

  private var command: String { script.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var checks: Bool { !webhook && offers.contains("scheduledTaskGateScripts") }
  private var chooses: Bool { checks && offers.contains("scheduledTaskCheckChoice") && !command.isEmpty }
  private var sleeps: Bool { daily && offers.contains("scheduledTaskWhenAsleep") }

  /// Only a daily or weekly time can be slept through.
  func show(daily: Bool, webhook: Bool = false) {
    guard daily != self.daily || webhook != self.webhook else { return }
    self.daily = daily
    self.webhook = webhook
    refresh()
  }

  func controlTextDidChange(_ notification: Notification) {
    result.stringValue = ""
    refresh()
  }

  private func refresh() {
    labels[0].isHidden = !sleeps
    asleep.isHidden = !sleeps
    for view in [labels[1], script, hint] { view.isHidden = !checks }
    for view in [labels[2], when, tryButton] { view.isHidden = !chooses }
    result.isHidden = !chooses || result.stringValue.isEmpty
    tryButton.isEnabled = !checking
    needsLayout = true
    changed()
  }

  /// Omitted fields keep what the computer has saved.
  var fields: [String: JSONValue] {
    var fields = [String: JSONValue]()
    let choice = Self.sleeps[max(0, asleep.indexOfSelectedItem)].1
    if sleeps, saved.isNew || choice != saved.asleep { fields["whenAsleep"] = .string(choice) }
    if checks, !command.isEmpty { fields["gateScript"] = .string(command) }
    if checks, command.isEmpty, !saved.script.isEmpty { fields["gateScript"] = .null }
    if chooses { fields["gateWhen"] = .string(Self.moments[max(0, when.indexOfSelectedItem)].1) }
    return fields
  }

  /// Runs in the folder of the task. A new copy does not exist yet, so its check runs in the project folder.
  func tryNow(project: String, thread: JSONValue?, strategy: JSONValue?) async {
    guard let run, !command.isEmpty, !checking else { return }
    var input: [String: JSONValue] = ["gateScript": .string(command), "projectId": .string(project),
      "workspaceStrategy": strategy?["type"]?.string == "existing_worktree" ? strategy ?? .null : .object(["type": .string("root")])]
    if let thread, thread != .null { input["threadId"] = thread }
    checking = true
    result.stringValue = ""
    tryButton.title = NativeStrings.text("Checking…")
    refresh()
    do {
      let answer = try await run(input)
      let outcome = answer["outcome"]?.string
      let failed = outcome == "failed"
      let title = switch outcome {
      case "passed": NativeStrings.text("The agent would start")
      case "nothing_to_do": said("Nothing to do (exit code %1$@)", String(Int(answer["exitCode"]?.number ?? 0)))
      default: NativeStrings.text("Check failed")
      }
      let words = (answer["detail"]?.string ?? answer["output"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let shown = NSMutableAttributedString(string: title, attributes: [.font: style.font(-1, .medium)])
      if !words.isEmpty { shown.append(NSAttributedString(string: "\n" + words.prefix(1_200), attributes: [.font: style.font(-2, mono: true)])) }
      shown.addAttribute(.foregroundColor, value: failed ? style.red : style.text, range: NSRange(location: 0, length: shown.length))
      result.attributedStringValue = shown
    } catch {
      result.attributedStringValue = NSAttributedString(string: error.localizedDescription,
        attributes: [.font: style.font(-1), .foregroundColor: style.red])
    }
    checking = false
    tryButton.title = NativeStrings.text("Try the check now")
    refresh()
    layoutSubtreeIfNeeded()
    result.scrollToVisible(result.bounds)
    NSAccessibility.post(element: result, notification: .announcementRequested, userInfo: [
      .announcement: result.stringValue, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
  }

  private var width: CGFloat { bounds.width > 1 ? bounds.width : 372 }
  private func tall(_ label: NSTextField) -> CGFloat {
    ceil(label.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height)
  }
  private var resultHeight: CGFloat { min(120, tall(result)) }

  var wanted: CGFloat {
    var height: CGFloat = 0
    if sleeps { height += 62 }
    if checks { height += 54 + tall(hint) }
    if chooses { height += 62 }
    if !result.isHidden { height += resultHeight + 8 }
    return height
  }

  override func layout() {
    super.layout()
    let w = bounds.width
    var y: CGFloat = 0
    if sleeps {
      put(labels[0], 0, 0, w, 19)
      put(asleep, 0, 22, w, 28)
      y = 62
    }
    if checks {
      put(labels[1], 0, y, w, 19)
      put(script, 0, y + 22, w, 28)
      put(hint, 0, y + 54, w, tall(hint))
      y += 54 + tall(hint)
    }
    if chooses {
      y += 10
      put(labels[2], 0, y, w, 19)
      let room = min(ceil(tryButton.intrinsicContentSize.width), w / 2)
      put(when, 0, y + 22, w - room - 8, 28)
      put(tryButton, w - room, y + 23, room, 26)
      y += 52
    }
    if !result.isHidden { put(result, 0, y + 8, w, resultHeight) }
  }
}

enum ScheduleHistory {
  @MainActor static func label(_ kind: String, _ count: Int) -> String {
    let many = count > 1 ? " ×\(count)" : ""
    return switch kind {
    case "started": NativeStrings.text("Started")
    case "start_failed": NativeStrings.text("Could not start")
    case "nothing_to_do": NativeStrings.text("Nothing to do") + many
    case "check_failed": NativeStrings.text("Check failed") + many
    case "ran_late": said(count == 1 ? "Missed %1$@ time, ran late" : "Missed %1$@ times, ran once late", String(count))
    case "missed": said(count == 1 ? "Missed %1$@ time" : "Missed %1$@ times", String(count))
    default: kind.replacingOccurrences(of: "_", with: " ")
    }
  }

  @MainActor static func lines(_ entries: [JSONValue]) -> [(text: String, detail: String?, failed: Bool, chat: String?)] {
    entries.map { entry in
      let kind = entry["kind"]?.string ?? ""
      let when = settingsRelativeDate(entry["lastAt"]?.string)
      return ([label(kind, Int(entry["count"]?.number ?? 1)), when].compactMap { $0 }.joined(separator: " · "),
        entry["detail"]?.string, ["start_failed", "check_failed"].contains(kind), entry["threadId"]?.string)
    }
  }
}

extension Settings {
  func showScheduleHistory(_ host: HostPage, task: JSONValue, title: String) {
    guard let window, let server = host.target?.host, let id = task["id"] else { return }
    let computer = host.target?.id, style = workspace.s
    Task { [weak self] in
      let answer = try? await server.projectSettingsRequest("scheduledTasks.history", ["id": id])
      guard let self else { return }
      let form = SettingsForm(style, title: NativeStrings.text("History") + " · " + title, verb: "Done", language: workspace.p.language)
      let lines = ScheduleHistory.lines(answer?["entries"]?.elements ?? [])
      if answer == nil { form.note("Could not load the history.") } else if lines.isEmpty { form.note("No runs yet.") }
      let list = ScheduleHistoryList(lines, style: style) { [weak self, weak form] chat in
        form?.dismiss()
        guard let self, let app = workspace.owner else { return }
        let known = app.workspace.shell.chats.first { $0.id == chat || $0.id == ComputerID.join(computer, chat) }
        guard let known else { return }
        app.main.makeKeyAndOrderFront(nil)
        app.workspace.open(known.id)
      }
      if !lines.isEmpty { form.block(list, height: min(320, list.tall(form.dialog.contentWidth))) }
      form.present(on: window) { nil }
    }
  }
}

final class ScheduleHistoryList: Surface {
  private let rows: [(text: NSTextField, detail: NSTextField?, open: NSButton?)]
  private let scroll = OverlayScroll(), content = Surface()

  init(_ lines: [(text: String, detail: String?, failed: Bool, chat: String?)], style: Style, open: @escaping (String) -> Void) {
    rows = lines.map { line in
      let text = style.label(line.text, -1, line.failed ? style.red : style.text)
      let detail = line.detail.map { words in
        let label = MaskingLabel(wrappingLabelWithString: words)
        label.font = style.font(-2)
        label.textColor = style.muted
        return label
      }
      let button = line.chat.map { chat in
        let button = style.button(NativeStrings.text("Open chat")) { open(chat) }
        button.contentTintColor = style.accent
        return button as NSButton
      }
      return (text, detail, button)
    }
    super.init(frame: .zero)
    content.subviews = rows.flatMap { [$0.text, $0.detail, $0.open].compactMap { $0 } }
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = content
    addSubview(scroll)
  }
  required init?(coder: NSCoder) { fatalError() }

  @discardableResult func tall(_ width: CGFloat) -> CGFloat {
    var y: CGFloat = 0
    for row in rows {
      let button = row.open.map { ceil($0.intrinsicContentSize.width) + 10 } ?? 0
      content.put(row.text, 0, y + 3, width - button - 8, 18)
      if let open = row.open { content.put(open, width - button, y, button, 24) }
      y += 24
      if let detail = row.detail {
        let height = ceil(detail.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height)
        content.put(detail, 0, y, width, height)
        y += height + 4
      }
      y += 4
    }
    content.frame.size = NSSize(width: width, height: y)
    return y
  }

  override func layout() {
    super.layout()
    scroll.frame = bounds
    tall(bounds.width)
  }
}
