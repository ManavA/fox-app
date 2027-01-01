import AppKit
import FoxKit
import SwiftUI

struct ModelPickerPlacement {
  static let width: CGFloat = 380
  static let height: CGFloat = 540
  static let rail: CGFloat = 44
  static let searchFrom = 13
  static let recentCount = 3
  static let segments = 4

  static func nameStart(width: CGFloat, center: CGFloat, area: CGFloat) -> CGFloat {
    max(0, min(center - width / 2, area - width))
  }

  static func frame(in bounds: CGRect, anchor: CGRect, flipped: Bool, desiredHeight: CGFloat = height) -> CGRect {
    let inset: CGFloat = 8
    let width = max(0, min(Self.width, bounds.width - inset * 2))
    let x = max(bounds.minX + inset, min(anchor.maxX - width, bounds.maxX - inset - width))
    let before = max(0, anchor.minY - bounds.minY - inset * 2)
    let after = max(0, bounds.maxY - anchor.maxY - inset * 2)
    let above = flipped ? before : after
    let below = flipped ? after : before
    let useAbove = above >= desiredHeight || above >= below
    let height = min(desiredHeight, useAbove ? above : below)
    let useBefore = useAbove == flipped
    return CGRect(x: x, y: useBefore ? anchor.minY - inset - height : anchor.maxY + inset,
      width: width, height: height)
  }
}

@MainActor final class ModelPickerOverlay: NSView {
  private weak var anchor: NSView?
  private weak var container: NSView?
  private weak var previousFocus: NSResponder?
  private let hosted: NSHostingView<ComposerModelPicker>
  private let desiredHeight: CGFloat
  private var monitor: Any?
  var isShown: Bool { superview != nil }
  var panelFrame: CGRect { hosted.frame }

  init(anchor: NSView, content: NSView, style: Style, picker: ComposerModelPicker) {
    self.anchor = anchor
    container = content
    hosted = NSHostingView(rootView: picker)
    desiredHeight = picker.initialHeight
    super.init(frame: content.bounds)
    appearance = style.appearance
    autoresizingMask = [.width, .height]
    hosted.sizingOptions = []
    addSubview(hosted)
  }

  required init?(coder: NSCoder) { nil }

  func show() {
    guard let container else { return }
    let responder = container.window?.firstResponder
    if let editor = responder as? NSTextView, editor.isFieldEditor {
      previousFocus = editor.delegate as? NSResponder
    } else {
      previousFocus = responder
    }
    container.addSubview(self, positioned: .above, relativeTo: nil)
    layout()
    Motion.fadeIn(self)
    Motion.scaleUp(hosted)
    if let window {
      NotificationCenter.default.addObserver(self, selector: #selector(windowLostFocus),
        name: NSWindow.didResignKeyNotification, object: window)
    }
    monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .keyDown]) {
      [weak self] event in
      guard let self, self.isShown else { return event }
      if event.window === self.window, self.container is Workspace { return event }
      return self.route(event) ? nil : event
    }
  }

  func update(_ picker: ComposerModelPicker) { hosted.rootView = picker }

  func contains(_ event: NSEvent) -> Bool {
    event.window === window && panelFrame.contains(convert(event.locationInWindow, from: nil))
  }

  func route(_ event: NSEvent) -> Bool {
    if event.type == .keyDown {
      guard event.window === window, event.keyCode == 53 else { return false }
      close()
      return true
    }
    guard event.type == .leftMouseDown || event.type == .rightMouseDown, !contains(event) else { return false }
    let onTrigger = event.window === window && anchor.map {
      $0.bounds.contains($0.convert(event.locationInWindow, from: nil))
    } == true
    close()
    return onTrigger
  }

  @objc private func windowLostFocus() { close() }

  func close() {
    NotificationCenter.default.removeObserver(self)
    if let monitor { NSEvent.removeMonitor(monitor); self.monitor = nil }
    let owner = window
    Motion.leave(self)
    if let previousFocus { owner?.makeFirstResponder(previousFocus) }
  }

  override func layout() {
    super.layout()
    guard let anchor, anchor.window === window else { return }
    hosted.frame = ModelPickerPlacement.frame(in: bounds, anchor: convert(anchor.bounds, from: anchor),
      flipped: isFlipped, desiredHeight: desiredHeight)
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    guard hosted.frame.contains(convert(point, from: superview)) else { return nil }
    return super.hitTest(point)
  }
}

struct ModelPickerEntry: Identifiable {
  let provider: Provider
  let model: Provider.Model
  var id: String { FoxModel.pickerKey(provider.instanceId, model.slug) }
  var available: Bool {
    provider.acceptsMessages && !((provider.subProviders ?? []).contains {
      $0.name == model.subProvider && $0.unavailableReason != nil
    })
  }
  var context: String? {
    guard let tokens = model.contextWindowTokens, tokens > 0 else { return nil }
    if tokens >= 1_000_000 { return (Double(tokens) / 1_000_000).formatted(.number.precision(.fractionLength(0...1))) + "M" }
    if tokens >= 1_000 { return (Double(tokens) / 1_000).formatted(.number.precision(.fractionLength(0...1))) + "K" }
    return tokens.formatted()
  }
}

struct ModelPickerCatalog {
  let providers: [Provider]

  var entries: [ModelPickerEntry] {
    providers.flatMap { provider in provider.models.map { ModelPickerEntry(provider: provider, model: $0) } }
  }

  func matching(_ query: String) -> [ModelPickerEntry] {
    let words = query.split(whereSeparator: \.isWhitespace)
    return entries.filter { entry in
      let fields = [entry.model.name, entry.model.slug, entry.provider.title, entry.model.subProvider,
        entry.model.shortName, entry.model.description, entry.model.notice].compactMap { $0 }
        + (entry.model.aliases ?? [])
      return words.allSatisfy { word in fields.contains { $0.localizedStandardContains(String(word)) } }
    }
  }

  static func continuation(with provider: Provider) -> FoxModel? {
    let entries = provider.models.map { ModelPickerEntry(provider: provider, model: $0) }.filter(\.available)
    return (entries.first { $0.model.isLegacy != true } ?? entries.first).map {
      FoxModel(instanceId: provider.instanceId, model: $0.model.slug)
    }
  }

