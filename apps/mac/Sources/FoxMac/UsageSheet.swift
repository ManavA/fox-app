import AppKit
import FoxKit

struct UsagePlace {
  let source: PageSource
  let providers: [Provider]
  let limits: () async -> [NativeUsageSource]
  let access: (String, String, Bool) async throws -> Void
  let refreshProviders: () async -> Void
}

final class UsageSheet: Surface {
  private(set) var s: Style
  private weak var workspace: Workspace?
  private let places: () -> [UsagePlace]
  private let cache: PageCache?
  let card = Surface()
  private let title: NSTextField
  private var tools = [PageControl](), periods = [PageControl]()
  private let rule = Surface()
  let content = PageScroll()
  private(set) var answers = [(id: String, name: String, report: UsageReport)]()
  private var errors = [(name: String, message: String)]()
  private var limitSources = [String: [NativeUsageSource]]()
  private var choices = [String: Bool]()
  private var skipped = false
  private var problem: String?
  private var busy = false
  private var task: Task<Void, Never>?
  private var chosenPlaces: Set<String>?
  private var byTime = false
  private var model: (provider: String, name: String)?
  private var priceNote: String?
  private var priceFields = [NSTextField]()
  var closed: (() -> Void)?

  var metric: String {
    didSet {
      guard metric != oldValue else { return }
      workspace?.root.p.usageMetric = metric
      workspace?.root.changed?()
      model = nil
      build()
    }
  }
  var days: Int {
    didSet {
      guard days != oldValue else { return }
      workspace?.root.p.usageReportDays = days
      workspace?.root.changed?()
      restore()
      load()
    }
  }
  private var muted: Set<String> {
    didSet {
      workspace?.root.p.usageHiddenProviders = muted.isEmpty ? nil : muted.sorted()
      workspace?.root.changed?()
      build()
    }
  }

  init(_ style: Style, workspace: Workspace?, places: @escaping () -> [UsagePlace], cache: PageCache?) {
    s = style
    self.workspace = workspace
    self.places = places
    self.cache = cache
    metric = workspace?.root.p.usageMetric ?? "limits"
    days = [1, 7, 30, 90].contains(workspace?.root.p.usageReportDays ?? 0) ? workspace?.root.p.usageReportDays ?? 30 : 30
    muted = Set(workspace?.root.p.usageHiddenProviders ?? [])
    title = style.label("Usage", 1, style.text, .semibold)
    super.init(frame: .zero)
    card.setAccessibilityRole(.group)
    card.setAccessibilityLabel("Usage")
    content.maximum = 980
    content.column.padding = 16
    addSubview(card)
    restore()
    build()
  }
  required init?(coder: NSCoder) { fatalError() }

  override var acceptsFirstResponder: Bool { true }
  override func mouseDown(with event: NSEvent) {
    if !card.frame.contains(convert(event.locationInWindow, from: nil)) { close() }
  }
  override func scrollWheel(with event: NSEvent) {}

  private(set) var offline = false

  func close() {
    task?.cancel()
    removeFromSuperview()
    closed?()
  }

  func apply(_ style: Style) { s = style; build() }

  private struct Stored: Codable { let id, name: String; let report: UsageReport }
  private func restore() {
    let held: [Stored] = cache?.load("usage-\(days)") ?? []
    answers = held.map { ($0.id, $0.name, $0.report) }
  }

  func load(refresh: Bool = false) {
    task?.cancel()
    busy = true
    build()
    let window = UsageWindow(days: days), days = days
    task = Task { [weak self] in
      guard let places = self?.places() else { return }
      var next = [(id: String, name: String, report: UsageReport)](), failed = [(name: String, message: String)]()
      for place in places {
        let id = place.source.id ?? "home"
        if refresh { await place.refreshProviders() }
        do {
          let report: UsageReport = try await place.source.host.page("server.getUsageSummary", window.input(refresh: refresh))
          next.append((id, place.source.name, report))
        } catch { failed.append((place.source.name, pageMessage(error))) }
        guard let self, !Task.isCancelled else { return }
        limitSources[id] = await place.limits()
      }
      guard let self, !Task.isCancelled else { return }
      if !next.isEmpty || failed.isEmpty { answers = next }
      offline = places.isEmpty
      errors = offline ? [("This computer", workspace?.root.waitingWords() ?? "Not connected.")] : failed
      busy = false
      if failed.isEmpty, !next.isEmpty { cache?.save(next.map { Stored(id: $0.id, name: $0.name, report: $0.report) }, as: "usage-\(days)") }
      build()
      if next.contains(where: \.report.refreshing) {
        try? await Task.sleep(for: .seconds(3))
        if !Task.isCancelled, superview != nil { load() }
      }
    }
  }

  private var requests: [(place: String, name: String, request: UsageReport.Request)] {
    answers.flatMap { answer in (answer.report.accessRequests ?? []).map { (answer.id, answer.name, $0) } }
  }
  var asking: Bool { !skipped && !requests.isEmpty }

  private func text(_ value: String, _ delta: CGFloat = -1, _ color: NSColor? = nil, _ weight: NSFont.Weight = .regular) -> PageNote {
    .make(value, s.font(delta, weight), color ?? s.text)
  }

