import AppKit
import FoxKit

@MainActor
final class SettingsHostState {
  var answers: [String: JSONValue] = [:]
  var failures: [String: String] = [:]
  var configs: [String: Settings.SourceConfig] = [:]
  var loaded = Set<String>()
  var open = Set<String>()
  var write: Task<Void, Never>?
  var polls = false
  var offersEngine = true
  var archivedLimit = 100
  var archiveQuery = ""
  var scheduleProject: String?
  var permissions: [String: String] = [:]
  var provider: String?
  var exactProviderEnvironment: String?
  var requiresExactProvider = false
  #if FOX_STORE_ENGINE
    var storeSignIn: StoreSignIn?
  #endif
  var optionModel: String?
  var toolSource: String?
  var licenses: [LicenseEntry]?
  var askedSignIns = Set<String>()
  var showsAllProcesses = false
  var showsCleanup = false
  struct Reclaim {
    let previousFailure: String?
    let until: Date
    var accepted = false
    var wentOffline = false
  }
  var reclaimingDatabase: [String: Reclaim] = [:]
}

struct HostQuery: Sendable {
  let method: String
  var input: [String: JSONValue] = [:]
  init(_ method: String, _ input: [String: JSONValue] = [:]) {
    self.method = method
    self.input = input
  }
  func key(_ environment: String) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let text = (try? encoder.encode(JSONValue.object(input))).map { String(decoding: $0, as: UTF8.self) } ?? ""
    return environment + "|" + method + "|" + text
  }
}

enum HostPageScope { case none, environment, projects }

@MainActor
struct HostPage {
  unowned let page: Settings
  unowned let rows: SettingsRows
  let scope: SourceControlScope
  let target: Settings.SourceTarget?
  let environments: [Settings.SourceTarget]

  var style: Style { page.workspace.s }
  var state: SettingsHostState { page.hostState }
  var settings: [String: JSONValue] { target.flatMap { scope.configs[$0.id]?.settings } ?? [:] }
  var config: [String: JSONValue] { answer("server.getConfig")?.fields ?? [:] }
  var waiting: Bool { target.map { !state.loaded.contains($0.id) } ?? false }

  var isThisMac: Bool {
    let home = page.workspace.owner?.root.destination
    return home?.local == true && target?.id == home?.environmentID
  }

  func answer(_ method: String, _ input: [String: JSONValue] = [:], on environment: String? = nil) -> JSONValue? {
    (environment ?? target?.id).flatMap { state.answers[HostQuery(method, input).key($0)] }
  }

  func failure(_ method: String, _ input: [String: JSONValue] = [:], on environment: String? = nil) -> String? {
    (environment ?? target?.id).flatMap { state.failures[HostQuery(method, input).key($0)] }
  }

  func can(_ permission: String = "settings:write", on environment: Settings.SourceTarget? = nil) -> Bool {
    guard let target = environment ?? target else { return false }
    return target.host != nil && target.permissions.contains(permission)
  }

  func writeBlock(_ permission: String, on environment: Settings.SourceTarget? = nil) -> String? {
    guard let target = environment ?? target, target.host != nil else { return NativeStrings.text("Computer disconnected") }
    return page.workspace.writeBlock(target.permissions, requiring: permission)
  }

  func call(_ method: String, _ input: [String: JSONValue] = [:], on environment: Settings.SourceTarget? = nil) {
    guard let host = (environment ?? target)?.host else { return }
    page.hostMutation(rows) { _ = try await host.projectSettingsRequest(method, input) }
  }

  func mutate(on environment: Settings.SourceTarget? = nil, failing words: String = "Not saved: %1$@", _ run: @escaping (any ProjectSettingsHost) async throws -> Void) {
    guard let host = (environment ?? target)?.host else { return }
    page.hostMutation(rows, failing: words) { try await run(host) }
  }

  func patch(_ value: [String: JSONValue]) { call("server.updateSettings", ["patch": .object(value)]) }

  func button(
    _ title: String, for object: String, enabled: Bool = true, destructive: Bool = false, reason: String? = nil,
    _ run: @escaping () -> Void
  ) -> ActionButton {
    let button = rows.action(title, for: object, destructive: destructive, run)
    button.isEnabled = enabled && reason == nil
    if let reason {
      button.toolTip = reason
      button.setAccessibilityHelp(reason)
    }
    return button
  }

