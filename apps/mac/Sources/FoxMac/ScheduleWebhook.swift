import AppKit
import FoxKit

/// The address that starts a task, with Copy and Rotate.
final class WebhookAddressRow: FormRows {
  private let task: String
  private let base: String?
  private let host: (any ProjectSettingsHost)?
  private lazy var address = field("Webhook URL")
  private let copy: SoftButton, replace: SoftButton
  private let hint: NSTextField, problem: NSTextField
  var pasteboard = NSPasteboard.general
  var replaced: (JSONValue) -> Void = { _ in }

  init?(_ task: JSONValue?, base: String?, host: (any ProjectSettingsHost)?, enabled: Bool, style: Style) {
    guard let id = task?["id"]?.string, let endpoint = task?["webhook"], endpoint["path"]?.string != nil else { return nil }
    self.task = id
    self.base = base
    self.host = host
    copy = SoftButton(NativeStrings.text("Copy"), .second, style: style, height: 26) {}
    replace = SoftButton(NativeStrings.text("Rotate"), .second, style: style, height: 26) {}
    hint = NSTextField(wrappingLabelWithString: "")
    problem = NSTextField(wrappingLabelWithString: "")
    super.init(style)
    address.isEditable = false
    address.font = style.font(-1, mono: true)
    copy.setAccessibilityLabel(NativeStrings.text("Copy webhook URL"))
    replace.setAccessibilityLabel(NativeStrings.text("Rotate this webhook URL?").trimmingCharacters(in: CharacterSet(charactersIn: "?？¿ ")))
    replace.isEnabled = enabled && host != nil
    row("Webhook URL", FormLine([address, copy, replace]))
    for (label, color) in [(hint, style.muted), (problem, style.red)] {
      label.font = style.font(-2)
      label.textColor = color
      label.isSelectable = false
      note(label)
    }
    copy.run = { [weak self] in self?.copyAddress() }
    replace.run = { [weak self] in self?.ask() }
    show(endpoint)
  }
  required init?(coder: NSCoder) { fatalError() }