  func build() {
    appearance = s.appearance
    paint(NSColor.black.withAlphaComponent(s.dark ? 0.5 : 0.28))
    card.paint(s.canvas, s.corner(Measures.cardRadius), s.windowLine)
    rule.paint(s.windowLine)
    title.font = s.font(1, .semibold)
    title.textColor = s.text
    let place = content.contentView.bounds.origin
    card.subviews = []
    let computers = PageControl(s, placeWords, look: .quiet) {}
    computers.disclosure = true
    computers.run = { [weak self, weak computers] in if let self, let computers { computers.drop(placeMenu()) } }
    let agents = PageControl(s, agentWords, look: .quiet) {}
    agents.disclosure = true
    agents.run = { [weak self, weak agents] in if let self, let agents { agents.drop(agentMenu()) } }
    let segments = [("cost", "Cost"), ("tokens", "Tokens"), ("limits", "Limits")].map { value, name in
      let one = PageControl(s, name, look: .quiet) { [weak self] in self?.metric = value }
      one.on = metric == value
      return one
    }
    let refresh = PageControl.icon(s, "Refresh usage", "arrow.clockwise") { [weak self] in self?.load(refresh: true) }
    refresh.isEnabled = !busy
    let shut = PageControl.icon(s, "Close usage", "xmark") { [weak self] in self?.close() }
    tools = asking ? [shut] : [computers, agents] + segments + [refresh, shut]
    periods = asking || metric == "limits" ? [] : [(1, "Past 24h"), (7, "7 days"), (30, "30 days"), (90, "90 days")].map { value, name in
      let one = PageControl(s, name, look: .quiet) { [weak self] in self?.days = value }
      one.on = days == value
      return one
    }
    ([title, rule, content] + periods + tools).forEach(card.addSubview)
    content.column.clear()
    if asking { buildQuestion() }
    else if metric == "limits" { buildLimits() }
    else { buildReport() }
    needsLayout = true
    content.needsLayout = true
    layoutSubtreeIfNeeded()
    content.contentView.scroll(to: place)
  }

  private var placeWords: String {
    guard let chosenPlaces, chosenPlaces.count < answers.count else { return "All computers" }
    return chosenPlaces.count == 1 ? answers.first { chosenPlaces.contains($0.id) }?.name ?? "1 computer" : "\(chosenPlaces.count) computers"
  }
  private var known: [String] {
    let spent: [String] = answers.flatMap { $0.report.buckets.map(\.provider) }
    let limited: [String] = places().flatMap(\.providers).filter { $0.usageLimits != nil }.map { $0.driver == "claudeAgent" ? "claude" : $0.driver }
    let found = Set(spent + limited)
    return found.sorted { UsageText.name($0) < UsageText.name($1) }
  }
  private var agentWords: String {
    let shown = known.filter { !muted.contains($0) }
    return shown.count == known.count ? "All agents" : shown.count == 1 ? UsageText.name(shown[0]) : "\(shown.count) agents"
  }
  func placeMenu() -> NSMenu {
    let menu = pageMenu(s)
    menu.chatAction("All computers") { [weak self] in self?.chosenPlaces = nil; self?.build() }
    menu.items.last?.state = chosenPlaces == nil ? .on : .off
    menu.addItem(.separator())
    for answer in answers {
      menu.chatAction(answer.name) { [weak self] in
        guard let self else { return }
        var next = chosenPlaces ?? []
        if !next.insert(answer.id).inserted { next.remove(answer.id) }
        chosenPlaces = next.isEmpty ? nil : next
        build()
      }
      menu.items.last?.state = chosenPlaces?.contains(answer.id) == true ? .on : .off
    }
    return menu
  }
  func agentMenu() -> NSMenu {
    let menu = pageMenu(s)
    menu.chatAction("All agents") { [weak self] in self?.muted = [] }
    menu.items.last?.state = muted.isEmpty ? .on : .off
    menu.addItem(.separator())
    for provider in known {
      menu.chatAction(UsageText.name(provider)) { [weak self] in
        guard let self else { return }
        if !muted.insert(provider).inserted { muted.remove(provider) }
      }
      menu.items.last?.state = muted.contains(provider) ? .off : .on
      menu.items.last?.image = s.providerIcon(driver: UsageText.driver(provider), name: UsageText.name(provider))
    }
    return menu
  }

  private func buildQuestion() {
    let column = content.column
    column.add(text("Show agent usage?", 5, nil, .semibold), gap: 12)
    column.add(text("Fox reads these from each agent, system-wide. Pick which agents to allow.", -1, s.muted), gap: 6)
    var last: String?
    let several = Set(requests.map(\.place)).count > 1
    for (place, name, request) in requests {
      if several, last != place { column.add(text(name, -2, s.muted, .medium), gap: 16); last = place }
      let key = place + "\0" + request.instanceId
      let row = UsageAccessRow(s, request, on: choices[key] ?? true) { [weak self] in
        self?.choices[key] = $0
        self?.build()
      }
      column.add(row, gap: 8)
    }
    if let problem { column.add(text(problem, -1, s.red), gap: 10) }
    let deny = PageControl(s, "Don't allow") { [weak self] in self?.answer(false) }
    let allow = PageControl(s, busy ? "Saving…" : "Allow", look: .primary) { [weak self] in self?.answer(true) }
    allow.isEnabled = !busy && requests.contains { choices[$0.place + "\0" + $0.request.instanceId] ?? true }
    column.add(PageFlow([deny, allow], gap: 8), gap: 18)
  }

  func answer(_ allow: Bool) {
    guard !busy else { return }
    let asked = requests, places = places()
    busy = true
    problem = nil
    build()
    Task { [weak self] in
      guard let self else { return }
      var failed = false
      for (id, _, request) in asked {
        guard let place = places.first(where: { ($0.source.id ?? "home") == id }) else { continue }
        do { try await place.access(request.instanceId, request.driver, allow && choices[id + "\0" + request.instanceId] ?? true) }
        catch { failed = true }
      }
      busy = false
      if failed { problem = "Could not save usage access"; build() } else { skipped = true; load(refresh: true) }
    }
  }

  private var shownAnswers: [(id: String, name: String, report: UsageReport)] {
    answers.filter { chosenPlaces?.contains($0.id) ?? true }
  }
  static func color(_ provider: String, _ s: Style) -> NSColor {
    provider == "codex" ? s.text : provider == "grok" ? s.text.withAlphaComponent(0.72) : UsageText.colors[provider].map { NSColor(rgb: $0) } ?? s.accent
  }

