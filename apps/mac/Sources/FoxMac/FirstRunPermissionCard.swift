#if !FOX_STORE
  import AppKit

  @MainActor final class FirstRunPermissionCard: Surface {
    /// What Allow all asks for. Full Disk Access has its own row below it.
    static let order = ["accessibility", "screen-recording", "notifications", "microphone"]
    static let extra = ["full-disk-access"]
    let rows: [EnginePermissions.Row]
    private let style: Style
    private let card: SoftCard
    private var lines = [String: FirstRunRow]()
    private var buttons = [String: SoftButton]()
    private let control = SettingsSwitch()
    private let controlLine: FirstRunRow
    private let superAgent = SettingsSwitch()
    private let superLine: FirstRunRow
    private let second: SoftCard
    private let help: SoftCard
    private let advice: NSTextField
    private let adviceRow = NSStackView()
    private var helpChoice: Bool?
    private var recommendsHelp = false
    private lazy var helpButton = SoftButton(NativeStrings.text("Permission help"), .plain, style: style, height: 24) { [weak self] in
      guard let self else { return }
      helpChoice = adviceRow.isHidden
      showAdvice()
    }
    /// A notification that the person asks for. Only the person knows whether it came.
    enum Trial { case none, sending, asked, unseen, again, seen }
    private let note: NSTextField
    private let all: SoftButton
    private let test: SoftButton
    private let sendTest, yes, no: SoftButton

    init(
      _ style: Style, rows: [EnginePermissions.Row], allow: @escaping (String) -> Void,
      control change: @escaping (Bool) -> Void, allowAll: @escaping () -> Void,
      superAgent turn: @escaping (Bool) -> Void, test run: @escaping () -> Void,
      reveal: @escaping () -> Void = {}, tryNotification: @escaping () -> Void = {}, saw: @escaping (Bool) -> Void = { _ in }
    ) {
      self.style = style
      self.rows = rows
      card = SoftCard(style)
      second = SoftCard(style)
      help = SoftCard(style)
      advice = style.softLabel("", 11, muted: true, wraps: true)
      sendTest = SoftButton(NativeStrings.text("Send a test"), style: style, height: 24, action: tryNotification)
      yes = SoftButton(NativeStrings.text("I saw it"), style: style, height: 24) { saw(true) }
      no = SoftButton(NativeStrings.text("No"), style: style, height: 24) { saw(false) }
      superAgent.useTheme(style)
      control.useTheme(style)
      controlLine = FirstRunRow(style, symbol: "cursorarrow.rays", hue: .indigo,
        name: NativeStrings.text("Agents may use this Mac"),
        reason: NativeStrings.text("They see the screen and use your apps until you quit Fox."), trailing: control)
      superLine = FirstRunRow(style, symbol: "bolt.fill", hue: .orange, name: NativeStrings.text("Super agent mode"),
        reason: NativeStrings.text(SuperAgentState.summary), trailing: superAgent)
      note = style.softLabel("", 11, muted: true, wraps: true)
      note.maximumNumberOfLines = 2
      all = SoftButton(NativeStrings.text("Allow all"), style: style, height: 24, action: allowAll)
      test = SoftButton(NativeStrings.text("See it work"), style: style, height: 24, action: run)
      super.init(frame: .zero)
      control.setAccessibilityLabel(NativeStrings.text("Agents may use this Mac"))
      control.change = { [weak self] in
        guard let self else { return }
        change(self.control.state == .on)
      }
      superAgent.setAccessibilityLabel(NativeStrings.text("Super agent mode"))
      superAgent.change = { [weak self] in
        guard let self else { return }
        turn(self.superAgent.state == .on)
      }
      card.add(controlLine, height: FirstRunMeasures.permissionRow)
      for row in rows {
        let look: (String, SoftHue) = switch row.id {
        case "accessibility": ("accessibility", .blue)
        case "screen-recording": ("rectangle.inset.filled.badge.record", .red)
        case "notifications": ("bell.badge.fill", .pink)
        case "full-disk-access": ("internaldrive.fill", .graphite)
        default: ("mic.fill", .orange)
        }
        let button = SoftButton(NativeStrings.text("Allow"), style: style, height: 24) { allow(row.id) }
        button.handlesFirstClick = true
        let trailing = row.id == "notifications" ? NSStackView(views: [button, sendTest, yes, no]) : button
        (trailing as? NSStackView)?.spacing = 6
        let line = FirstRunRow(style, symbol: look.0, hue: look.1, name: NativeStrings.text(row.name),
          reason: NativeStrings.text(Self.reason(row.id)), trailing: trailing)
        lines[row.id] = line
        buttons[row.id] = button
        (Self.extra.contains(row.id) ? second : card).add(line, height: FirstRunMeasures.permissionRow)
      }
      let space = Surface()
      space.setContentHuggingPriority(.init(1), for: .horizontal)
      note.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
      let foot = NSStackView(views: [note, space, all, test])
      foot.alignment = .centerY
      card.add(foot, height: FirstRunMeasures.foot)
      second.add(superLine, height: FirstRunMeasures.permissionRow)
      let finder = SoftButton(NativeStrings.text("Show Fox in Finder"), style: style, height: 24, action: reveal)
      finder.setContentCompressionResistancePriority(.required, for: .horizontal)
      let helpHeading = NSStackView(views: [helpButton])
      helpHeading.alignment = .centerY
      help.add(helpHeading, height: 30)
      adviceRow.addArrangedSubview(advice)
      adviceRow.addArrangedSubview(finder)
      adviceRow.alignment = .centerY
      adviceRow.spacing = 12
      adviceRow.edgeInsets = NSEdgeInsets(top: 8, left: 0, bottom: 8, right: 0)
      adviceRow.heightAnchor.constraint(greaterThanOrEqualToConstant: FirstRunMeasures.permissionRow).isActive = true
      help.add(adviceRow, line: false)
      help.isHidden = true
      let cards = NSStackView(views: [help, card, second])
      cards.orientation = .vertical
      cards.spacing = 10
      cards.translatesAutoresizingMaskIntoConstraints = false
      addSubview(cards)
      NSLayoutConstraint.activate([
        cards.topAnchor.constraint(equalTo: topAnchor), cards.bottomAnchor.constraint(equalTo: bottomAnchor),
        cards.leadingAnchor.constraint(equalTo: leadingAnchor), cards.trailingAnchor.constraint(equalTo: trailingAnchor),
      ] + [help, card, second].map { $0.widthAnchor.constraint(equalTo: cards.widthAnchor) })
    }

    required init?(coder: NSCoder) { fatalError() }

    private func showAdvice() {
      let open = helpChoice ?? recommendsHelp
      adviceRow.isHidden = !open
      helpButton.setAccessibilityValue(open ? 1 : 0)
    }

    private static func reason(_ id: String) -> String {
      switch id {
      case "accessibility": "Agents can click and type in your apps."
      case "screen-recording": "Agents can see the app they work in."
      case "notifications": "Fox tells you when an agent is done or needs you."
      case "full-disk-access": "Agents can read protected folders, such as Mail."
      default: "Only for dictation."
      }
    }

    func show(states: [String: String], control on: Bool, controlReady: Bool, controlHint: String?,
      waiting: String?, plus: Bool, trouble: PermissionTrouble = PermissionTrouble(), trial: Trial = .none, superAgent mode: SuperAgentState, testing: Bool, result: String?, failed: Bool = false, popping: Bool
    ) {
      control.state = on ? .on : .off
      control.isEnabled = controlReady
      control.needsDisplay = true
      controlLine.hint = controlHint
      superAgent.state = mode.switched ? .on : .off
      superAgent.isEnabled = mode.usable && !mode.asking
      superAgent.needsDisplay = true
      superLine.hint = mode.hint.map(NativeStrings.text)
      superLine.waits = mode.waiting
      for row in rows {
        let granted = states[row.id] == "Granted", waits = waiting == row.id && !granted
        lines[row.id]?.grant(granted, popping: popping)
        lines[row.id]?.hint = EnginePermissions.hint(row, state: states[row.id], waits: waits, plus: plus)
          .map { NativeStrings.text($0) }
        lines[row.id]?.waits = waits
        let title = NativeStrings.text(waits || states[row.id] == "Not in the list" ? "Show again"
          : states[row.id] == "Refused" ? "Open System Settings" : "Allow")
        if buttons[row.id]?.title != title { buttons[row.id]?.title = title }
        buttons[row.id]?.setAccessibilityLabel(title + ": " + NativeStrings.text(row.name))
        buttons[row.id]?.isHidden = granted || states[row.id] == "Managed"
      }
      let pendingLists = rows.filter { $0.usesList && states[$0.id] != "Granted" }
      recommendsHelp = pendingLists.contains { waiting == $0.id || states[$0.id] == "Not in the list" }
      help.isHidden = pendingLists.isEmpty
      advice.stringValue = pendingLists.isEmpty ? "" : trouble.advice(plus: plus)
      advice.toolTip = advice.stringValue
      showAdvice()
      let heard = states["notifications"] == "Granted"
      lines["notifications"]?.goesOn = heard && trial != .seen
      (sendTest.isHidden, yes.isHidden, no.isHidden) = (!heard || trial == .asked || trial == .seen, !heard || trial != .asked, !heard || trial != .asked)
      sendTest.isEnabled = trial != .sending
      sendTest.title = NativeStrings.text(trial == .unseen ? "Open System Settings" : trial == .again ? "Try again" : "Send a test")
      if heard {
        lines["notifications"]?.hint = switch trial {
        case .none: nil
        case .sending: NativeStrings.text("Sending a notification…")
        case .asked: NativeStrings.text("Did you see the notification?")
        case .unseen, .again: NativeStrings.text("macOS did not show it.")
        case .seen: NativeStrings.text("Notifications work")
        }
      }
      let first = rows.filter { !Self.extra.contains($0.id) }
      let complete = on && first.allSatisfy { states[$0.id] == "Granted" }
      all.isHidden = complete
      test.isHidden = !complete
      test.isEnabled = !testing
      test.title = NativeStrings.text(failed ? "Try again" : "See it work")
      test.setAccessibilityLabel(test.title)
      note.stringValue = complete ? result ?? NativeStrings.text("Agents can use this Mac now.")
        : NativeStrings.text(!on && first.allSatisfy { states[$0.id] != "Granted" }
          ? "Turns on all five. macOS asks you about each one."
          : "Turns on the rest. macOS asks you about each one.")
    }
  }
#endif