  func recent(_ keys: [String]) -> [ModelPickerEntry] {
    let available = entries.filter(\.available)
    var seen = Set<String>()
    return Array(keys.filter { seen.insert($0).inserted }.compactMap { key in
      available.first { $0.id == key }
    }.prefix(ModelPickerPlacement.recentCount))
  }
}

struct ModelPickerSection: Identifiable {
  let id: String
  let title: String
  var entries: [ModelPickerEntry]
  var open = true
  var disclosure = false
  var status: String? = nil

  static func keeping(_ shown: [Self], updatedBy next: [Self]) -> [Self] {
    var known = Set(shown.flatMap(\.entries).map(\.id))
    guard !known.isEmpty else { return next }
    let updates = Dictionary(next.flatMap(\.entries).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var result = shown.map { section in
      var section = section
      section.entries = section.entries.map { updates[$0.id] ?? $0 }
      if let update = next.first(where: { $0.id == section.id }) {
        section.open = update.open
        section.status = update.status
      }
      return section
    }
    let found = next.flatMap(\.entries).filter { known.insert($0.id).inserted }
    if !found.isEmpty { result.append(Self(id: "found", title: "More models", entries: found)) }
    return result
  }
}

@MainActor final class ModelPickerMultiple: ObservableObject {
  @Published var models: [FoxModel]
  let limit: Int

  init(_ models: [FoxModel], limit: Int = 4) {
    self.models = models
    self.limit = limit
  }

  func toggle(_ value: FoxModel) {
    if let index = models.firstIndex(where: { $0.pickerKey == value.pickerKey }) {
      models.remove(at: index)
    } else if models.count < limit {
      models.append(value)
    }
  }

  func update(_ value: FoxModel) {
    guard let index = models.firstIndex(where: { $0.pickerKey == value.pickerKey }) else { return }
    models[index] = value
  }
}

@MainActor struct ComposerModelPicker: View {
  let baseCatalog: [Provider]
  let style: Style
  let online: Bool
  @State var favorites: Set<String>
  let recent: [String]
  @State var selection: FoxModel?
  var multiple: ModelPickerMultiple?
  let close: () -> Void
  var refreshProvider: (String) async -> Provider? = { _ in nil }
  var keybindings: SettingsKeybindings?
  @State var prompt = ""
  var canWriteFavorites = true
  var initiallyFocusThinking = false
  var thinkingHelp = ModelPickerShortcut.thinkingHelp()
  var fastHelp = ModelPickerShortcut.fast.help(in: nil)
  var loadProviderLock: () async -> ModelPickerProviderLock? = { nil }
  var loadPreferences: () async -> ProviderPickerPreferences? = { nil }
  var updatePrompt: (String) -> Void = { _ in }
  var notifyAdjustment: (String) -> Void = { _ in }
  let choose: (FoxModel) -> Void
  let setUp: () -> Void
  var signIn: ((Provider) -> Void)? = nil
  var canSignIn: (Provider) -> Bool = { _ in true }
  /// Said in place of the buttons to the setup where it cannot be done.
  var setupWay: String?
  let saveFavorites: (Set<String>, String) -> Void
  let saveDefault: (FoxModel, Provider.Model) -> Void
  let savedOptions: (String, String) -> [ModelSetting]?
  var chooseSeveral: (([FoxModel]) -> Void)? = nil
  @State var several: [FoxModel]? = nil
  var continueElsewhere: ((FoxModel) -> Void)? = nil

  @State private var scoped: [String: Provider] = [:]
  @State private var modelOrder: [String: ProviderPickerPreferences.CatalogOrder] = [:]
  @State private var favoritesEdited = false
  @State private var providerLock: ModelPickerProviderLock? = nil
  @State private var scanning = false
  @State private var providerID: String? = nil
  @State private var query = ""
  @State private var older = Set<String>()
  @State private var collapsed = Set<String>()
  @State private var cursor: String?
  @State private var hovered: String?
  @State private var lastClick: (String, TimeInterval)?
  @State private var adjustment: String?
  @State private var savedDefault: FoxModel?
  @State private var raceSelection: [FoxModel]? = nil
  @State private var searchFocus = 0
  @FocusState private var traitFocus: Trait?
  @Environment(\.displayScale) private var displayScale

  private enum Trait: Hashable { case thinking, speed, more, saveDefault }
  private typealias Section = ModelPickerSection
  @State private var held: (view: String, sections: [ModelPickerSection])?
  private var viewKey: String { searching ? "search:" + query : "list:" + (provider?.instanceId ?? "") }