  func confirm(
    _ title: String, _ message: String, _ action: String, destructive: Bool = true, _ run: @escaping () -> Void
  ) {
    page.confirm(title, message: message, action: action, destructive: destructive, perform: run)
  }

  func field(
    _ label: String, value: String, placeholder: String = "", width: CGFloat = 224, enabled: Bool = true,
    save: @escaping (String) -> Void
  ) -> SettingsField {
    let field = SettingsField(label, value: value, placeholder: placeholder, width: width, style: style, save: save)
    field.isEnabled = enabled
    field.isEditable = enabled
    field.ended = { [weak page] in page?.redrawHostPage() }
    return field
  }

  func number(
    _ label: String, value: Int?, range: ClosedRange<Int>, enabled: Bool = true, save: @escaping (Int) -> Void
  ) -> SettingsField {
    let current = value.map(String.init) ?? ""
    let field = field(label, value: current, placeholder: value == nil ? "Mixed" : "", width: 72, enabled: enabled) { text in
      if let number = Int(text), range.contains(number) { save(number) }
    }
    field.alignment = .right
    field.accepts = { Int($0).map(range.contains) == true }
    return field
  }

  func choice(
    _ label: String, _ options: [(String, String)], selected: String?, width: CGFloat = 176, enabled: Bool = true,
    save: @escaping (String) -> Void
  ) -> SourceSettingsChoice {
    let titles = distinctDisplayNames(options.map(\.0))
    let index = options.firstIndex { $0.1 == selected }
    let missing = index == nil
    let current = index.map { titles[$0] } ?? "Choose…"
    let control = SourceSettingsChoice(label, missing ? [current] + titles : titles, current, width: width) { title in
      if let index = titles.firstIndex(of: title) { save(options[index].1) }
    }
    if missing { control.item(at: 0)?.isEnabled = false }
    control.isEnabled = enabled
    return control
  }

  func toggle(
    _ title: String, _ detail: String = "", on: Bool, enabled: Bool = true, status: String? = nil,
    change: @escaping (Bool) -> Void
  ) {
    rows.item(title, detail, controls: [SettingsSwitch(title, on: on, enabled: enabled, change: change)], status: status)
  }

  func fold(_ title: String, id: String? = nil, targets: [String] = [], _ content: () -> Void) {
    let id = page.page.rawValue + "|" + (id ?? title)
    if let target = page.targetRow, targets.contains(target) { state.open.insert(id) }
    let open = state.open.contains(id)
    let fold = page.sourceDisclosure(title, open: open) { [weak page] in
      guard let page else { return }
      if page.hostState.open.remove(id) == nil { page.hostState.open.insert(id) }
      page.redrawHostPage()
    }
    rows.block(fold, height: 40, target: title)
    if open { content() }
  }

  func number(
    setting key: String, _ title: String, _ detail: String, range: ClosedRange<Int>, default fallback: Int
  ) {
    let values = scope.values(key, default: .number(Double(fallback)))
    let mixed = values.contains { $0 != values.first }
    let current = mixed ? nil : values.first.flatMap(\.number).map { Int($0) } ?? fallback
    var controls: [NSView] = [number(title, value: current, range: range, enabled: scope.reason(key) == nil) {
      scope.save(key, .number(Double($0)))
    }]
    if let reset = scope.reset(key, title, to: .number(Double(fallback))) { controls.insert(reset, at: 0) }
    rows.item(title, detail, controls: controls, status: scope.reason(key))
  }

  func text(
    setting key: String, _ title: String, _ detail: String, placeholder: String, default fallback: String = "",
    width: CGFloat = 224
  ) {
    let values = scope.values(key, default: .string(fallback))
    let mixed = values.contains { $0 != values.first }
    var controls: [NSView] = [field(title, value: mixed ? "" : values.first?.string ?? fallback,
      placeholder: mixed ? "Mixed" : placeholder, width: width, enabled: scope.reason(key) == nil) {
      scope.save(key, .string($0))
    }]
    if let reset = scope.reset(key, title, to: .string(fallback)) { controls.insert(reset, at: 0) }
    rows.item(title, detail, controls: controls, status: scope.reason(key))
  }

  func unavailable(_ title: String, _ reason: String) {
    guard reason != FoxClientError.unknownRequest.localizedDescription else {
      rows.item("Not available on this computer", "Update Fox on that computer to use it.")
      return
    }
    rows.item(title, waiting ? "" : reason, controls: waiting ? [] : [button("Retry", for: title) { [weak page] in page?.render() }])
  }
}

