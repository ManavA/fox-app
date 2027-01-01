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
    private let note: NSTextField
    private let all: SoftButton
    private let test: SoftButton

    init(
      _ style: Style, rows: [EnginePermissions.Row], allow: @escaping (String) -> Void,
      control change: @escaping (Bool) -> Void, allowAll: @escaping () -> Void,
      superAgent turn: @escaping (Bool) -> Void, test run: @escaping () -> Void
    ) {
      self.style = style
      self.rows = rows
      card = SoftCard(style)
      second = SoftCard(style)
      superAgent.useTheme(style)
      control.useTheme(style)
      controlLine = FirstRunRow(style, symbol: "cursorarrow.rays", hue: .indigo,
        name: NativeStrings.text("Agents may use this Mac"),
        reason: NativeStrings.text("They see the screen and use your apps until you quit Fox."), trailing: control)
      superLine = FirstRunRow(style, symbol: "bolt.fill", hue: .orange, name: NativeStrings.text("Super agent mode"),
        reason: NativeStrings.text(SuperAgentState.summary), trailing: superAgent)
      note = style.softLabel("", 11, muted: true)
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
        let line = FirstRunRow(style, symbol: look.0, hue: look.1, name: NativeStrings.text(row.name),
          reason: NativeStrings.text(Self.reason(row.id)), trailing: button)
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
      for card in [card, second] {
        card.translatesAutoresizingMaskIntoConstraints = false
        addSubview(card)
      }
      NSLayoutConstraint.activate([
        card.topAnchor.constraint(equalTo: topAnchor),
        second.topAnchor.constraint(equalTo: card.bottomAnchor, constant: 10), second.bottomAnchor.constraint(equalTo: bottomAnchor),
        second.leadingAnchor.constraint(equalTo: leadingAnchor), second.trailingAnchor.constraint(equalTo: trailingAnchor),
        card.leadingAnchor.constraint(equalTo: leadingAnchor), card.trailingAnchor.constraint(equalTo: trailingAnchor),
      ])
    }

    required init?(coder: NSCoder) { fatalError() }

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
      waiting: String?, plus: Bool, superAgent mode: SuperAgentState, testing: Bool, result: String?, popping: Bool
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
        let title = NativeStrings.text(waits || states[row.id] == "Not in the list" ? "Show again" : "Allow")
        if buttons[row.id]?.title != title { buttons[row.id]?.title = title }
        buttons[row.id]?.setAccessibilityLabel(title + ": " + NativeStrings.text(row.name))
      }
      let first = rows.filter { !Self.extra.contains($0.id) }
      let complete = on && first.allSatisfy { states[$0.id] == "Granted" }
      all.isHidden = complete
      test.isHidden = !complete
      test.isEnabled = !testing
      note.stringValue = complete ? result ?? NativeStrings.text("Agents can use this Mac now.")
        : NativeStrings.text(!on && first.allSatisfy { states[$0.id] != "Granted" }
          ? "Turns on all five. macOS asks you about each one."
          : "Turns on the rest. macOS asks you about each one.")
    }
  }
#endif