  private var catalog: [Provider] {
    baseCatalog.map { available in
      var provider = scoped[available.instanceId] ?? available
      guard let order = modelOrder[provider.instanceId] else { return provider }
      let hidden = Set((order.hiddenModels ?? []).map { provider.pickerModel($0)?.slug ?? $0 })
      let selectedSlug = provider.pickerModel(selection?.model ?? "")?.slug
      let ordered = (order.modelOrder ?? []).compactMap(provider.pickerModel)
      var seen = Set<String>()
      provider.models = (ordered + provider.models).filter { model in
        seen.insert(model.slug).inserted
          && (!hidden.contains(model.slug) || (provider.instanceId == selection?.instanceId && model.slug == selectedSlug))
      }
      return provider
    }
  }
  private var refreshKey: String {
    let base = baseCatalog.first { $0.instanceId == provider?.instanceId }
    return [provider?.instanceId ?? "", String(base?.models.count ?? 0),
      String(base?.models.reduce(0) { $0 + $1.options.count } ?? 0)].joined(separator: "|")
  }
  private var data: ModelPickerCatalog { .init(providers: catalog) }
  private var provider: Provider? {
    catalog.first { $0.instanceId == (providerID ?? selection?.instanceId) }
      ?? catalog.first(where: \.acceptsMessages) ?? catalog.first
  }
  private var selectedModel: Provider.Model? {
    guard let selection else { return nil }
    return catalog.first { $0.instanceId == selection.instanceId }?.pickerModel(selection.model)
  }
  private var promptThinking: ModelPickerPromptThinking? {
    multiple == nil ? .init(prompt: prompt, option: selectedModel?.thinkingOption) : nil
  }
  private var searching: Bool { !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
  private var accent: Color { Color(nsColor: style.accent) }
  private var muted: Color { Color(nsColor: style.overlayMuted) }
  private var chosenFill: Color { Color(nsColor: style.overlayChosen) }
  private var litInk: Color { Color(nsColor: style.overlayChosenInk) }
  private var hover: Color { Color(nsColor: style.overlayHover) }
  private var rowHeight: CGFloat { max(28, ceil(style.size + 14)) }
  private var checkedModels: [FoxModel]? { raceSelection ?? multiple?.models ?? several }
  private var availableSelection: Bool {
    guard let selection, let agent = catalog.first(where: { $0.instanceId == selection.instanceId }),
      let model = agent.pickerModel(selection.model) else { return false }
    return ModelPickerEntry(provider: agent, model: model).available
  }

  var shownAgents: [Provider] {
    catalog.filter { $0.pickerStatus == nil || $0.instanceId == selection?.instanceId || $0.instanceId == providerID }
  }
  private var showsRail: Bool { shownAgents.count > 1 }
  var showsSearch: Bool {
    searching || shownAgents.reduce(0) { $0 + $1.models.count } >= ModelPickerPlacement.searchFrom
  }

  var initialHeight: CGFloat {
    let agent = catalog.first { $0.instanceId == selection?.instanceId } ?? catalog.first
    let model = agent?.pickerModel(selection?.model ?? "")
    let rail = CGFloat(showsRail ? shownAgents.count : 0) * 34
    if let agent, agent.pickerStatus != nil, favorites.isEmpty, recent.isEmpty, multiple == nil {
      let lines = CGFloat((online ? setupWay == nil ? 1 : 2 : 0) + (online && signsIn(agent) ? 1 : 0))
      let offline: CGFloat = online ? 0 : 50
      return (showsSearch ? 44 : 5) + max(max(24, style.size + 5) + lines * rowHeight + offline + Overlay.inset, rail)
    }
    let most = shownAgents.map { agent in agent.models.count { $0.isLegacy != true } }.max() ?? 0
    let promoted = data.entries.count { $0.available && favorites.contains($0.id) } + data.recent(recent).count
    let headings = CGFloat(1 + (favorites.isEmpty ? 0 : 1) + (recent.isEmpty ? 0 : 1)) * 32
    let footer: CGFloat = multiple != nil || model != nil ? footerHeight(model) : 0
    let rows = CGFloat(most + promoted + 1) * rowHeight
    return min(ModelPickerPlacement.height, max(200, (showsSearch ? 44 : 6) + max(rows + headings + 12, rail) + footer))
  }

  private func footerHeight(_ model: Provider.Model?) -> CGFloat {
    let steps = model?.thinkingOption?.pickerValues.count ?? 0
    let thinking: CGFloat = steps == 0 ? 0 : (steps > ModelPickerPlacement.segments ? 44 : 26) + 27
    return thinking + 48 + (style.terminal ? 28 : 0)
  }

  private var sections: [Section] {
    guard let held, held.view == viewKey else { return currentSections }
    return Section.keeping(held.sections, updatedBy: currentSections)
  }

  private var currentSections: [Section] {
    if searching {
      let matches = data.matching(query)
      return catalog.compactMap { agent in
        let entries = matches.filter { $0.provider.instanceId == agent.instanceId }
        let status = !entries.isEmpty || agent.title.localizedStandardContains(query) ? agent.pickerStatus : nil
        guard !entries.isEmpty || status != nil else { return nil }
        return Section(id: "search:" + agent.instanceId, title: agent.title, entries: entries, status: status)
      }
    }
    let favorites = data.entries.filter { favorites.contains($0.id) && $0.available }
    var recent = data.recent(recent).filter { item in !favorites.contains { $0.id == item.id } }
    if !recent.contains(where: { $0.provider.instanceId != provider?.instanceId }) { recent = [] }
    var result = [Section]()
    if !favorites.isEmpty { result.append(.init(id: "favorites", title: "Favourites", entries: favorites)) }
    if !recent.isEmpty { result.append(.init(id: "recent", title: "Recent", entries: recent)) }
    guard let provider else { return result }
    let promoted = Set((favorites + recent).map(\.id))
    let models = provider.models.map { ModelPickerEntry(provider: provider, model: $0) }
      .filter { !promoted.contains($0.id) }
    if providerLock?.includes(provider) == false {
      result.append(.init(id: "locked", title: "Start a new chat to switch providers", entries: []))
      return result
    }
    if let status = provider.pickerStatus {
      result.append(.init(id: "status", title: provider.title, entries: [], status: status))
      return result
    }
    let subProviders = provider.subProviders ?? []
    let current = models.filter { $0.model.isLegacy != true }
    let grouped = Set(subProviders.map(\.name))
    let ungrouped = current.filter { !grouped.contains($0.model.subProvider ?? "") }
    if !ungrouped.isEmpty {
      result.append(.init(id: "current", title: "Current models", entries: ungrouped))
    }
    for backend in subProviders {
      let id = provider.instanceId + ":" + backend.name
      let matches = current.filter { $0.model.subProvider == backend.name }
      guard !matches.isEmpty || backend.unavailableReason != nil else { continue }
      result.append(.init(id: id, title: backend.name, entries: matches,
        open: !collapsed.contains(id) && backend.unavailableReason == nil,
        disclosure: backend.unavailableReason == nil, status: backend.unavailableReason))
    }
    let legacy = models.filter { $0.model.isLegacy == true }
    if !legacy.isEmpty {
      result.append(.init(id: "older", title: "Older models", entries: legacy,
        open: older.contains(provider.instanceId), disclosure: true))
    }
    return result
  }

  private func canChoose(_ entry: ModelPickerEntry) -> Bool {
    guard providerLock?.includes(entry.provider) != false else { return false }
    guard let multiple, let checkedModels else { return true }
    return checkedModels.count < multiple.limit || checkedModels.contains { $0.pickerKey == entry.id }
  }

  private func rowID(_ entry: ModelPickerEntry, in section: Section) -> String { section.id + ":" + entry.id }

  private var keyboardRows: [(String, ModelPickerEntry?)] {
    sections.flatMap { section in
      let rows: [(String, ModelPickerEntry?)] = section.open
        ? section.entries.filter { $0.available && online && canChoose($0) }.map { (rowID($0, in: section), $0) } : []
      return (section.disclosure ? [(section.id, nil)] : []) + rows
    }
  }

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: style.corner(Overlay.corner))
    VStack(spacing: 0) {
      header
      HStack(spacing: 0) {
        if showsRail { rail }
        list
      }
      if (selectedModel != nil && availableSelection) || multiple != nil {
        Divider()
        footer.layoutPriority(1)
      }
    }
    .font(Font(style.font(-1)))
    .foregroundStyle(Color(nsColor: style.text))
    .tint(accent)
    .background {
      shape.fill(Color(nsColor: style.overlaySurface))
    }
    .clipShape(shape)
    .overlay { shape.strokeBorder(Color(nsColor: style.overlayEdge), lineWidth: 1 / max(1, displayScale)) }
    .shadow(color: .black.opacity(style.dark ? 0.3 : 0.18), radius: 18, y: 6)
    .onExitCommand(perform: close)
    .onAppear {
      providerID = provider?.instanceId
      held = (viewKey, currentSections)
      if initiallyFocusThinking { traitFocus = traitOrder.first }
    }
    .task {
      if multiple == nil { providerLock = await loadProviderLock() }
    }
    .task {
      guard online, let preferences = await loadPreferences(), !Task.isCancelled else { return }
      modelOrder = preferences.providerModelPreferences ?? [:]
      if let synced = preferences.favorites, !favoritesEdited {
        favorites = Set(synced.map { favorite in
          let agent = baseCatalog.first { $0.instanceId == favorite.provider }
          return FoxModel.pickerKey(favorite.provider, agent?.pickerModel(favorite.model)?.slug ?? favorite.model)
        })
      }
    }
    .task(id: refreshKey) {
      guard let instance = provider?.instanceId, online, multiple == nil else { return }
      scanning = true
      let refreshed = await refreshProvider(instance)
      if Task.isCancelled { return }
      if let refreshed { scoped[instance] = refreshed }
      scanning = false
    }
    .onChange(of: query) { _, _ in cursor = nil }
    .onChange(of: viewKey) { _, _ in held = (viewKey, currentSections) }
  }