extension Settings {
  var hostScope: HostPageScope {
    switch page {
    case .access, .agents, .tools, .learning, .localModels, .decisionEngine, .permissions, .secrets, .scheduling,
      .diagnostics, .voice: .environment
    case .threads, .worktrees, .maintenance, .labs, .browser: .projects
    default: .none
    }
  }

  func checkOfferedPages() async {
    var offers = [Bool]()
    for host in projectTargets.compactMap(\.host) {
      do {
        _ = try await host.projectSettingsRequest("decisionEngine.status", [:])
        offers.append(true)
      } catch { offers.append(error as? FoxClientError != .unknownRequest) }
    }
    let offered = offers.isEmpty || offers.contains(true)
    guard hostState.offersEngine != offered else { return }
    hostState.offersEngine = offered
    if pageIsAvailable(page) { renderSelection() } else { select(.agents) }
  }

  func showHostPage() {
    let rows = SettingsRows(workspace.s, general: true, sourcePage: true)
    addSubview(rows)
    sourceControl.targetSignature = settingsTargetSignature
    drawHostPage(rows)
    loadHostPage(rows)
  }

  func redrawHostPage() {
    guard let rows = subviews.compactMap({ $0 as? SettingsRows }).first, isHostPage else { return }
    drawHostPage(rows)
  }

  var isHostPage: Bool {
    ![.general, .appearance, .chat, .keyboard, .projects, .sourceControl].contains(page)
  }

  func refreshHostEnvironments() {
    guard isHostPage, sourceControl.targetSignature != settingsTargetSignature,
      let rows = subviews.compactMap({ $0 as? SettingsRows }).first else { return }
    sourceControl.targetSignature = settingsTargetSignature
    for target in projectTargets where target.host == nil {
      hostState.reclaimingDatabase[target.id]?.wentOffline = true
    }
    drawHostPage(rows)
    loadHostPage(rows)
  }

  func hostPage(_ rows: SettingsRows) -> HostPage {
    let targets = projectTargets
    let home = workspace.owner?.root.homeID
    let chosen = page == .computers ? targets.first { $0.id == home } ?? targets.first
      : sourceControl.environment.flatMap { id in targets.first { $0.id == id } }
    let target: SourceTarget?
    if page == .agents, let id = hostState.exactProviderEnvironment, id == sourceControl.environment {
      target = targets.first { $0.id == id }
    } else {
      target = chosen ?? targets.first { $0.host != nil } ?? targets.first
    }
    let single = hostScope != .projects
    let active = (single ? [target].compactMap { $0 } : targets.filter { chosen == nil || $0.id == chosen?.id })
      .filter { $0.host != nil }
    let scope = SourceControlScope(page: self, rows: rows, targets: active, configs: hostState.configs,
      group: hostScope == .projects ? sourceControl.project : nil)
    return HostPage(page: self, rows: rows, scope: scope, target: target, environments: targets)
  }

  func drawHostPage(_ rows: SettingsRows) {
    if let editor = window?.firstResponder as? NSTextView, editor.isFieldEditor,
      let field = editor.delegate as? NSView, field.isDescendant(of: rows) { return }
    let previous = NativeStrings.choice
    NativeStrings.choice = workspace.p.language
    defer { NativeStrings.choice = previous }
    let position = rows.contentView.bounds.minY
    keepingFocus {
      rows.clear()
      hostState.polls = false
      let host = hostPage(rows)
      if hostScope != .none, page != .access || host.environments.count > 1 { settingsScope(rows, single: hostScope == .environment) }
      if hostScope != .none, page != .browser, page != .labs, host.target?.host == nil {
        rows.section("", framed: false, gapAfter: 18)
        rows.item("Computer disconnected", host.target?.label ?? "",
          controls: [host.button("Retry", for: "environment") { [weak self] in self?.render() }])
      }
      buildHostPage(host)
      rows.layoutSubtreeIfNeeded()
      rows.contentView.scroll(to: rows.contentView.constrainBoundsRect(
        NSRect(origin: NSPoint(x: 0, y: position), size: rows.contentView.bounds.size)).origin)
      rows.reflectScrolledClipView(rows.contentView)
    }
    revealSearchTarget(in: rows)
    window?.recalculateKeyViewLoop()
  }