  private func buildReport() {
    let column = content.column, counting = metric == "tokens"
    let window = UsageWindow(days: days)
    if busy { column.add(text(answers.isEmpty ? "Reading usage…" : "Updating…", -2, s.muted)) }
    let totals = UsageTotals(shownAnswers.map { ($0.name, $0.report) }, window: window, hidden: muted, model: model)
    notes(totals)
    guard !answers.isEmpty || !busy else { return }
    if let model { buildModel(model, totals, counting, window); return }
    guard totals.cost > 0 || totals.tokens.total > 0 else {
      column.add(PageEmpty(s, symbol: "chart.bar", "No activity in this window.", "Pick a longer period, or start a chat."), gap: 40)
      return
    }
    let front = UsageFront()
    front.head.add(text(counting ? UsageText.tokens(totals.tokens.total) : UsageText.usd(totals.cost), 18, nil, .semibold))
    front.head.add(text("\(totals.sessions.formatted()) \(totals.sessions == 1 ? "session" : "sessions") · " + (counting ? "Processed tokens" : "API estimate"), -1, s.muted), gap: 2)
    let whole = counting ? Double(totals.tokens.total) : totals.cost
    let makers = totals.ranked(totals.providers, tokens: counting)
    for (index, row) in makers.enumerated() {
      let part = whole == 0 ? 0 : (counting ? Double(row.tokens.total) : row.cost) / whole
      let cost = row.costKnown ? UsageText.usd(row.cost) : "Unpriced", tokens = UsageText.tokens(row.tokens.total)
      front.head.add(UsageMakerRow(s, row.provider, sessions: row.sessions, amount: counting ? tokens : cost,
        detail: UsageText.percent(part) + (counting ? " of tokens · " + cost : " of cost · " + tokens + " tokens")), gap: index == 0 ? 14 : 8)
    }
    front.body.add(text((window.hourly ? "Hourly " : "Daily ") + (counting ? "processed tokens" : "cost"), -1, nil, .medium))
    front.body.add(UsageChart(s, totals.periods, makers.map(\.provider), counting: counting, hourly: window.hourly), gap: 8)
    column.add(front, gap: 6)
    buildFigures(totals)
    buildParts(totals, counting)
    column.add(PageFlow([s.label("Breakdown", 0, s.text, .semibold)] + [(false, "Model"), (true, window.hourly ? "Hour" : "Day")].map { value, name in
      let one = PageControl(s, name, look: .quiet) { [weak self] in self?.byTime = value; self?.build() }
      one.on = byTime == value
      return one
    }), gap: 22)
    if byTime {
      let rows = totals.periods.reversed().filter { $0.total(tokens: true) > 0 || $0.total(tokens: false) > 0 }
      column.add(UsageTable(s, [window.hourly ? "Hour" : "Day"] + makers.map { UsageText.name($0.provider) } + ["Total", "Tokens"], rows.map { period in
        let day = window.hourly ? period.date.formatted(.dateTime.month(.abbreviated).day().hour()) : period.date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
        return .init(cells: [day] + makers.map { counting ? UsageText.tokens(Int(period.value($0.provider, tokens: true))) : UsageText.usd(period.value($0.provider, tokens: false)) }
          + [UsageText.usd(period.total(tokens: false)), UsageText.tokens(Int(period.total(tokens: true)))])
      }) { _ in }, gap: 8)
    } else {
      let rows = totals.ranked(totals.models, tokens: counting)
      column.add(UsageTable(s, ["Model", "Cost", "Share", "Tokens"], rows.map { row in
        let part = whole == 0 ? 0 : (counting ? Double(row.tokens.total) : row.cost) / whole
        return .init(cells: [row.model ?? "", row.costKnown ? UsageText.usd(row.cost) : "Unpriced", UsageText.percent(part), UsageText.tokens(row.tokens.total)],
          icon: s.providerIcon(driver: UsageText.driver(row.provider), name: UsageText.name(row.provider)), share: part, color: Self.color(row.provider, s))
      }) { [weak self] index in
        self?.model = (rows[index].provider, rows[index].model ?? "")
        self?.priceNote = nil
        self?.build()
        self?.content.contentView.scroll(to: .zero)
      }, gap: 8)
    }
  }

  private func notes(_ totals: UsageTotals) {
    let column = content.column
    for one in errors { column.add(text("\(one.name): \(one.message)", -2, s.amber), gap: 8) }
    for answer in shownAnswers {
      for source in answer.report.sources where source.status == "failed" {
        if let message = source.message { column.add(text("\(answer.name): \(message)", -2, s.amber), gap: 6) }
      }
    }
    if !totals.outdated.isEmpty { column.add(text("Update Fox on \(totals.outdated.joined(separator: ", ")) to include its usage.", -2, s.amber), gap: 6) }
    if !totals.newer.isEmpty { column.add(text("Update this app to include the usage of \(totals.newer.joined(separator: ", ")).", -2, s.amber), gap: 6) }
    if !totals.duplicates.isEmpty {
      column.add(text("Counted once across computers sharing a transcript directory: " + totals.duplicates.joined(separator: ", "), -2, s.muted), gap: 6)
    }
  }