  private var header: some View {
    HStack(spacing: 6) {
      Image(systemName: "magnifyingglass").font(.system(size: 12, weight: .medium)).foregroundStyle(muted)
        .accessibilityHidden(true)
      ModelPickerSearch(text: $query, focus: initiallyFocusThinking && searchFocus == 0 && !traitOrder.isEmpty ? nil : searchFocus,
        font: style.font(-1), command: searchCommand, shortcut: searchShortcut)
      if scanning {
        ProgressView().controlSize(.small).scaleEffect(0.7).frame(width: 14, height: 14)
          .help("Checking for workspace models").accessibilityLabel("Checking for workspace models")
      }
      if !query.isEmpty {
        Button {
          query = ""
          searchFocus += 1
        } label: {
          Image(systemName: "xmark.circle.fill").foregroundStyle(muted)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(NativeStrings.text("Clear search"))
      }
    }
    .padding(.horizontal, 9)
    .frame(height: showsSearch ? Overlay.field : 1)
    .background(Color(nsColor: style.text).opacity(0.08), in: RoundedRectangle(cornerRadius: style.corner(9)))
    .opacity(showsSearch ? 1 : 0)
    .padding(.horizontal, Overlay.inset)
    .padding(.top, showsSearch ? Overlay.inset : 0)
    .padding(.bottom, showsSearch ? Overlay.inset : 5)
  }

  private var rail: some View {
    ScrollView {
      VStack(spacing: 2) {
        ForEach(shownAgents, id: \.instanceId) { agent in
          let chosen = agent.instanceId == provider?.instanceId && !searching
          Button {
            browse(agent)
          } label: {
            Image(nsImage: agent.icon(style)).resizable().scaledToFit().frame(width: 18, height: 18)
              .opacity(agent.pickerStatus == nil ? 1 : 0.5)
              .frame(width: 32, height: 32)
              .background(chosen ? Color(nsColor: style.text).opacity(0.1) : .clear,
                in: RoundedRectangle(cornerRadius: style.corner(8)))
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(agent.title)
          .accessibilityValue(agent.pickerStatus ?? "")
          .accessibilityAddTraits(chosen ? .isSelected : [])
          .help([agent.title, agent.pickerStatus].compactMap { $0 }.joined(separator: ", "))
        }
      }
      .padding(.bottom, 6)
      .frame(width: ModelPickerPlacement.rail)
    }
    .scrollIndicators(.never)
    .frame(width: ModelPickerPlacement.rail)
  }

  private var list: some View {
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          if !online { statusRow("Offline. Showing the last available catalog.") }
          if sections.isEmpty {
            statusRow(searching ? "No matching models" : "No models available")
          }
          ForEach(sections) { section in
            sectionHeader(section)
              .padding(.top, section.id == sections.first?.id ? 0 : Measures.pickerGroupTop)
              .padding(.bottom, section.open ? Measures.pickerHeaderGap : 0).id(section.id)
            if section.open {
              ForEach(section.entries) { entry in
                row(entry, section: section).id(rowID(entry, in: section))
              }
            }
          }
          if online, let provider, providerLock?.includes(provider) == false, let continueElsewhere,
            let model = ModelPickerCatalog.continuation(with: provider) {
            linkRow(said("Continue in a new chat with %1$@", provider.title), "arrow.triangle.branch") {
              close()
              continueElsewhere(model)
            }
          }
          ForEach(searching ? catalog : [provider].compactMap { $0 }, id: \.instanceId) { agent in
            ForEach((agent.updateRequiredModels ?? []).filter {
              !searching || $0.name.localizedStandardContains(query) || $0.slug.localizedStandardContains(query)
            }, id: \.slug) { model in
              statusRow("\(model.name) requires provider version \(model.minVersion).")
            }
          }
          if online && (catalog.isEmpty || sections.contains(where: { $0.status != nil })
            || provider?.models.isEmpty == true || provider?.updateRequiredModels?.isEmpty == false) {
            if let provider, signsIn(provider) {
              linkRow(signInTitle(provider), "person.crop.circle") {
                close()
                signIn?(provider)
              }
            }
            setupRow("Open agent settings", "arrow.up.right")
          }
          else if online && !searching { setupRow("Set up another agent", "plus") }
        }
        .padding(.leading, showsRail ? 0 : Overlay.inset)
        .padding(.trailing, Overlay.inset)
        .padding(.bottom, Overlay.inset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(ThinScrollers())
      }
      .onChange(of: cursor) { _, value in
        if let value { proxy.scrollTo(value) }
      }
    }
  }

  func signsIn(_ agent: Provider) -> Bool {
    signIn != nil && canSignIn(agent) && !searching && agent.auth?.status == "unauthenticated" && agent.enabled != false && agent.installed != false
  }

