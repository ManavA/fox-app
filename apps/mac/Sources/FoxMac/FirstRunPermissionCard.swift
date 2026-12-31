#if !FOX_STORE
  import AppKit

  @MainActor final class FirstRunPermissionCard: Surface {
    static let order = ["accessibility", "screen-recording", "notifications", "microphone"]
    let rows: [EnginePermissions.Row]
    private let style: Style
    private let card: SoftCard
    private var lines = [String: FirstRunPermissionRow]()
    private let control = SettingsSwitch()
    private let controlLine: FirstRunPermissionRow
    private let note: NSTextField
    private let all: SoftButton
    private let test: SoftButton

    init(
      _ style: Style, rows: [EnginePermissions.Row], allow: @escaping (String) -> Void,
      control change: @escaping (Bool) -> Void, allowAll: @escaping () -> Void, test run: @escaping () -> Void
    ) {
      self.style = style
      self.rows = rows
      card = SoftCard(style)
      control.useTheme(style)
      controlLine = FirstRunPermissionRow(style, symbol: "cursorarrow.rays", hue: .indigo,
        name: NativeStrings.text("Agents may use this Mac"),
        reason: NativeStrings.text("They see the screen and use your apps until you quit Fox."), trailing: control)
      note = style.softLabel("", 11, muted: true)
      all = SoftButton(NativeStrings.text("Allow all"), style: style, height: 24, action: allowAll)
      test = SoftButton(NativeStrings.text("See it work"), style: style, height: 24, action: run)
      super.init(frame: .zero)
      control.setAccessibilityLabel(NativeStrings.text("Agents may use this Mac"))
      control.change = { [weak self] in
        guard let self else { return }
        change(self.control.state == .on)
      }
      card.add(controlLine, height: FirstRunMeasures.permissionRow)
      for row in rows {
        let look: (String, SoftHue) = switch row.id {
        case "accessibility": ("accessibility", .blue)
        case "screen-recording": ("rectangle.inset.filled.badge.record", .red)
        case "notifications": ("bell.badge.fill", .pink)
        default: ("mic.fill", .orange)
        }
        let button = SoftButton(NativeStrings.text("Allow"), style: style, height: 24) { allow(row.id) }
        button.setAccessibilityLabel(NativeStrings.text("Allow") + ": " + row.name)
        let line = FirstRunPermissionRow(style, symbol: look.0, hue: look.1, name: row.name,
          reason: NativeStrings.text(Self.reason(row.id)), trailing: button)
        lines[row.id] = line
        card.add(line, height: FirstRunMeasures.permissionRow)
      }
      let space = Surface()
      space.setContentHuggingPriority(.init(1), for: .horizontal)
      note.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
      let foot = NSStackView(views: [note, space, all, test])
      foot.alignment = .centerY
      card.add(foot, height: FirstRunMeasures.foot)
      card.translatesAutoresizingMaskIntoConstraints = false
      addSubview(card)
      NSLayoutConstraint.activate([
        card.topAnchor.constraint(equalTo: topAnchor), card.bottomAnchor.constraint(equalTo: bottomAnchor),
        card.leadingAnchor.constraint(equalTo: leadingAnchor), card.trailingAnchor.constraint(equalTo: trailingAnchor),
      ])
    }

    required init?(coder: NSCoder) { fatalError() }

    private static func reason(_ id: String) -> String {
      switch id {
      case "accessibility": "Agents can click and type in your apps."
      case "screen-recording": "Agents can see the app they work in."
      case "notifications": "Fox tells you when an agent is done or needs you."
      default: "Only for dictation."
      }
    }

    func show(states: [String: String], control on: Bool, controlReady: Bool, controlHint: String?,
      testing: Bool, result: String?, popping: Bool
    ) {
      control.state = on ? .on : .off
      control.isEnabled = controlReady
      control.needsDisplay = true
      controlLine.hint = controlHint
      for (id, line) in lines { line.grant(states[id] == "Granted", popping: popping) }
      let complete = on && rows.allSatisfy { states[$0.id] == "Granted" }
      all.isHidden = complete
      test.isHidden = !complete
      test.isEnabled = !testing
      note.stringValue = complete ? result ?? NativeStrings.text("Everything is allowed.")
        : NativeStrings.text("You can change this later in Settings.")
    }
  }

  @MainActor final class FirstRunPermissionRow: Surface {
    private let reason: NSTextField
    private let standard: String
    private let trailing: NSView
    private let check = NSImageView()
    private(set) var granted = false
    var hint: String? { didSet { reason.stringValue = hint ?? standard } }

    init(_ style: Style, symbol: String, hue: SoftHue, name: String, reason text: String, trailing: NSView) {
      standard = text
      self.trailing = trailing
      reason = style.softLabel(text, 11, muted: true)
      super.init(frame: .zero)
      let title = style.softLabel(name, 13, .medium)
      let words = NSStackView(views: [title, reason])
      words.orientation = .vertical
      words.alignment = .leading
      words.spacing = 1
      for label in [title, reason] { label.setContentCompressionResistancePriority(.init(400), for: .horizontal) }
      check.image = NSImage(systemSymbolName: "checkmark.circle.fill", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 18, weight: .semibold))
      check.contentTintColor = style.green
      check.wantsLayer = true
      check.isHidden = true
      check.setAccessibilityElement(true)
      check.setAccessibilityLabel(name + ": " + NativeStrings.text("Allowed"))
      let tile = SoftTile(symbol, hue, side: 30, style: style)
      for view in [tile, words, trailing, check] {
        view.translatesAutoresizingMaskIntoConstraints = false
        addSubview(view)
        view.centerYAnchor.constraint(equalTo: centerYAnchor).isActive = true
      }
      NSLayoutConstraint.activate([
        tile.leadingAnchor.constraint(equalTo: leadingAnchor),
        words.leadingAnchor.constraint(equalTo: tile.trailingAnchor, constant: 12),
        words.trailingAnchor.constraint(lessThanOrEqualTo: trailing.leadingAnchor, constant: -12),
        trailing.trailingAnchor.constraint(equalTo: trailingAnchor),
        check.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -4),
      ])
    }

    required init?(coder: NSCoder) { fatalError() }

    func grant(_ value: Bool, popping: Bool) {
      let fresh = value && !granted
      granted = value
      trailing.isHidden = value
      check.isHidden = !value
      if fresh && popping {
        FirstRunMotion.pop(check)
        NSAccessibility.post(element: check, notification: .announcementRequested,
          userInfo: [.announcement: check.accessibilityLabel() ?? ""])
      }
    }
  }
#endif