  static func place(_ endpoint: JSONValue, base: String?) -> (address: String, copyable: Bool, note: String?) {
    let path = endpoint["path"]?.string ?? ""
    if let url = endpoint["url"]?.string { return (url, true, nil) }
    guard let base = base.flatMap(URL.init(string:)), let url = URL(string: path, relativeTo: base)?.absoluteURL else {
      return (path, false, "Link this computer to Fox Connect for a public URL.")
    }
    let host = (url.host() ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    let here = host == "localhost" || host.hasSuffix(".localhost") || host == "::1" || host.hasPrefix("127.")
    return (url.absoluteString, true, here ? "Only this computer can call this address. Link Fox Connect for a public URL."
      : "Works wherever this computer's address is reachable, for example over Tailscale or your own proxy. Link Fox Connect for a public URL.")
  }

  private func show(_ endpoint: JSONValue) {
    let place = Self.place(endpoint, base: base)
    address.stringValue = place.address
    address.toolTip = place.address
    copy.isEnabled = place.copyable
    copy.title = NativeStrings.text("Copy")
    hint.stringValue = place.note.map(NativeStrings.text) ?? ""
    refresh()
  }

  private func copyAddress() {
    pasteboard.clearContents()
    pasteboard.setString(address.stringValue, forType: .string)
    copy.title = NativeStrings.text("Copied")
    superview?.needsLayout = true
    NSAccessibility.post(element: copy, notification: .announcementRequested, userInfo: [
      .announcement: copy.title, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
    Task { [weak self] in
      try? await Task.sleep(for: .seconds(1.5))
      self?.copy.title = NativeStrings.text("Copy")
    }
  }

  private func ask() {
    guard let window else { return }
    GeneralDialog.confirmation(style, title: "Rotate this webhook URL?", message: "The current URL stops working.",
      action: "Rotate", destructive: true) { [weak self] in Task { await self?.rotate() } }.present(on: window)
  }

  func rotate() async {
    guard let host, replace.isEnabled else { return }
    replace.isEnabled = false
    problem.stringValue = ""
    do {
      let answer = try await host.projectSettingsRequest("scheduledTasks.rotateWebhookToken", ["id": .string(task)])
      if let endpoint = answer["task"]?["webhook"] {
        show(endpoint)
        replaced(endpoint)
      }
    } catch {
      problem.stringValue = NativeStrings.text("Could not rotate webhook URL") + ": " + settingsRefusal(error)
      refresh()
    }
    replace.isEnabled = true
  }
}

/// What a webhook skips, joins and checks.
final class WebhookFields: FormRows {
  private final class Filter {
    let path: NSTextField, value: NSTextField, test: Choice, remove: ActionButton
    let top, bottom: FormLine
    init(path: NSTextField, value: NSTextField, test: Choice, remove: ActionButton) {
      self.path = path
      self.value = value
      self.test = test
      self.remove = remove
      top = FormLine([path, remove])
      bottom = FormLine([value, test])
    }
  }

  private static let tests = [("equals", "equals"), ("does not equal", "notEquals"), ("is one of", "in"), ("starts with", "startsWith"), ("exists", "exists")]
  private static let most = 16
  private static let defaultHeader = "x-hub-signature-256", defaultPrefix = "sha256="

  private let saved: JSONValue?
  private let hasSecret: Bool
  private lazy var age = field("Skip requests older than", value: number("maxDeliveryAgeMinutes"), hint: NativeStrings.text("Run every request"))
  private lazy var replay = field("Duplicate request key", value: saved?["dedupe"]?["replayKey"]?.string ?? "", hint: "{{headers.delivery-id}}")
  private lazy var join = field("Coalesce key", value: saved?["dedupe"]?["coalesceKey"]?.string ?? "", hint: "{{body.id}}")
  private lazy var span = field("Coalesce window", value: saved?["dedupe"]?["coalesceWindowSeconds"]?.number.map { String(Int($0)) } ?? "", hint: "120")
  private lazy var header = field("Header", value: saved?["signature"]?["header"]?.string ?? Self.defaultHeader)
  private lazy var prefix = field("Prefix", value: saved?["signature"]?["prefix"]?.string ?? Self.defaultPrefix, hint: NativeStrings.text("None"))
  private lazy var secret = field("Secret", hint: NativeStrings.text(hasSecret ? "Unchanged" : "Shared secret"), secure: true)
  private let encoding: Choice
  private let signed: SettingsSwitch
  private let add: SoftButton
  private let filterHead: FormLine
  private var filters = [Filter]()

  init(_ task: JSONValue?, style: Style) {
    let schedule = task?["schedule"]?["type"]?.string == "webhook" ? task?["schedule"] : nil
    saved = schedule
    hasSecret = schedule != nil && task?["webhook"]?["hasSecret"]?.bool == true
    let signature = schedule?["signature"].flatMap { $0 == .null ? nil : $0 }
    encoding = Choice(NativeStrings.text("Encoding"), ["hex", "base64"], signature?["encoding"]?.string ?? "hex") { _ in }
    signed = SettingsSwitch(NativeStrings.text("Require signature"), on: signature != nil) { _ in }
    add = SoftButton(NativeStrings.text("Add filter"), .second, style: style, height: 26) {}
    filterHead = FormLine([style.label(NativeStrings.text("Filters"), -1, style.muted, .medium), add])
    super.init(style)
    signed.useTheme(style)
    note("Each request runs the prompt. The agent sees only what the prompt names: {{body.path}}, {{headers.name}}, {{query.name}}, {{body}} or {{request}}.")
    row("Skip requests older than", FormLine([age, SettingsUnit("minutes", style: style)]))
    row(nil, filterHead)
    note("Run only when every filter matches. Other requests are logged as filtered. Separate “is one of” values with commas; a value can't contain a comma.")
    row("Duplicate request key", replay)
    note("Requests with the same key run only once within 7 days.")
    row("Coalesce key", join)
    row("Coalesce window", FormLine([span, SettingsUnit("seconds", style: style)]))
    note("Coalescing runs the latest payload once when the window from the first delivery closes. Empty keys run normally.")
    row(nil, FormLine([style.label(NativeStrings.text("Require signature"), -1, style.muted, .medium), signed]))
    note("Reject requests without a valid HMAC-SHA256 signature of the body.")
    let isSigned = { [weak self] in self?.signed.state == .on }
    row("Header", header, when: isSigned)
    row("Prefix", prefix, when: isSigned)
    row("Encoding", encoding, when: isSigned)
    row("Secret", secret, when: isSigned)
    add.run = { [weak self] in
      self?.insert("", "equals", "")
      self?.refresh()
      self?.window?.makeFirstResponder(self?.filters.last?.path)
    }
    signed.change = { [weak self] in self?.refresh() }
    for filter in savedFilters { insert(filter.path, filter.test, filter.value) }
    refresh()
  }
  required init?(coder: NSCoder) { fatalError() }

  private func number(_ key: String) -> String { saved?[key]?.number.map { String(Int($0)) } ?? "" }

  private typealias Entry = (path: String, test: String, value: String)
  private var savedFilters: [Entry] {
    (saved?["filters"]?.elements ?? []).map {
      let list = $0["value"]?.elements.compactMap(\.string) ?? []
      return ($0["path"]?.string ?? "", $0["op"]?.string ?? "equals", list.isEmpty ? $0["value"]?.string ?? "" : list.joined(separator: ", "))
    }
  }

  private func insert(_ path: String, _ test: String, _ value: String) {
    let choice = Choice("", Self.tests.map(\.0), Self.tests.first { $0.1 == test }?.0 ?? Self.tests[0].0) { _ in }
    let remove = style.button("", "trash") {}
    let filter = Filter(path: field("", value: path, hint: "body.action"), value: field("", value: value, hint: "opened"), test: choice, remove: remove)
    choice.useSettingsStyle(style)
    choice.choose = { [weak self, weak filter] _ in
      filter?.value.isHidden = filter?.test.indexOfSelectedItem == Self.tests.count - 1
      self?.refresh()
    }
    filter.value.isHidden = test == "exists"
    remove.imagePosition = .imageOnly
    remove.run = { [weak self, weak filter] in
      guard let self, let filter else { return }
      self.remove([filter.top, filter.bottom])
      filters.removeAll { $0 === filter }
      count()
      refresh()
    }
    row(nil, filter.top)
    row(nil, filter.bottom)
    move(last: 2, behind: filters.last?.bottom ?? filterHead)
    filters.append(filter)
    count()
  }

  private func count() {
    add.isEnabled = filters.count < Self.most
    for (index, filter) in filters.enumerated() {
      let number = String(index + 1)
      filter.path.setAccessibilityLabel(said("Filter %1$@ path", number))
      filter.test.setAccessibilityLabel(said("Filter %1$@ test", number))
      filter.test.toolTip = nil
      filter.value.setAccessibilityLabel(said("Filter %1$@ value", number))
      filter.remove.setAccessibilityLabel(said("Remove filter %1$@", number))
    }
  }

  private static func text(_ field: NSTextField) -> String { field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }

  static func isTemplate(_ text: String) -> Bool {
    let holder = #/\{\{([^{}]*)\}\}/#
    let names = text.matches(of: holder).map { String($0.output.1).trimmingCharacters(in: .whitespacesAndNewlines) }
    let rest = text.replacing(holder, with: "")
    return !names.isEmpty && !rest.contains("{{") && !rest.contains("}}")
      && names.allSatisfy { $0.wholeMatch(of: #/(?:(?:body|headers|query)(?:\.\s*[^.\s][^.]*)*|request)/#) != nil }
  }

  private var entries: [Entry] {
    filters.map { (Self.text($0.path), Self.tests[max(0, $0.test.indexOfSelectedItem)].1, $0.value.stringValue) }
  }

  private static func list(_ text: String) -> [String] {
    text.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
  }

  /// The sentence for the first field that cannot be saved.
  var problem: String? {
    if !Self.text(age).isEmpty, !(Int(Self.text(age)).map((1...1440).contains) ?? false) {
      return said("Enter whole minutes from 1 to %1$@, or leave it blank.", "1440")
    }
    if !Self.text(replay).isEmpty, !Self.isTemplate(Self.text(replay)) { return "Duplicate request key must contain a valid request placeholder." }
    if !Self.text(join).isEmpty, !Self.isTemplate(Self.text(join)) { return "Coalesce key must contain a valid request placeholder." }
    if !Self.text(span).isEmpty, !(Int(Self.text(span)).map((10...3600).contains) ?? false) {
      return "Coalesce window must be whole seconds from 10 to 3600."
    }
    for (index, filter) in entries.enumerated() {
      let named = filter.path.wholeMatch(of: #/(body|headers|query)(\.\s*[^.\s][^.]*)*/#) != nil
      let filled = filter.test != "in" || !Self.list(filter.value).isEmpty
      guard !named || !filled else { continue }
      return said(filter.test == "exists" ? "Filter %1$@ needs a path under body, headers or query."
        : filter.test == "in" ? "Filter %1$@ needs a path under body, headers or query, and at least one value."
        : "Filter %1$@ needs a path under body, headers or query, and a value.", String(index + 1))
    }
    if signed.state == .on, Self.text(header).isEmpty || Self.text(secret).isEmpty && !hasSecret { return "Enter the signature header and secret." }
    return nil
  }

  /// Unchanged filters and keys are left out, so the computer keeps them, unless the task was no webhook before.
  func schedule(whole: Bool) -> JSONValue {
    var fields: [String: JSONValue] = ["type": .string("webhook"), "signature": .null,
      "maxDeliveryAgeMinutes": Int(Self.text(age)).map { .number(Double($0)) } ?? .null]
    if signed.state == .on {
      var signature: [String: JSONValue] = ["header": .string(Self.text(header)), "prefix": .string(prefix.stringValue),
        "encoding": .string(encoding.indexOfSelectedItem == 1 ? "base64" : "hex")]
      if !Self.text(secret).isEmpty { signature["secret"] = .string(Self.text(secret)) }
      fields["signature"] = .object(signature)
    }
    var keys = [String: JSONValue]()
    if !Self.text(replay).isEmpty { keys["replayKey"] = .string(Self.text(replay)) }
    if !Self.text(join).isEmpty { keys["coalesceKey"] = .string(Self.text(join)) }
    if let seconds = Int(Self.text(span)) { keys["coalesceWindowSeconds"] = .number(Double(seconds)) }
    if whole || JSONValue.object(keys) != saved?["dedupe"] ?? .object([:]) { fields["dedupe"] = .object(keys) }
    let now = entries, before = savedFilters
    if whole || now.count != before.count || zip(now, before).contains(where: { $0.path != $1.path || $0.test != $1.test || $0.test != "exists" && $0.value != $1.value }) {
      fields["filters"] = .array(now.map { filter in
        var entry: [String: JSONValue] = ["path": .string(filter.path), "op": .string(filter.test)]
        if filter.test == "in" { entry["value"] = .array(Self.list(filter.value).map(JSONValue.string)) }
        else if filter.test != "exists" { entry["value"] = .string(filter.value) }
        return .object(entry)
      })
    }
    return .object(fields)
  }
}

/// The part of a task that most people leave alone, closed unless it holds a choice.
final class ScheduleAdvanced: FormRows {
  let destination: ScheduleDestination?
  let webhook: WebhookFields
  private let fold: ActionButton
  private var open: Bool
  private var hooked = false

  init(_ task: JSONValue?, destination: ScheduleDestination?, style: Style) {
    self.destination = destination
    webhook = WebhookFields(task, style: style)
    fold = style.button(NativeStrings.text("Advanced"), "chevron.right") {}
    open = task?["schedule"]?["type"]?.string == "webhook" || destination.map { $0.threadMode != "new_thread" } == true
    super.init(style)
    fold.imagePosition = .imageLeading
    fold.alignment = .left
    fold.contentTintColor = style.muted
    fold.font = style.settingsRowFont
    row(nil, fold, height: 26) { [weak self] in self.map { $0.hooked || $0.destination != nil } == true }
    if let destination { nest(destination) { [weak self] in self?.open == true } }
    nest(webhook) { [weak self] in self.map { $0.open && $0.hooked } == true }
    fold.run = { [weak self] in
      self?.open.toggle()
      self?.update()
    }
    update()
  }
  required init?(coder: NSCoder) { fatalError() }

  func show(webhook: Bool) {
    hooked = webhook
    update()
  }

  /// A problem in a closed part opens it.
  func reveal() {
    open = true
    update()
  }

  private func update() {
    fold.image = style.symbol(open ? "chevron.down" : "chevron.right", size: 10)
    fold.setAccessibilityLabel(NativeStrings.text("Advanced"))
    fold.setAccessibilityExpanded(open)
    refresh()
  }
}

/// The last requests of a webhook, and one of them in full.
final class WebhookDeliveries: Surface {
  struct Row {
    let id, title, detail: String
    let failed: Bool
  }

  private let task: String
  private let host: any ProjectSettingsHost
  private let style: Style
  private let scroll = OverlayScroll(), content = Surface()
  private let text = NSTextView.scrollableTextView()
  let note: NSTextField
  private let refresh: SoftButton, leave: SoftButton
  private(set) var rows = [Row]()
  private var buttons = [ActionButton]()
  private var work: Task<Void, Never>?
  private var opened: String?
  var reader: NSTextView { text.documentView as! NSTextView }

  init(_ task: String, host: any ProjectSettingsHost, style: Style) {
    self.task = task
    self.host = host
    self.style = style
    note = NSTextField(wrappingLabelWithString: "")
    refresh = SoftButton(NativeStrings.text("Refresh"), .second, style: style, height: 26) {}
    leave = SoftButton(NativeStrings.text("Back"), .second, style: style, height: 26) {}
    super.init(frame: .zero)
    note.font = style.font(-1)
    note.textColor = style.muted
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = content
    text.drawsBackground = false
    text.borderType = .noBorder
    reader.drawsBackground = false
    reader.isEditable = false
    reader.textContainerInset = NSSize(width: 0, height: 4)
    reader.textContainer?.lineFragmentPadding = 0
    text.isHidden = true
    leave.isHidden = true
    refresh.run = { [weak self] in self?.start { await $0.load() } }
    leave.run = { [weak self] in self?.back() }
    subviews = [scroll, text, note, refresh, leave]
  }
  required init?(coder: NSCoder) { fatalError() }
  deinit { work?.cancel() }

  func start(_ run: @escaping (WebhookDeliveries) async -> Void) {
    work?.cancel()
    work = Task { [weak self] in
      guard let self else { return }
      await run(self)
    }
  }

  static func label(_ delivery: JSONValue) -> String {
    let waits = delivery["pendingWindow"]?.bool == true
    return switch delivery["outcome"]?.string ?? "" {
    case "accepted": NativeStrings.text(waits ? "Opened window" : "Ran")
    case "dispatch_failed": NativeStrings.text("Run failed")
    case "duplicate": NativeStrings.text("Duplicate request")
    case "coalesced": NativeStrings.text("Coalesced")
    case "filtered": NativeStrings.text("Filtered")
    case "rejected_signature": NativeStrings.text("Bad signature")
    case "disabled": NativeStrings.text("Task paused")
    case "rate_limited": NativeStrings.text("Rate limited")
    case "expired": NativeStrings.text("Too old")
    case let other: other.replacingOccurrences(of: "_", with: " ")
    }
  }

  private static func failed(_ delivery: JSONValue) -> Bool { ["dispatch_failed", "rejected_signature"].contains(delivery["outcome"]?.string) }

  func load() async {
    say("Loading deliveries…")
    do {
      let answer = try await host.projectSettingsRequest("scheduledTasks.listWebhookDeliveries", ["id": .string(task), "acceptAnyOutcome": .bool(true)])
      guard !Task.isCancelled else { return }
      rows = (answer["deliveries"]?.elements ?? []).map { delivery in
        let empty = delivery["missingFields"]?.elements.count ?? 0
        return Row(id: delivery["id"]?.string ?? "", title: Self.label(delivery), detail: [
          delivery["method"]?.string, settingsRelativeDate(delivery["receivedAt"]?.string),
          delivery["outcome"]?.string == "filtered" ? delivery["error"]?.string : nil,
          empty == 0 ? nil : said(empty == 1 ? "%1$@ empty placeholder" : "%1$@ empty placeholders", String(empty)),
        ].compactMap { $0 }.joined(separator: " · "), failed: Self.failed(delivery))
      }
      say(rows.isEmpty ? "No requests yet." : "")
    } catch {
      guard !Task.isCancelled else { return }
      rows = []
      say(settingsRefusal(error), failed: true)
    }
    fill()
  }

  func show(_ id: String) async {
    opened = id
    scroll.isHidden = true
    refresh.isHidden = true
    leave.isHidden = false
    say("Loading delivery…")
    do {
      let answer = try await host.projectSettingsRequest("scheduledTasks.getWebhookDelivery",
        ["id": .string(task), "deliveryId": .string(id), "acceptAnyOutcome": .bool(true)])
      guard opened == id, let delivery = answer["delivery"] else { return }
      reader.textStorage?.setAttributedString(words(delivery))
      reader.scroll(.zero)
      text.isHidden = false
      say("")
    } catch {
      if opened == id { say(settingsRefusal(error), failed: true) }
    }
  }

  func back() {
    opened = nil
    text.isHidden = true
    scroll.isHidden = false
    refresh.isHidden = false
    leave.isHidden = true
    say(rows.isEmpty ? "No requests yet." : "")
  }

  private func say(_ words: String, failed: Bool = false) {
    note.stringValue = NativeStrings.text(words)
    note.textColor = failed ? style.red : style.muted
    note.isHidden = words.isEmpty
    needsLayout = true
  }

  private func words(_ delivery: JSONValue) -> NSAttributedString {
    let result = NSMutableAttributedString()
    func add(_ text: String, _ font: NSFont, _ color: NSColor) {
      result.append(NSAttributedString(string: (result.length == 0 ? "" : "\n") + text, attributes: [.font: font, .foregroundColor: color]))
    }
    func part(_ title: String, _ body: String) {
      add("", style.font(-3), style.muted)
      add(NativeStrings.text(title), style.font(-1, .medium), style.text)
      add(body, style.font(-2, mono: true), style.text)
    }
    add(Self.label(delivery), style.font(0, .semibold), Self.failed(delivery) ? style.red : style.text)
    add([delivery["method"]?.string, settingsRelativeDate(delivery["receivedAt"]?.string),
      delivery["signatureVerified"]?.bool == true ? NativeStrings.text("Signature verified") : nil]
      .compactMap { $0 }.joined(separator: " · "), style.font(-2), style.muted)
    if let error = delivery["error"]?.string {
      add(error, style.font(-1), delivery["outcome"]?.string == "filtered" ? style.muted : style.red)
    }
    let waits = delivery["pendingWindow"]?.bool == true
    part(waits ? "Scheduled run" : "Prompt sent to the agent", delivery["renderedPrompt"]?.string
      ?? NativeStrings.text(waits ? "Run scheduled when the window closes; no run started yet." : "No run was started for this request."))
    let missing = delivery["missingFields"]?.elements.compactMap(\.string) ?? []
    if !missing.isEmpty { add(said("Empty placeholders: %1$@", missing.joined(separator: ", ")), style.font(-2), style.muted) }
    part("Headers", (delivery["headers"]?.fields ?? [:]).sorted { $0.key < $1.key }.map { $0.key + ": " + ($0.value.string ?? "") }.joined(separator: "\n"))
    if let query = delivery["query"]?.string, !query.isEmpty { part("Query", query) }
    let body = delivery["body"]?.string ?? ""
    part(delivery["bodyTruncated"]?.bool == true ? "Body (truncated)" : "Body", body.isEmpty ? NativeStrings.text("(empty)") : body)
    return result
  }

  private func fill() {
    content.subviews = []
    buttons = rows.map { row in
      let button = style.button("") { [weak self] in self?.start { await $0.show(row.id) } }
      button.setAccessibilityLabel(row.title + ", " + row.detail)
      let title = style.label(row.title, -1, row.failed ? style.red : style.text, .medium), detail = style.label(row.detail, -2, style.muted)
      detail.toolTip = row.detail
      detail.lineBreakMode = .byTruncatingTail
      for label in [title, detail] { label.setAccessibilityElement(false) }
      button.subviews += [title, detail]
      content.addSubview(button)
      return button
    }
    needsLayout = true
  }

  override func layout() {
    super.layout()
    let list = NSRect(x: 0, y: 0, width: bounds.width, height: max(0, bounds.height - 36))
    scroll.frame = list
    text.frame = list
    put(note, 0, 4, bounds.width, 40)
    for button in [refresh, leave] { put(button, 0, bounds.height - 27, ceil(button.intrinsicContentSize.width), 26) }
    for (index, button) in buttons.enumerated() {
      content.put(button, 0, CGFloat(index) * 44, bounds.width, 42)
      let labels = button.subviews.compactMap { $0 as? NSTextField }
      for (label, y) in zip(labels, [3.0, 21]) { button.put(label, 0, y, bounds.width, 18) }
    }
    content.frame.size = NSSize(width: bounds.width, height: CGFloat(buttons.count) * 44)
  }
}

extension Settings {
  func showDeliveries(_ host: HostPage, task: JSONValue, title: String) {
    guard let window, let server = host.target?.host, let id = task["id"]?.string else { return }
    let form = SettingsForm(workspace.s, title: NativeStrings.text("Deliveries") + " · " + title, verb: "Done", language: workspace.p.language)
    let list = WebhookDeliveries(id, host: server, style: workspace.s)
    form.block(list, height: 360)
    list.start { await $0.load() }
    form.present(on: window) { nil }
  }
}