  private func buildFigures(_ totals: UsageTotals) {
    let tokens = totals.tokens
    content.column.add(UsageFigures(s, [("Processed tokens", UsageText.tokens(tokens.total)), ("Cached input", UsageText.tokens(tokens.cachedInputTokens)),
      ("Uncached input", UsageText.tokens(tokens.uncachedInputTokens)), ("Output", UsageText.tokens(tokens.outputTokens)),
      ("Cache savings", totals.savingsText)]), gap: 20)
  }
  private func buildParts(_ totals: UsageTotals, _ counting: Bool) {
    let tokens = totals.tokens, tints = [s.accent, s.accent.withAlphaComponent(0.65), s.amber, s.green, s.muted]
    func bar(_ title: String, _ parts: [(String, Double)], _ word: (Double) -> String) {
      let shown = parts.enumerated().filter { $0.element.1 > 0 }.map { ($0.element.0, $0.element.1, tints[$0.offset % tints.count], word($0.element.1)) }
      guard !shown.isEmpty else { return }
      content.column.add(text(title, -1, nil, .medium), gap: 18)
      content.column.add(UsageShares(s, shown), gap: 8)
    }
    if counting {
      bar("Tokens by type", [("Input", Double(tokens.uncachedInputTokens)), ("Cache read", Double(tokens.cachedInputTokens)),
        ("Cache write", Double(tokens.cacheCreationTokens)), ("Thinking", Double(tokens.reasoningTokens)),
        ("Other output", Double(max(0, tokens.outputTokens - tokens.reasoningTokens)))]) { UsageText.tokens(Int($0)) }
    } else {
      bar("Cost by type", [("Input", totals.split.input), ("Cache read", totals.split.cacheRead), ("Cache write", totals.split.cacheWrite),
        ("Output", totals.split.output), ("Other", max(0, totals.cost - totals.split.sum - totals.premium))], UsageText.usd)
      if totals.fast + totals.ultrafast > 0 {
        bar("Cost by speed", [("Standard", max(0, totals.cost - totals.fast - totals.ultrafast)), ("Fast", totals.fast),
          ("Ultrafast", totals.ultrafast), ("Premium", totals.premium)], UsageText.usd)
      }
    }
  }

  private func buildModel(_ model: (provider: String, name: String), _ totals: UsageTotals, _ counting: Bool, _ window: UsageWindow) {
    let column = content.column
    column.add(PageFlow([PageControl(s, "All models", symbol: "chevron.left") { [weak self] in self?.model = nil; self?.build() },
      s.label("\(model.name) · \(UsageText.name(model.provider))", 1, s.text, .semibold)], gap: 10), gap: 12)
    guard let row = totals.models.first else { column.add(text("No activity in this window.", -1, s.muted), gap: 12); return }
    column.add(UsageFigures(s, [("Cost", row.costKnown ? UsageText.usd(row.cost) : "Unpriced"), ("Tokens", UsageText.tokens(row.tokens.total)),
      ("Per 1M tokens", row.perMillion.map(UsageText.usd) ?? "Unavailable"), ("Cache hit", row.cacheHit.map(UsageText.percent) ?? "Unavailable")]), gap: 16)
    column.add(UsageChart(s, totals.periods, [model.provider], counting: counting, hourly: window.hourly), gap: 16)
    buildParts(totals, counting)
    if row.unpricedTokens > 0 { column.add(text("\(UsageText.tokens(row.unpricedTokens)) tokens have no known price", -1, s.amber), gap: 16) }
    column.add(text("Set price", 0, nil, .semibold), gap: 18)
    column.add(text("US dollars for 1M tokens, on every connected computer.", -2, s.muted), gap: 4)
    priceFields = ["Input", "Output", "Cache read"].map { name in
      let field = NSTextField()
      field.placeholderString = name
      field.setAccessibilityLabel(name + " price for 1M tokens")
      field.font = s.font(-1)
      field.textColor = s.text
      field.backgroundColor = s.panel
      return field
    }
    column.add(UsagePriceRow(priceFields, PageControl(s, "Save price") { [weak self] in self?.savePrice(model.name) },
      PageControl(s, "Use known price", look: .quiet) { [weak self] in self?.savePrice(model.name, remove: true) }), gap: 8)
    if let priceNote { column.add(text(priceNote, -2, s.muted), gap: 6) }
  }