  private func signInTitle(_ agent: Provider) -> String {
    agent.driver == "codex" ? "Sign in with ChatGPT"
      : NativeStrings.text("Sign in to %@").replacingOccurrences(of: "%@", with: agent.title)
  }

  @ViewBuilder private func setupRow(_ title: String, _ symbol: String) -> some View {
    if let setupWay { statusRow(setupWay) } else { linkRow(title, symbol) }
  }

  private func linkRow(_ title: String, _ symbol: String, action: (() -> Void)? = nil) -> some View {
    Button(action: action ?? setUp) {
      HStack(spacing: 8) {
        Image(systemName: symbol).font(.system(size: 11, weight: .medium)).frame(width: 14)
        Text(NativeStrings.text(title))
        Spacer(minLength: 0)
      }
      .foregroundStyle(hovered == title ? litInk : muted)
      .padding(.horizontal, 8)
      .frame(height: rowHeight)
      .background(hovered == title ? chosenFill : .clear, in: RoundedRectangle(cornerRadius: style.corner(7)))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { inside in
      if inside { hovered = title } else if hovered == title { hovered = nil }
    }
  }

  private func statusRow(_ title: String) -> some View {
    Text(title).font(Font(style.font(-1))).foregroundStyle(muted).padding(8)
      .fixedSize(horizontal: false, vertical: true)
  }

  @ViewBuilder private func sectionHeader(_ section: Section) -> some View {
    if section.disclosure {
      Button {
        toggle(section.id)
      } label: {
        HStack(spacing: 8) {
          Image(systemName: section.open ? "chevron.down" : "chevron.right")
          Text(section.title)
          Spacer()
        }
        .frame(minHeight: 24)
        .padding(.horizontal, 8)
        .contentShape(Rectangle())
        .background(cursor == section.id ? hover : .clear, in: RoundedRectangle(cornerRadius: style.corner(5)))
      }
      .buttonStyle(.plain)
      .accessibilityValue(section.open ? "Expanded" : "Collapsed")
    } else {
      HStack(spacing: 8) {
        Text(NativeStrings.text(section.title)).fontWeight(.medium).accessibilityAddTraits(.isHeader)
        if let status = section.status { Text(status).fontWeight(.regular) }
      }
      .font(Font(style.font(-3, .medium)))
      .foregroundStyle(muted)
      .padding(.horizontal, 8)
      .frame(minHeight: max(24, style.size + 5), alignment: .leading)
    }
  }

  private func row(_ entry: ModelPickerEntry, section: Section) -> some View {
    let key = rowID(entry, in: section)
    let favorite = favorites.contains(entry.id)
    let selected = selection?.instanceId == entry.provider.instanceId
      && entry.provider.pickerModel(selection?.model ?? "")?.slug == entry.model.slug
    let checked = checkedModels?.contains { $0.pickerKey == entry.id } ?? selected
    let mayChoose = canChoose(entry)
    let showSymbol = ["favorites", "recent"].contains(section.id)
      && Set(section.entries.map { $0.provider.instanceId }).count > 1
    let detail = (entry.model.description ?? entry.model.notice).map { NativeStrings.text($0) }
    let lit = cursor == key || (hovered == key && entry.available && online && mayChoose)
    let ink = lit ? litInk : Color(nsColor: style.text), quiet = lit ? litInk : muted, tint = lit ? litInk : accent
    return HStack(spacing: 0) {
      Button {
        let time = ProcessInfo.processInfo.systemUptime
        let doubleClick = lastClick.map { $0.0 == entry.id && time - $0.1 <= NSEvent.doubleClickInterval } ?? false
        lastClick = (entry.id, time)
        if extendsSelection { extend(entry) } else { activate(entry, closeAfter: doubleClick) }
      } label: {
        HStack(spacing: 8) {
          if checkedModels != nil {
            Image(systemName: checked ? "checkmark.square.fill" : "square")
              .foregroundStyle(checked ? tint : quiet).accessibilityHidden(true)
          }
          if showSymbol {
            Image(nsImage: entry.provider.icon(style)).resizable().scaledToFit().frame(width: 14, height: 14)
              .accessibilityHidden(true)
          }
          Text(entry.model.rowName).lineLimit(1).layoutPriority(1)
          if entry.model.isFree {
            Text(NativeStrings.text("Free")).font(Font(style.font(-3))).foregroundStyle(quiet).fixedSize()
              .padding(.horizontal, 5).padding(.vertical, 1).overlay(Capsule().stroke(quiet.opacity(0.5)))
          }
          if entry.model.badge == "new" {
            Circle().fill(tint).frame(width: 4, height: 4).accessibilityLabel("New")
          }
          if let detail {
            Text(detail).font(Font(style.font(-2))).foregroundStyle(quiet).lineLimit(1)
          }
          Spacer(minLength: 0)
          if let context = entry.context {
            Text(context).font(Font(style.font(-2))).monospacedDigit().foregroundStyle(quiet)
              .accessibilityHidden(true)
          }
          if checkedModels == nil {
            Image(systemName: "checkmark").font(.system(size: 10, weight: .semibold))
              .foregroundStyle(tint).opacity(checked ? 1 : 0).frame(width: 12).accessibilityHidden(true)
          }
        }
        .padding(.leading, 8)
        .frame(minHeight: rowHeight)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(!entry.available || !online || !mayChoose)
      .accessibilityLabel(entry.model.rowName)
      .accessibilityValue([checkedModels == nil ? nil : (checked ? "Checked" : "Unchecked"),
        entry.model.isFree ? NativeStrings.text("Free") : nil, detail,
        entry.context.map { $0 + " token context" }].compactMap { $0 }.joined(separator: ", "))
      .accessibilityAddTraits(checked ? .isSelected : [])
      .help([entry.model.name, entry.provider.title, detail, entry.context.map { $0 + " token context" },
        providerLock?.includes(entry.provider) == false ? "Start a new chat to switch providers." : nil,
        chooseSeveral == nil ? nil : "Shift-click to select several models."]
        .compactMap { $0 }.joined(separator: " · "))
      Button {
        if favorites.remove(entry.id) == nil { favorites.insert(entry.id) }
        favoritesEdited = true
        saveFavorites(favorites, entry.id)
      } label: {
        Image(systemName: favorite ? "star.fill" : "star")
          .font(.system(size: 11)).foregroundStyle(favorite ? tint : quiet)
          .opacity(favorite || hovered == key || cursor == key ? 1 : 0)
          .frame(width: 24, height: rowHeight)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(!online || !canWriteFavorites)
      .accessibilityLabel(favorite ? "Remove \(entry.model.name) from favourites" : "Add \(entry.model.name) to favourites")
    }
    .foregroundStyle(ink)
    .background(lit ? chosenFill : selected ? Color(nsColor: style.text).opacity(0.07) : .clear, in: RoundedRectangle(cornerRadius: style.corner(7)))
    .onHover { inside in
      if inside { hovered = key } else if hovered == key { hovered = nil }
    }
  }

  private var footer: some View {
    ViewThatFits(in: .vertical) {
      footerControls
      ScrollView { footerControls }
    }
    .fixedSize(horizontal: false, vertical: false)
  }

  private var footerControls: some View {
    VStack(alignment: .leading, spacing: 8) {
      if let model = selectedModel, let selection {
        if let option = model.thinkingOption, !option.pickerValues.isEmpty, multiple == nil || option.type == "select" {
          VStack(alignment: .leading, spacing: 5) {
            steps("Thinking", option, selection, focus: .thinking).help(thinkingHelp)
            if let words = traitDetail(model, selection) {
              Text(words).font(Font(style.font(-3))).foregroundStyle(muted).lineLimit(1).help(words)
            }
          }
        }
        if let words = speedDetail(model, selection) {
          VStack(alignment: .leading, spacing: 5) {
            speed(model, selection)
            Text(words).font(Font(style.font(-3))).foregroundStyle(muted).lineLimit(1).help(words)
          }
          HStack(spacing: 10) {
            Spacer(minLength: 0)
            closing(model, selection)
          }
        } else {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 10) {
            speed(model, selection)
            Spacer(minLength: 0)
            closing(model, selection)
          }
          VStack(alignment: .leading, spacing: 6) {
            speed(model, selection)
            HStack(spacing: 10) {
              Spacer(minLength: 0)
              closing(model, selection)
            }
          }
        }
        }
      } else if let multiple {
        raceCount(multiple)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private func speed(_ model: Provider.Model, _ selection: FoxModel) -> some View {
    if multiple == nil {
      if let option = model.speedOption {
        steps("Speed", option, selection, focus: .speed).help(fastHelp)
      } else {
        HStack(spacing: 8) {
          Text(NativeStrings.text("Speed")).frame(minWidth: 52, minHeight: 26, alignment: .leading)
          Text(NativeStrings.text(scanning && scoped[selection.instanceId] == nil ? "Checking…" : "Standard only"))
        }
        .font(Font(style.font(-2))).foregroundStyle(muted)
        .fixedSize()
        .accessibilityElement(children: .combine)
      }
    }
  }

  @ViewBuilder private func closing(_ model: Provider.Model, _ selection: FoxModel) -> some View {
    if multiple == nil && !model.moreOptions.isEmpty {
      Menu(NativeStrings.text("More options")) {
        ForEach(model.moreOptions, id: \.id) { option in
          Menu(NativeStrings.text(option.label)) {
            ForEach(Array(option.pickerValues.enumerated()), id: \.offset) { _, value in
              Button {
                change(option, to: value.value, selection: selection)
              } label: {
                if option.value(in: selection) == value.value { Label(value.title, systemImage: "checkmark") }
                else { Text(value.title) }
              }
              .help(value.detail.map { NativeStrings.text($0) } ?? "")
            }
          }
        }
      }
      .menuStyle(.borderlessButton)
      .font(Font(style.font(-2)))
      .fixedSize()
      .focusable()
      .focused($traitFocus, equals: .more)
      .onKeyPress(keys: [.tab]) { moveTraitFocus(from: .more, back: $0.modifiers.contains(.shift)) }
      .disabled(!online || !availableSelection)
    }
    if let several {
      Text(said("%1$@ models, each in its own folder copy", String(several.count))).font(Font(style.font(-2))).foregroundStyle(muted)
    } else if multiple == nil && availableSelection {
      Button(NativeStrings.text(savedDefault == selection ? "Saved for new chats" : "Use for new chats")) {
        saveDefault(selection, model)
        savedDefault = selection
      }
      .buttonStyle(.plain)
      .fixedSize()
      .font(Font(style.font(-2, .medium)))
      .foregroundStyle(accent)
      .focusable()
      .focused($traitFocus, equals: .saveDefault)
      .onKeyPress(keys: [.tab]) { moveTraitFocus(from: .saveDefault, back: $0.modifiers.contains(.shift)) }
      .disabled(savedDefault == selection)
    } else if let multiple {
      raceCount(multiple)
    }
  }

  private func traitDetail(_ model: Provider.Model, _ selection: FoxModel) -> String? {
    let thinking = model.thinkingOption.flatMap { option in option.pickerValues.first { $0.value == option.value(in: selection) } }
    let words = [adjustment,
      promptThinking.map { said("%1$@ is set by your prompt. It can take longer and use more of your limit.", $0.label) } ?? thinking?.thinkingDetail].compactMap { $0 }
    return words.isEmpty ? nil : words.joined(separator: " ")
  }

  private func speedDetail(_ model: Provider.Model, _ selection: FoxModel) -> String? {
    guard multiple == nil, let option = model.speedOption else { return nil }
    return option.pickerValues.first { $0.value == option.value(in: selection) }?.speedDetail.map { NativeStrings.text($0) }
  }

  private func raceCount(_ multiple: ModelPickerMultiple) -> some View {
    Text("\(checkedModels?.count ?? 0) of \(multiple.limit) selected")
      .font(Font(style.font(-1))).foregroundStyle(muted)
      .frame(maxWidth: .infinity, alignment: .trailing)
  }

  private func steps(_ title: String, _ option: Provider.Option, _ selection: FoxModel, focus: Trait) -> some View {
    let values = option.pickerValues
    let current = values.firstIndex { $0.value == option.value(in: selection) } ?? 0
    func move(_ by: Int) {
      let next = min(max(0, current + by), values.count - 1)
      change(option, to: values[next].value, selection: selection)
    }
    func pick(_ index: Int) { move(index - current) }
    return HStack(alignment: .top, spacing: 8) {
      Text(NativeStrings.text(title)).font(Font(style.font(-2))).foregroundStyle(muted)
        .frame(minWidth: 52, minHeight: 26, alignment: .leading)
      if values.count > ModelPickerPlacement.segments {
        slider(values.map(\.title), current, pick)
      } else {
        segments(values.map(\.title), current, pick)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityValue(values[current].title)
    .accessibilityAdjustableAction { move($0 == .increment ? 1 : -1) }
    .disabled(!online || !availableSelection || values.count < 2 || (focus == .thinking && promptThinking?.isInBody == true))
    .contentShape(.focusEffect, RoundedRectangle(cornerRadius: style.corner(8)))
    .focusable()
    .focused($traitFocus, equals: focus)
    .onKeyPress(keys: [.leftArrow, .rightArrow]) { press in
      move(press.key == .leftArrow ? -1 : 1)
      return .handled
    }
    .onKeyPress(keys: [.tab]) { moveTraitFocus(from: focus, back: $0.modifiers.contains(.shift)) }
    .accessibilityLabel(title)
  }

  private func segments(_ labels: [String], _ current: Int, _ pick: @escaping (Int) -> Void) -> some View {
    HStack(spacing: 2) {
      ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
        Button { pick(index) } label: {
          Text(NativeStrings.text(label)).font(Font(style.font(-2, .medium))).lineLimit(1)
            .padding(.horizontal, 9)
            .frame(height: 22)
            .foregroundStyle(index == current ? litInk : Color(nsColor: style.text))
            .background(index == current ? chosenFill : .clear, in: RoundedRectangle(cornerRadius: style.corner(11)))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
    }
    .padding(2)
    .background(Color(nsColor: style.text).opacity(0.08), in: RoundedRectangle(cornerRadius: style.corner(13)))
    .fixedSize()
  }

  private func slider(_ labels: [String], _ current: Int, _ pick: @escaping (Int) -> Void) -> some View {
    let name = NativeStrings.text(labels[current]), font = style.font(-2, .semibold)
    let width = ceil(name.size(withAttributes: [.font: font]).width)
    return GeometryReader { area in
      let cell = area.size.width / CGFloat(labels.count)
      let dot = style.terminal ? AnyShape(Rectangle()) : AnyShape(Circle())
      ZStack(alignment: .topLeading) {
        Color(nsColor: style.text).opacity(0.14).frame(width: area.size.width - cell, height: 4)
          .clipShape(RoundedRectangle(cornerRadius: style.corner(2))).offset(x: cell / 2, y: 11)
        chosenFill.frame(width: cell * CGFloat(current), height: 4)
          .clipShape(RoundedRectangle(cornerRadius: style.corner(2))).offset(x: cell / 2, y: 11)
        ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
          let side: CGFloat = index == current ? 14 : 6
          dot.fill(index <= current ? chosenFill : Color(nsColor: style.overlayMuted))
            .frame(width: side, height: side).frame(width: cell, height: 26)
            .contentShape(Rectangle())
            .help(NativeStrings.text(label))
            .offset(x: cell * CGFloat(index))
        }
        Text(name).font(Font(font)).foregroundStyle(Color(nsColor: style.text))
          .fixedSize().frame(height: 16)
          .offset(x: ModelPickerPlacement.nameStart(width: width, center: cell * (CGFloat(current) + 0.5), area: area.size.width), y: 25)
      }
      // The steps are placed by offsets, so without this the last one is outside the area for clicks.
      .frame(width: area.size.width, height: area.size.height, alignment: .topLeading)
      .contentShape(Rectangle())
      .gesture(DragGesture(minimumDistance: 0).onChanged { press in
        let index = min(labels.count - 1, max(0, Int(press.location.x / cell)))
        if index != current { pick(index) }
      })
    }
    .frame(height: 40)
  }

  private var traitOrder: [Trait] {
    guard let model = selectedModel, availableSelection else { return [] }
    var order = [Trait]()
    if online {
      if let thinking = model.thinkingOption, thinking.pickerValues.count > 1,
        promptThinking?.isInBody != true, multiple == nil || thinking.type == "select" { order.append(.thinking) }
      if multiple == nil && model.speedOption != nil { order.append(.speed) }
      if multiple == nil && !model.moreOptions.isEmpty { order.append(.more) }
    }
    if checkedModels == nil && savedDefault != selection { order.append(.saveDefault) }
    return order
  }

  private func moveTraitFocus(from focus: Trait, back: Bool) -> KeyPress.Result {
    let order = traitOrder
    if let index = order.firstIndex(of: focus), order.indices.contains(index + (back ? -1 : 1)) {
      traitFocus = order[index + (back ? -1 : 1)]
    } else {
      searchFocus += 1
    }
    return .handled
  }

  private func change(_ option: Provider.Option, to value: ModelValue, selection: FoxModel) {
    guard online, availableSelection else { return }
    if option.id == selectedModel?.thinkingOption?.id {
      if let thinking = promptThinking {
        guard !thinking.isInBody else { return }
        prompt = thinking.remaining
        updatePrompt(thinking.remaining)
      }
      adjustment = nil
    }
    guard value != option.value(in: selection) else { return }
    let next = selection.setting(option.id, to: value)
    self.selection = next
    if let multiple {
      multiple.update(next)
      raceSelection = multiple.models
    } else if let several, let chooseSeveral {
      let updated = several.map { $0.pickerKey == next.pickerKey ? next : $0 }
      self.several = updated
      chooseSeveral(updated)
    } else {
      choose(next)
    }
  }

  private var extendsSelection: Bool {
    chooseSeveral != nil && NSApp.currentEvent?.modifierFlags.contains(.shift) == true
  }

  static func toggling(_ value: FoxModel, in models: [FoxModel]) -> [FoxModel] {
    guard models.contains(where: { $0.pickerKey == value.pickerKey }) else { return models + [value] }
    return models.count > 1 ? models.filter { $0.pickerKey != value.pickerKey } : models
  }

  private func extend(_ entry: ModelPickerEntry) {
    guard online, entry.available, canChoose(entry), let chooseSeveral else { return }
    let next = entry.model.selecting(instance: entry.provider.instanceId, replacing: nil, previous: nil,
      saved: savedOptions(entry.provider.instanceId, entry.model.slug)).model
    if providerID == nil { providerID = provider?.instanceId }
    let models = Self.toggling(next, in: several ?? [selection].compactMap { $0 })
    several = models.count > 1 ? models : nil
    selection = models.first { $0.pickerKey == next.pickerKey } ?? models.first
    adjustment = nil
    chooseSeveral(models)
  }

  private func activate(_ entry: ModelPickerEntry, closeAfter: Bool) {
    guard online, entry.available, canChoose(entry) else { return }
    let existing = multiple?.models.first { $0.pickerKey == entry.id }
    let result = entry.model.selecting(instance: entry.provider.instanceId,
      replacing: selection, previous: selectedModel,
      saved: savedOptions(entry.provider.instanceId, entry.model.slug))
    let switched = selection?.pickerKey != result.model.pickerKey
    if providerID == nil { providerID = provider?.instanceId }
    selection = existing ?? result.model
    if let multiple {
      multiple.toggle(existing ?? result.model)
      raceSelection = multiple.models
      if existing != nil { selection = multiple.models.last }
    } else {
      if switched || result.adjustment != nil { adjustment = result.adjustment }
      several = nil
      choose(result.model)
      if closeAfter {
        if let adjustment { notifyAdjustment(adjustment) }
        close()
      }
    }
  }

  private func browse(_ agent: Provider) {
    providerID = agent.instanceId
    query = ""
    cursor = nil
    searchFocus += 1
  }

  private func toggle(_ id: String) {
    if id == "older", let instance = provider?.instanceId {
      if older.remove(instance) == nil { older.insert(instance) }
    } else if collapsed.remove(id) == nil {
      collapsed.insert(id)
    }
  }

  private func searchCommand(_ selector: Selector) -> Bool {
    switch selector {
    case #selector(NSResponder.moveDown(_:)), #selector(NSResponder.moveUp(_:)):
      let rows = keyboardRows
      guard !rows.isEmpty else { return true }
      let direction = selector == #selector(NSResponder.moveDown(_:)) ? 1 : -1
      let current = rows.firstIndex { $0.0 == cursor } ?? (direction > 0 ? -1 : rows.count)
      cursor = rows[min(max(0, current + direction), rows.count - 1)].0
    case #selector(NSResponder.insertNewline(_:)):
      let rows = keyboardRows
      if let row = rows.first(where: { $0.0 == cursor })
        ?? rows.first(where: { $0.1?.id == selection?.pickerKey })
        ?? rows.first(where: { $0.1 != nil }) {
        if let entry = row.1 {
          if extendsSelection { extend(entry) } else { activate(entry, closeAfter: true) }
        } else { toggle(row.0) }
      }
    case #selector(NSResponder.insertTab(_:)), #selector(NSResponder.insertBacktab(_:)):
      let order = traitOrder
      guard let next = selector == #selector(NSResponder.insertBacktab(_:)) ? order.last : order.first
      else { return false }
      traitFocus = next
    case #selector(NSResponder.cancelOperation(_:)):
      close()
    default:
      return false
    }
    return true
  }

  private func searchShortcut(_ event: NSEvent) -> Bool {
    let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
    let key = event.charactersIgnoringModifiers?.lowercased()
    let configured = KeyboardShortcutRows.resolved(keybindings).last { rule in
      (rule.command.hasPrefix("modelPicker.") || rule.command == "composer.effort")
        && rule.whenAst?.matches(["modelPickerOpen": true, "isDesktop": true, "isMac": true,
          "editableFocus": true, "composerFocus": false]) != false
        && rule.shortcut.binding.map { $0.key == key && $0.flags == flags.rawValue } == true
    }?.command

    if configured == "modelPicker.toggle" { close(); return true }
    if configured == "composer.effort" {
      traitFocus = traitOrder.first
      return traitFocus != nil
    }
    let jumpName = "modelPicker.jump."
    let number: Int?
    if let configured, configured.hasPrefix(jumpName) {
      number = Int(configured.dropFirst(jumpName.count))
    } else {
      number = configured == nil && keybindings == nil && flags == .command ? key.flatMap(Int.init) : nil
    }
    if let number, number > 0 {
      var seen = Set<String>()
      let entries = keyboardRows.compactMap { $0.1 }.filter { seen.insert($0.id).inserted }
      guard entries.indices.contains(number - 1) else { return false }
      activate(entries[number - 1], closeAfter: true)
      return true
    }
    let direction: Int
    switch configured {
    case "modelPicker.previousProvider": direction = -1
    case "modelPicker.nextProvider": direction = 1
    default:
      let vertical = flags == [.command, .shift] && [125, 126].contains(event.keyCode) && keybindings == nil
      guard vertical || (flags == .command && [123, 124].contains(event.keyCode)) else { return false }
      direction = [124, 125].contains(event.keyCode) ? 1 : -1
    }
    let agents = shownAgents
    guard !agents.isEmpty else { return false }
    let index = agents.firstIndex { $0.instanceId == provider?.instanceId } ?? 0
    browse(agents[(index + direction + agents.count) % agents.count])
    return true
  }

}

private struct ModelPickerSearch: NSViewRepresentable {
  @SwiftUI.Binding var text: String
  let focus: Int?
  let font: NSFont
  let command: (Selector) -> Bool
  var shortcut: (NSEvent) -> Bool = { _ in false }

  final class Field: NSTextField {
    var shortcut: ((NSEvent) -> Bool)?
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
      if currentEditor() != nil, shortcut?(event) == true { return true }
      return super.performKeyEquivalent(with: event)
    }
  }

  final class Coordinator: NSObject, NSTextFieldDelegate {
    var parent: ModelPickerSearch
    var lastFocus: Int?
    init(_ parent: ModelPickerSearch) { self.parent = parent }
    func controlTextDidChange(_ obj: Notification) {
      if let field = obj.object as? NSTextField { parent.text = field.stringValue }
    }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
      parent.command(selector)
    }
  }

  func makeCoordinator() -> Coordinator { Coordinator(self) }
  func makeNSView(context: Context) -> Field {
    let field = Field()
    field.placeholderString = NativeStrings.text("Search models")
    field.setAccessibilityLabel("Search models")
    field.isBezeled = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.delegate = context.coordinator
    field.cell?.usesSingleLineMode = true
    return field
  }

  func updateNSView(_ field: Field, context: Context) {
    context.coordinator.parent = self
    field.shortcut = shortcut
    field.font = font
    if field.stringValue != text { field.stringValue = text }
    if let focus, context.coordinator.lastFocus != focus {
      context.coordinator.lastFocus = focus
      DispatchQueue.main.async { [weak field] in
        if let field { field.window?.makeFirstResponder(field) }
      }
    }
  }
}