  func loadHostPage(_ rows: SettingsRows, forced: Bool = false) {
    let host = hostPage(rows)
    let connected = host.scope.targets.isEmpty ? [host.target].compactMap { $0 }.filter { $0.host != nil } : host.scope.targets
    guard !connected.isEmpty || hostScope == .none else { return }
    let generation = hostGeneration
    let section = page
    hostTask?.cancel()
    hostTask = Task { [weak self, weak rows] in
      var first = forced
      repeat {
        guard let self, let rows else { return }
        var work: [(ProjectSettingsState.Target, HostQuery)] = []
        let sources = hostScope == .none || section == .scheduling ? projectTargets.filter { $0.host != nil } : connected
        for target in sources {
          work.append((target, HostQuery("server.getConfig")))
          let queries = hostQueries(target)
          if hostScope != .projects || target.id == host.target?.id {
            work += queries.map { (target, $0) }
          } else if section == .maintenance, host.scope.group == nil {
            work += queries.filter { $0.method == "server.getDatabaseStorage" }.map { (target, $0) }
          }
        }
        var changed = first
        await withTaskGroup(of: (String, String, JSONValue?, String?).self) { group in
          for (target, query) in work {
            guard let server = target.host else { continue }
            group.addTask {
              do {
                return (target.id, query.key(target.id), try await server.projectSettingsRequest(query.method, query.input), nil)
              } catch { return (target.id, query.key(target.id), nil, error.localizedDescription) }
            }
          }
          for await (id, key, value, failure) in group {
            guard !Task.isCancelled, hostGeneration == generation, page == section else { continue }
            if accept(id, key: key, value: value, failure: failure) { drawHostPage(rows) }
          }
        }
        guard !Task.isCancelled, hostGeneration == generation, page == section else { return }
        for target in connected where hostState.loaded.insert(target.id).inserted { changed = true }
        if changed { drawHostPage(rows) }
        first = false
        guard hostState.polls else { return }
        try? await Task.sleep(for: .seconds(1.5))
      } while !Task.isCancelled
    }
  }

  private func accept(_ environment: String, key: String, value: JSONValue?, failure: String?) -> Bool {
    var changed = hostState.answers[key] != value && value != nil || hostState.failures[key] != failure
    if let value { hostState.answers[key] = value }
    if key == HostQuery("server.getDatabaseStorage").key(environment),
      let pending = hostState.reclaimingDatabase[environment], pending.accepted,
      pending.until <= .now || (value != nil && pending.wentOffline)
        || value?["reclaimFailure"]?.string.map({ $0 != pending.previousFailure }) == true {
      hostState.reclaimingDatabase[environment] = nil
      changed = true
    }
    hostState.failures[key] = failure
    if changed, key == HostQuery("server.getConfig").key(environment), let value {
      var config = value.decode(SourceConfig.self)
      config?.textGeneratorProviders = hostState.configs[environment]?.textGeneratorProviders
      hostState.configs[environment] = config
    }
    return changed
  }

  static func refusal(_ error: Error, words: String = "Not saved: %1$@") -> String {
    error as? FoxClientError == .disconnected ? NativeStrings.text("Not saved. Check the connection and try again.")
      : said(words, settingsRefusal(error))
  }

  /// Keeps an answer that changed without a new read, so the page and the next dialog do not show the old one.
  func hostChange(_ method: String, on environment: String, _ change: (JSONValue) -> JSONValue) {
    let key = HostQuery(method).key(environment)
    guard let value = hostState.answers[key] else { return }
    hostState.answers[key] = change(value)
    redrawHostPage()
  }

  func hostMutation(_ rows: SettingsRows, failing words: String = "Not saved: %1$@", refreshOnSuccess: Bool = true,
    _ run: @escaping () async throws -> Void
  ) {
    let previous = hostState.write
    let generation = hostGeneration
    notice.stringValue = ""
    needsLayout = true
    hostState.write = Task { [weak self, weak rows] in
      await previous?.value
      var refusal: Error?
      do { try await run() } catch { refusal = error }
      guard let self, let rows, hostGeneration == generation else { return }
      if let refusal {
        notice.stringValue = Self.refusal(refusal, words: words)
        NSAccessibility.post(element: notice, notification: .announcementRequested, userInfo: [
          .announcement: notice.stringValue, .priority: NSAccessibilityPriorityLevel.high.rawValue,
        ])
        needsLayout = true
      }
      if refreshOnSuccess || refusal != nil { loadHostPage(rows, forced: true) }
    }
  }