  private func savePrice(_ model: String, remove: Bool = false) {
    let typed = priceFields.map(\.stringValue)
    let values = typed.map { Double($0.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: CharacterSet(charactersIn: " $"))) }
    guard remove || values[0].map({ $0 >= 0 }) == true && values[1].map({ $0 >= 0 }) == true && (typed[2].isEmpty || values[2].map { $0 >= 0 } == true) else {
      priceNote = "Enter the input and the output price as numbers."
      build()
      return
    }
    var price = [String: JSONValue]()
    if !remove {
      price["inputCostPerMillionTokens"] = .number(values[0] ?? 0)
      price["outputCostPerMillionTokens"] = .number(values[1] ?? 0)
      price["cacheReadCostPerMillionTokens"] = values[2].map(JSONValue.number)
    }
    let patch: [String: JSONValue] = ["patch": .object(["usagePriceOverrides": .object([model: remove ? .null : .object(price)])])]
    Task { [weak self] in
      var failed = [String]()
      for place in self?.places() ?? [] {
        do { try await place.source.host.write("server.updateSettings", patch) } catch { failed.append(place.source.name) }
      }
      self?.priceNote = failed.isEmpty ? "Saved." : "Could not save on \(failed.joined(separator: ", ")). Try again."
      self?.load()
    }
  }

  private func buildLimits() {
    let column = content.column
    let shown = places().filter { chosenPlaces?.contains($0.source.id ?? "home") ?? true }
    let several = shown.count > 1
    var any = false
    for place in shown {
      let id = place.source.id ?? "home"
      let providers = place.providers.filter { !muted.contains($0.driver == "claudeAgent" ? "claude" : $0.driver) }
      let rows = UsageBarReading.rows(providers: providers, sources: limitSources[id] ?? [], model: nil)
      let credits = providers.filter { ($0.usageLimits?.resetCredits?.availableCount ?? 0) > 0 }
      let away = providers.compactMap { one in one.usageLimits?.unavailable?.message.map { (one.displayName ?? one.instanceId, $0) } }
      guard !rows.isEmpty || !credits.isEmpty || !away.isEmpty else { continue }
      if several { column.add(text(place.source.name, 0, nil, .semibold), gap: any ? 22 : 6) }
      any = true
      for row in rows { column.add(UsageLimitRow(s, row, showUsed: workspace?.p.usageLimitsShowUsed == true), gap: 10) }
      for one in away { column.add(text("\(one.0): \(one.1)", -2, s.amber), gap: 8) }
      for provider in credits { column.add(creditRow(provider, place), gap: 10) }
    }
    if any { column.add(text("The line is where even spending would be.", -2, s.muted), gap: 14) }
    else if busy { column.add(text("Reading limits…", -1, s.muted), gap: 8) }
    else {
      column.add(PageEmpty(s, symbol: "gauge.with.dots.needle.33percent", "No limits to show",
        "No agent on the selected computers reports subscription limits."), gap: 40)
    }
    for one in errors { column.add(text("\(one.name): \(one.message)", -2, s.amber), gap: 8) }
    if let problem { column.add(text(problem, -2, s.red), gap: 8) }
  }

  private func creditRow(_ provider: Provider, _ place: UsagePlace) -> PageFlow {
    let credits = provider.usageLimits?.resetCredits, name = provider.displayName ?? provider.instanceId
    let count = credits?.availableCount ?? 0
    let options: [(String, String?)] = credits?.options.map { $0.filter { $0.availableCount > 0 }.map { ($0.label, $0.creditId) } } ?? [("Use a reset", credits?.nextCreditId)]
    return PageFlow([s.label("\(name) · \(count) reset \(count == 1 ? "credit" : "credits")", -1, s.text)] + options.map { label, id in
      PageControl(s, label) { [weak self] in
        guard let self, let window else { return }
        GeneralDialog.confirmation(s, title: "Use a reset credit?", message: "\(name) starts its window again. A used credit does not come back.",
          action: "Use credit") { [weak self] in
          Task { [weak self] in
            var input: [String: JSONValue] = ["instanceId": .string(provider.instanceId)]
            input["creditId"] = id.map(JSONValue.string)
            do { try await place.source.host.write("provider.consumeResetCredit", input); self?.problem = nil }
            catch { self?.problem = pageMessage(error) }
            self?.load(refresh: true)
          }
        }.present(on: window)
      }
    })
  }

  override func layout() {
    super.layout()
    let width = min(1080, bounds.width - 32), height = min(760, bounds.height - 32)
    put(card, floor((bounds.width - width) / 2), floor((bounds.height - height) / 2), width, height)
    let name = ceil(title.fittingSize.width)
    card.put(title, 20, 14, name, 22)
    guard let shut = tools.last else { return }
    card.put(shut, width - 40, 11, 28, 28)
    var top: CGFloat = 50
    if tools.count > 1 {
      let refresh = tools[tools.count - 2], segments = tools[2..<5], pickers = tools[0..<2]
      card.put(refresh, width - 74, 11, 28, 28)
      func span(_ row: some Sequence<PageControl>) -> CGFloat { row.reduce(CGFloat(0)) { $0 + $1.intrinsicContentSize.width + 2 } }
      func run(_ row: some Sequence<PageControl>, _ start: CGFloat, _ y: CGFloat) {
        var x = start
        for one in row { let wide = one.intrinsicContentSize.width; card.put(one, x, y, wide, 28); x += wide + 2 }
      }
      let left = 28 + name, wide = span(segments), dates = span(periods), edge = width - 84
      run(pickers, left, 11)
      if left + span(pickers) + wide + dates + 24 <= edge {
        run(segments, edge - wide, 11)
        run(periods, edge - wide - 12 - dates, 11)
      } else {
        run(periods, 14, 45)
        run(segments, periods.isEmpty ? 14 : max(14 + dates + 12, width - 12 - wide), 45)
        top = 82
      }
    }
    card.put(rule, 0, top, width, Measures.hairline(in: window))
    card.put(content, 0, top + 1, width, height - top - 9)
  }
}

private final class UsageFront: Surface, Fitted {
  let head = PageColumn(), body = PageColumn()
  init() {
    super.init(frame: .zero)
    [head, body].forEach(addSubview)
  }
  required init?(coder: NSCoder) { fatalError() }
  private func beside(_ width: CGFloat) -> Bool { width >= 680 }
  func height(for width: CGFloat) -> CGFloat {
    beside(width) ? max(head.height(for: 270), body.height(for: width - 302)) : head.height(for: width) + 20 + body.height(for: width)
  }
  override func layout() {
    super.layout()
    let width = bounds.width
    if beside(width) {
      put(head, 0, 0, 270, bounds.height)
      put(body, 302, 0, width - 302, bounds.height)
    } else {
      let tall = head.height(for: width)
      put(head, 0, 0, width, tall)
      put(body, 0, tall + 20, width, bounds.height - tall - 20)
    }
  }
}

private final class UsageMakerRow: Surface, Fitted {
  private let icon = NSImageView(), dot = Surface(), name, count, amount, detail: NSTextField
  init(_ s: Style, _ provider: String, sessions: Int, amount: String, detail: String) {
    name = s.label(UsageText.name(provider), -1, s.text, .medium)
    count = s.label(sessions == 0 ? "" : "\(sessions.formatted()) \(sessions == 1 ? "session" : "sessions")", -3, s.muted)
    self.amount = s.label(amount, -1, s.text, .medium)
    self.detail = s.label(detail, -2, s.muted)
    super.init(frame: .zero)
    icon.image = s.providerIcon(driver: UsageText.driver(provider), name: UsageText.name(provider))
    dot.paint(UsageSheet.color(provider, s), s.corner(4))
    self.amount.alignment = .right
    [dot, icon, name, count, self.amount, self.detail].forEach(addSubview)
  }
  required init?(coder: NSCoder) { fatalError() }
  func height(for width: CGFloat) -> CGFloat { 40 }
  override func layout() {
    super.layout()
    let price = ceil(amount.intrinsicContentSize.width) + 5
    let title = min(ceil(name.intrinsicContentSize.width) + 5, bounds.width - 40 - price)
    put(dot, 0, 6, 8, 8)
    put(icon, 16, 2, 16, 16)
    put(name, 38, 1, title, 18)
    put(count, 40 + title, 3, bounds.width - 44 - title - price, 16)
    put(amount, bounds.width - price, 1, price, 18)
    put(detail, 0, 21, bounds.width, 17)
  }
}

private final class UsageAccessRow: Surface, Fitted {
  private let icon = NSImageView(), name, reads: NSTextField, toggle = SettingsSwitch()
  init(_ s: Style, _ request: UsageReport.Request, on: Bool, change: @escaping (Bool) -> Void) {
    name = s.label(UsageText.name(request.provider), 0, s.text, .medium)
    reads = s.label(UsageText.reads(request.driver), -2, s.muted)
    super.init(frame: .zero)
    s.settingsCard(self)
    icon.image = s.providerIcon(driver: request.driver, name: UsageText.name(request.provider))
    icon.setAccessibilityElement(false)
    toggle.state = on ? .on : .off
    toggle.useTheme(s)
    toggle.setAccessibilityLabel("Allow \(UsageText.name(request.provider))")
    toggle.change = { [weak toggle] in change(toggle?.state == .on) }
    toolTip = request.paths.joined(separator: "\n")
    [icon, name, reads, toggle].forEach(addSubview)
  }
  required init?(coder: NSCoder) { fatalError() }
  func height(for width: CGFloat) -> CGFloat { 54 }
  override func layout() {
    super.layout()
    put(icon, 14, 17, 20, 20)
    put(name, 46, 9, bounds.width - 110, 19)
    put(reads, 46, 29, bounds.width - 110, 17)
    let size = toggle.intrinsicContentSize
    put(toggle, bounds.width - 14 - size.width, (54 - size.height) / 2, size.width, size.height)
  }
}

private final class UsagePriceRow: Surface, Fitted {
  private let fields: [NSTextField], buttons: [PageControl]
  init(_ fields: [NSTextField], _ buttons: PageControl...) {
    self.fields = fields
    self.buttons = buttons
    super.init(frame: .zero)
    (fields + buttons).forEach(addSubview)
  }
  required init?(coder: NSCoder) { fatalError() }
  func height(for width: CGFloat) -> CGFloat { width < 560 ? 64 : 28 }
  override func layout() {
    super.layout()
    let narrow = bounds.width < 560
    for (index, field) in fields.enumerated() { put(field, CGFloat(index) * 108, 2, 100, 24) }
    var x: CGFloat = narrow ? 0 : 332
    for button in buttons { let wide = button.intrinsicContentSize.width; put(button, x, narrow ? 34 : 0, wide, 28); x += wide + 6 }
  }
}

final class UsageShares: Surface, Fitted {
  typealias Part = (name: String, value: Double, color: NSColor, words: String)
  private let s: Style, parts: [Part], total: Double
  init(_ s: Style, _ parts: [Part]) {
    self.s = s
    self.parts = parts
    total = max(parts.reduce(0) { $0 + $1.value }, .leastNonzeroMagnitude)
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(parts.map { "\($0.name) \($0.words)" }.joined(separator: ", "))
  }
  required init?(coder: NSCoder) { fatalError() }
  private func columns(_ width: CGFloat) -> Int { max(1, min(parts.count, Int(width / 230))) }
  func height(for width: CGFloat) -> CGFloat { 18 + CGFloat((parts.count + columns(width) - 1) / columns(width)) * 22 }
  override func draw(_ dirtyRect: NSRect) {
    let bar = NSBezierPath(roundedRect: NSRect(x: 0, y: 0, width: bounds.width, height: 8), xRadius: s.corner(4), yRadius: s.corner(4))
    NSGraphicsContext.saveGraphicsState()
    bar.addClip()
    s.raised.setFill()
    bar.fill()
    var x: CGFloat = 0
    for part in parts {
      let wide = bounds.width * part.value / total
      part.color.setFill()
      NSRect(x: x, y: 0, width: max(1, wide - 1), height: 8).fill()
      x += wide
    }
    NSGraphicsContext.restoreGraphicsState()
    let count = columns(bounds.width), wide = bounds.width / CGFloat(count)
    for (index, part) in parts.enumerated() {
      let left = CGFloat(index % count) * wide, top = 17 + CGFloat(index / count) * 22
      part.color.setFill()
      NSBezierPath(ovalIn: NSRect(x: left, y: top + 5, width: 8, height: 8)).fill()
      let used = drawPageText(part.name, s.font(-2), s.text, left + 14, top, wide * 0.5)
      drawPageText("\(part.words) · \(UsageText.percent(part.value / total))", s.font(-2), s.muted, left + 22 + used, top, wide - used - 34)
    }
  }
}

final class UsageFigures: Surface, Fitted {
  private let s: Style, items: [(String, String)]
  init(_ s: Style, _ items: [(String, String)]) {
    self.s = s
    self.items = items
    super.init(frame: .zero)
    s.settingsCard(self)
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(items.map { "\($0.0) \($0.1)" }.joined(separator: ", "))
  }
  required init?(coder: NSCoder) { fatalError() }
  private func columns(_ width: CGFloat) -> Int { max(1, min(items.count, Int(width / 140))) }
  func height(for width: CGFloat) -> CGFloat { CGFloat((items.count + columns(width) - 1) / columns(width)) * 58 }
  override func draw(_ dirtyRect: NSRect) {
    let count = columns(bounds.width), wide = bounds.width / CGFloat(count)
    for (index, item) in items.enumerated() {
      let x = CGFloat(index % count) * wide + 14, y = CGFloat(index / count) * 58
      drawPageText(item.0, s.font(-3), s.muted, x, y + 10, wide - 20)
      drawPageText(item.1, s.font(1, .medium), s.text, x, y + 27, wide - 20)
    }
  }
}