  func confirm(
    _ title: String, message: String, action: String, destructive: Bool = false,
    perform: @escaping () -> Void = {}
  ) {
    guard let window, window.attachedSheet == nil else { return }
    GeneralDialog.confirmation(workspace.s, title: title, message: message, action: action,
      destructive: destructive, language: workspace.p.language, perform: perform).present(on: window)
  }

  func warmHostSettings() {
    for target in projectTargets where target.host != nil && hostState.configs[target.id] == nil {
      Task { [weak self] in
        let value = try? await target.host?.projectSettingsRequest("server.getConfig", [:])
        guard let self, let value, hostState.configs[target.id] == nil else { return }
        _ = accept(target.id, key: HostQuery("server.getConfig").key(target.id), value: value, failure: nil)
      }
    }
  }
}

protocol SettingsSized: NSView { var settingsWidth: CGFloat { get } }

final class SettingsActions: NSView, SettingsSized {
  private let buttons: [ActionButton]
  private static func width(_ button: ActionButton) -> CGFloat { button.intrinsicContentSize.width + (button is SoftButton ? 0 : 14) }
  var settingsWidth: CGFloat { buttons.reduce(CGFloat(buttons.count - 1) * 8) { $0 + Self.width($1) } }
  override var intrinsicContentSize: NSSize { NSSize(width: settingsWidth, height: 26) }
  override var isFlipped: Bool { true }

  init(_ buttons: [ActionButton]) {
    self.buttons = buttons
    super.init(frame: .zero)
    buttons.forEach(addSubview)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    var x: CGFloat = 0
    for button in buttons {
      button.frame = NSRect(x: x, y: 0, width: Self.width(button), height: bounds.height)
      x += button.frame.width + 8
    }
  }
}

final class SettingsUnit: NSTextField, SettingsSized {
  let settingsWidth: CGFloat

  init(_ text: String, style: Style) {
    let text = NativeStrings.text(text)
    settingsWidth = ceil((text as NSString).size(withAttributes: [.font: style.settingsRowFont]).width) + 4
    super.init(frame: .zero)
    stringValue = text
    font = style.settingsRowFont
    textColor = style.muted
    isEditable = false
    isBordered = false
    drawsBackground = false
  }

  required init?(coder: NSCoder) { fatalError() }
}

final class SettingsField: NSTextField, NSTextFieldDelegate, SettingsSized {
  let settingsWidth: CGFloat
  var ended: (() -> Void)?
  var accepts: (String) -> Bool = { _ in true }
  private let initial: String
  private let save: (String) -> Void

  init(_ label: String, value: String, placeholder: String, width: CGFloat, style: Style, save: @escaping (String) -> Void) {
    settingsWidth = width
    initial = value
    self.save = save
    super.init(frame: .zero)
    cell = ProjectNameCell(textCell: value)
    stringValue = value
    placeholderAttributedString = NSAttributedString(string: NativeStrings.text(placeholder), attributes: [
      .foregroundColor: style.muted, .font: style.settingsRowFont,
    ])
    delegate = self
    font = style.settingsRowFont
    textColor = style.text
    isBezeled = false
    isBordered = false
    drawsBackground = false
    isEditable = true
    isSelectable = true
    cell?.isScrollable = true
    cell?.usesSingleLineMode = true
    (cell as? NSTextFieldCell)?.sendsActionOnEndEditing = false
    paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    setAccessibilityLabel(label)
  }

  required init?(coder: NSCoder) { fatalError() }

  func controlTextDidEndEditing(_ notification: Notification) {
    let text = stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    if !accepts(text) { stringValue = initial }
    else if text != initial { save(text) }
    let ended = ended
    DispatchQueue.main.async { ended?() }
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    if selector == #selector(NSResponder.cancelOperation(_:)) {
      textView.string = initial
      stringValue = initial
      window?.makeFirstResponder(nil)
      return true
    }
    if selector == #selector(NSResponder.insertNewline(_:)) {
      window?.makeFirstResponder(nil)
      return true
    }
    return false
  }
}

extension NSControl {
  var takesSettingsFocus: Bool {
    guard isEnabled, !isHiddenOrHasHiddenAncestor else { return false }
    return sequence(first: superview, next: { $0?.superview }).contains { $0 is SettingsRows }
  }
}