final class UsageChart: Surface, Fitted {
  private let s: Style, periods: [UsageTotals.Period], providers: [String], counting, hourly: Bool
  private var over: Int?
  private let left: CGFloat = 56
  init(_ s: Style, _ periods: [UsageTotals.Period], _ providers: [String], counting: Bool, hourly: Bool) {
    self.s = s
    self.periods = periods
    self.providers = providers
    self.counting = counting
    self.hourly = hourly
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityRole(.image)
    let top = periods.max { $0.total(tokens: counting) < $1.total(tokens: counting) }
    setAccessibilityLabel("Chart of \(periods.count) \(hourly ? "hours" : "days"). Highest: " + (top.map(words) ?? "none"))
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
  }
  required init?(coder: NSCoder) { fatalError() }
  func height(for width: CGFloat) -> CGFloat { 210 }
  private func value(_ amount: Double) -> String { counting ? UsageText.tokens(Int(amount)) : UsageText.usd(amount) }
  private func name(_ date: Date) -> String {
    hourly ? date.formatted(.dateTime.hour()) : date.formatted(.dateTime.month(.abbreviated).day())
  }
  private func words(_ period: UsageTotals.Period) -> String { "\(name(period.date)), \(value(period.total(tokens: counting)))" }
  override func mouseMoved(with event: NSEvent) {
    let x = convert(event.locationInWindow, from: nil).x - left
    let index = Int(x / max(1, (bounds.width - left) / CGFloat(max(1, periods.count))))
    over = x >= 0 && periods.indices.contains(index) ? index : nil
    needsDisplay = true
  }
  override func mouseExited(with event: NSEvent) { over = nil; needsDisplay = true }

  static func ceiling(_ value: Double) -> Double {
    guard value > 0 else { return 1 }
    let unit = pow(10, floor(log10(value)))
    return ([1, 2, 2.5, 5, 10].first { $0 * unit >= value } ?? 10) * unit
  }
  override func draw(_ dirtyRect: NSRect) {
    let top = Self.ceiling(periods.map { $0.total(tokens: counting) }.max() ?? 0)
    let area = NSRect(x: left, y: 24, width: bounds.width - left, height: bounds.height - 48)
    for step in 0...4 {
      let y = area.maxY - area.height * CGFloat(step) / 4
      s.windowLine.setFill()
      NSRect(x: left, y: y, width: area.width, height: Measures.hairline(in: window)).fill()
      if step % 2 == 0 { drawPageText(value(top * Double(step) / 4), s.font(-4), s.muted, left - 8, y - 7, 50, right: true) }
    }
    let slot = area.width / CGFloat(max(1, periods.count)), bar = max(2, min(28, slot * 0.72))
    for (index, period) in periods.enumerated() {
      let x = area.minX + slot * CGFloat(index) + (slot - bar) / 2
      if over == index { s.hover.setFill(); NSRect(x: area.minX + slot * CGFloat(index), y: area.minY, width: slot, height: area.height).fill() }
      var y = area.maxY
      for provider in providers {
        let tall = area.height * period.value(provider, tokens: counting) / top
        guard tall > 0 else { continue }
        UsageSheet.color(provider, s).setFill()
        NSBezierPath(roundedRect: NSRect(x: x, y: y - tall, width: bar, height: tall), xRadius: s.corner(min(2, bar / 4)), yRadius: s.corner(min(2, tall / 2))).fill()
        y -= tall
      }
      let every = max(1, Int(ceil(64 / slot)))
      if index % every == 0 { drawPageText(name(period.date), s.font(-4), s.muted, area.minX + slot * CGFloat(index), area.maxY + 6, 64) }
    }
    if let over {
      let parts = providers.filter { periods[over].value($0, tokens: counting) > 0 }
        .map { "\(UsageText.name($0)) \(value(periods[over].value($0, tokens: counting)))" }
      drawPageText((["\(words(periods[over]))"] + (parts.count > 1 ? parts : [])).joined(separator: "   "), s.font(-2, .medium), s.text, left, 2, area.width)
    }
  }
}

final class UsageTable: Surface, Fitted {
  struct Row { let cells: [String]; var icon: NSImage?; var share: Double?; var color: NSColor? }
  private let s: Style, titles: [String], lines: [UsageTableLine]
  init(_ s: Style, _ titles: [String], _ rows: [Row], open: @escaping (Int) -> Void) {
    self.s = s
    self.titles = titles
    lines = rows.enumerated().map { index, row in UsageTableLine(s, titles, row) { open(index) } }
    super.init(frame: .zero)
    lines.forEach(addSubview)
  }
  required init?(coder: NSCoder) { fatalError() }
  func height(for width: CGFloat) -> CGFloat { 28 + CGFloat(lines.count) * 34 }
  static func columns(_ count: Int, _ width: CGFloat) -> [CGFloat] {
    let side = min(110, width * 0.6 / CGFloat(max(1, count - 1)))
    return [width - side * CGFloat(count - 1)] + [CGFloat](repeating: side, count: count - 1)
  }
  override func layout() {
    super.layout()
    for (index, line) in lines.enumerated() { put(line, 0, 28 + CGFloat(index) * 34, bounds.width, 34) }
  }
  override func draw(_ dirtyRect: NSRect) {
    var x: CGFloat = 0
    for (index, width) in Self.columns(titles.count, bounds.width).enumerated() {
      drawPageText(titles[index], s.font(-3, .medium), s.muted, index == 0 ? 10 : x + width - 10, 7, width - 12, right: index > 0)
      x += width
    }
  }
}

private final class UsageTableLine: ActionButton {
  private let s: Style, titles: [String], row: UsageTable.Row
  private var over = false
  init(_ s: Style, _ titles: [String], _ row: UsageTable.Row, open: @escaping () -> Void) {
    self.s = s
    self.titles = titles
    self.row = row
    super.init(frame: .zero)
    title = ""
    isBordered = false
    run = open
    target = self
    action = #selector(ActionButton.invoke)
    isEnabled = row.share != nil
    setAccessibilityLabel(zip(titles, row.cells).map { "\($0) \($1)" }.joined(separator: ", "))
    interaction = { [weak self] over, _ in self?.over = over; self?.needsDisplay = true }
    setChromeFocus(s.accent)
  }
  required init?(coder: NSCoder) { fatalError() }
  override func draw(_ dirtyRect: NSRect) {
    if over, isEnabled { s.hover.setFill(); NSBezierPath(roundedRect: bounds, xRadius: s.corner(6), yRadius: s.corner(6)).fill() }
    s.windowLine.setFill()
    NSRect(x: 0, y: 0, width: bounds.width, height: Measures.hairline(in: window)).fill()
    var x: CGFloat = 0
    for (index, width) in UsageTable.columns(titles.count, bounds.width).enumerated() {
      if index == 0 {
        var left: CGFloat = 10
        if let icon = row.icon { PageControl.draw(icon, tint: nil, in: NSRect(x: 10, y: 9, width: 16, height: 16)); left = 34 }
        drawPageText(row.cells[0], s.font(-1), s.text, left, row.share == nil ? 8 : 5, width - left - 10)
        if let share = row.share {
          s.raised.setFill()
          NSRect(x: left, y: 25, width: width - left - 24, height: 3).fill()
          (row.color ?? s.accent).setFill()
          NSRect(x: left, y: 25, width: (width - left - 24) * share, height: 3).fill()
        }
      } else { drawPageText(row.cells[index], s.font(-1), index == 1 ? s.text : s.muted, x + width - 10, 8, width - 12, right: true) }
      x += width
    }
  }
}

final class UsageLimitRow: Surface, Fitted {
  private let s: Style, row: UsageBarReading, showUsed: Bool
  let pace: Double?
  init(_ s: Style, _ row: UsageBarReading, showUsed: Bool, now: Date = .now) {
    self.s = s
    self.row = row
    self.showUsed = showUsed
    pace = PageText.date(row.resetsAt).flatMap { date in
      row.minutes.map { min(1, max(0, 1 - date.timeIntervalSince(now) / (Double(max(1, $0)) * 60))) }
    }
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityRole(.progressIndicator)
    setAccessibilityLabel(row.label)
    setAccessibilityValue([words, reset].joined(separator: ". "))
  }
  required init?(coder: NSCoder) { fatalError() }
  private var words: String { showUsed ? "\(Int(row.used.rounded()))% used" : "\(Int((100 - row.used).rounded()))% left" }
  private var reset: String {
    guard let date = PageText.date(row.resetsAt) else { return "" }
    return "Resets \(s.timestampFormat.display(date)) · \(date.formatted(.relative(presentation: .numeric)))"
  }
  func height(for width: CGFloat) -> CGFloat { 58 }
  override func draw(_ dirtyRect: NSRect) {
    let used = min(1, max(0, row.used / 100)), low = row.used >= 90
    drawPageText(row.label, s.font(-1, .medium), s.text, 0, 0, bounds.width - 90)
    drawPageText(words, s.font(-1), low ? s.red : s.text, bounds.width, 0, 86, right: true)
    let track = NSRect(x: 0, y: 24, width: bounds.width, height: 8)
    s.raised.setFill()
    NSBezierPath(roundedRect: track, xRadius: s.corner(4), yRadius: s.corner(4)).fill()
    (low ? s.red : row.used >= 75 ? s.amber : s.accent).setFill()
    let share = showUsed ? used : 1 - used
    if share > 0 { NSBezierPath(roundedRect: NSRect(x: 0, y: 24, width: max(8, bounds.width * share), height: 8), xRadius: s.corner(4), yRadius: s.corner(4)).fill() }
    if let pace {
      s.text.setFill()
      NSRect(x: bounds.width * (showUsed ? pace : 1 - pace) - 1, y: 21, width: 2, height: 14).fill()
    }
    drawPageText(reset, s.font(-3), s.muted, 0, 38, bounds.width)
  }
}

extension Workspace {
  var usagePlaces: [UsagePlace] {
    root.places.compactMap { place in
      guard let source = pageSources.first(where: { $0.id == place.id }) else { return nil }
      let remote = source.host as? RemoteServer
      return UsagePlace(source: source, providers: place.facts.providers, limits: {
        guard let remote else { return [] }
        return await withTaskGroup(of: [NativeUsageSource].self) { group in
          group.addTask { do { for try await sources in remote.usageLimitSources() { return sources } } catch {}; return [] }
          group.addTask { try? await Task.sleep(for: .seconds(6)); return [] }
          let first = await group.next() ?? []
          group.cancelAll()
          return first
        }
      }, access: { instance, driver, allowed in try await remote?.setUsageAccess(instance, driver: driver, allowed: allowed) },
        refreshProviders: { try? await remote?.write("server.refreshProviders", [:]) })
    }
  }

  func openUsage(places: (() -> [UsagePlace])? = nil, cache: PageCache? = nil) {
    guard usageSheet == nil else { return }
    if palette != nil { hidePalette() }
    let sheet = UsageSheet(s, workspace: self, places: places ?? { [weak self] in self?.usagePlaces ?? [] }, cache: cache ?? pageCache)
    sheet.closed = { [weak self] in
      guard let self else { return }
      usageSheet = nil
      if let page { window?.makeFirstResponder(page.table) } else { focus(selected) }
    }
    usageSheet = sheet
    addSubview(sheet)
    needsLayout = true
    layoutSubtreeIfNeeded()
    window?.makeFirstResponder(sheet)
    sheet.load()
  }
}
