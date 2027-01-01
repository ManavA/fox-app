import AppKit
@testable import FoxKit
import Testing

@testable import FoxMac

@Test @MainActor func modelPickerStaysInsideEveryWindowWidth() {
  for width: CGFloat in [500, 778, 1230, 1800] {
    let bounds = CGRect(x: 0, y: 0, width: width, height: 700)
    for y: CGFloat in [24, 350, 650] {
      let anchor = CGRect(x: width - 100, y: y, width: 80, height: 28)
      for flipped in [false, true] {
        let panel = ModelPickerPlacement.frame(in: bounds, anchor: anchor, flipped: flipped)
        #expect(bounds.insetBy(dx: 8, dy: 8).contains(panel))
        #expect(!panel.intersects(anchor))
        #expect(panel.width == 380)
      }
    }
  }
}

@Test @MainActor func modelPickerNamesTheChosenStepWithoutCuttingIt() {
  let area: CGFloat = 296
  for width: CGFloat in [20, 64, 150, 290] {
    for index in 0..<7 {
      let center = area / 7 * (CGFloat(index) + 0.5)
      let start = ModelPickerPlacement.nameStart(width: width, center: center, area: area)
      #expect(start >= 0 && start + width <= area)
      if center >= width / 2, center <= area - width / 2 { #expect(abs(start + width / 2 - center) < 0.01) }
    }
  }
}

@Test @MainActor func modelPickerDecodesCatalogDetailsAndBuildsTraits() throws {
  let provider = try modelPickerFixture()[0]
  let model = provider.models[0]
  let baseline = FoxModel(instanceId: provider.instanceId, model: model.slug)
  #expect(model.description == "Fast everyday work")
  #expect(ModelPickerEntry(provider: provider, model: model).context == "256K")
  #expect(model.effort(baseline) == "Medium")
  #expect(model.speed(baseline) == nil && model.speedWords(baseline) == "Standard")
  #expect(model.speed(baseline.setting("serviceTier", to: .choice("fast"))) == "Fast")
  #expect(model.speedOption?.pickerValues.last?.speedDetail == "Uses your limit faster")
  #expect(model.moreOptions.map(\.id) == ["contextWindow"])
  #expect(model.thinkingOption?.pickerValues.map(\.label) == ["Low", "Medium", "High", "Extra high", "Max", "Ultra"])
  let small = provider.models[1]
  let previous = baseline.setting("reasoningEffort", to: .choice("ultra"))
  let result = small.selecting(instance: provider.instanceId, replacing: previous, previous: model)
  #expect(small.effort(result.model) == "High")
  #expect(result.adjustment == "Changed from Ultra to High for this model.")
  #expect(provider.pickerModel("preferred")?.slug == baseline.model)
  #expect(model.raceEffort(previous) == RaceModelEffort(id: "reasoningEffort", value: "ultra", label: "Ultra"))
  #expect(model.raceEffort(baseline) == nil)
}

@Test @MainActor func modelPickerRecognizesWorkspaceModelsAndPromptThinking() throws {
  let fixture = #"""
    {"instanceId":"studio","driver":"custom","models":[{"slug":"machine","name":"Machine"}],
      "workspaceSnapshots":[{"cwd":"/sample/project","checkedAt":"2026-12-30T00:00:00Z","models":[
        {"slug":"workspace","name":"Workspace","capabilities":{"optionDescriptors":[
          {"id":"reasoning","label":"Thinking","type":"select","currentValue":"high",
            "promptInjectedValues":["ultrathink"],"options":[
              {"id":"high","label":"High"},{"id":"ultrathink","label":"Ultrathink"}]}
        ]}}
      ]}]}
    """#
  let provider = try JSONDecoder().decode(Provider.self, from: Data(fixture.utf8))
  let scoped = provider.scopedModels(cwd: "/sample/project")
  #expect(provider.scopedModels(cwd: "/sample/other").models.map(\.slug) == ["machine"])
  let option = try #require(scoped.models.first?.thinkingOption)
  #expect(option.pickerValues.map(\.label) == ["High"])
  let prefix = try #require(ModelPickerPromptThinking(prompt: "Ultrathink: Check the route", option: option))
  #expect(prefix.label == "Ultrathink" && prefix.remaining == "Check the route" && !prefix.isInBody)
  #expect(ModelPickerPromptThinking(prompt: "Please ultrathink about the route", option: option)?.isInBody == true)
}

@Test @MainActor func modelPickerReadsHostFavoritesAndThreadSwitching() throws {
  let fixture = #"""
    {"favorites":[{"provider":"studio","model":"sol"}],
      "providerModelPreferences":{"studio":{"hiddenModels":["old"],"modelOrder":["luna","sol"]}}}
    """#
  let preferences = try JSONDecoder().decode(ProviderPickerPreferences.self, from: Data(fixture.utf8))
  #expect(preferences.favorites?.first?.model == "sol")
  #expect(preferences.providerModelPreferences?["studio"]?.hiddenModels == ["old"])
  #expect(FoxModel.pickerFavorite(FoxModel.pickerKey("studio", "sol"))?.provider == "studio")
  #expect(FoxModel.pickerFavorite("invalid") == nil)
  let projection = #"""
    {"thread":{"id":"chat","activeProviderThreadId":"thread"},
      "runs":[{"status":"running","providerThreadId":"thread"}],
      "providerThreads":[{"id":"thread","appThreadId":"chat","providerSessionId":"session"}],
      "providerSessions":[{"id":"session","status":"ready",
        "capabilities":{"sessions":{"supportsProviderSwitchingViaHandoff":false}}}]}
    """#
  let locked = try JSONDecoder().decode(ModelPickerSession.self, from: Data(projection.utf8))
  let unlocked = try JSONDecoder().decode(ModelPickerSession.self,
    from: Data(projection.replacingOccurrences(of: "false", with: "true").utf8))
  #expect(!locked.allowsProviderSwitching)
  #expect(unlocked.allowsProviderSwitching)
  let providers = try modelPickerFixture()
  let lock = ModelPickerProviderLock(active: providers[0])
  #expect(lock.includes(providers[0]))
  #expect(!lock.includes(providers[1]))
}

@Test @MainActor func modelPickerSearchHistoryAndAvailability() throws {
  let providers = try modelPickerFixture()
  let catalog = ModelPickerCatalog(providers: providers)
  #expect(catalog.matching("everyday sol").count == 1)
  #expect(catalog.matching("older").first?.model.isLegacy == true)
  #expect(catalog.matching("offline ready").first?.available == true)
  #expect(catalog.entries.filter { $0.provider.instanceId == "signed-out" }.allSatisfy { !$0.available })
  #expect(catalog.recent(catalog.entries.map(\.id)).count == 3)
  let entry = try #require(catalog.entries.first)
  #expect(catalog.recent([entry.id, entry.id, "missing"]).map(\.id) == [entry.id])
  #expect(providers.last?.pickerStatus == "Not signed in")
}

@Test @MainActor func modelPickerButtonAdaptsToTheAvailableSpace() {
  let label = ModelPickerButtonLabel(common: "6.2 Sol", traits: ["High", "Fast"])
  let font = NSFont.systemFont(ofSize: 13)
  #expect(label.display(available: 220, font: font) == "6.2 Sol High Fast")
  #expect(label.display(available: 86, font: font) == "6.2 Sol")
  #expect(label.display(available: 220, font: font, compact: true) == "6.2 Sol")
  #expect(label.display(available: 36, font: font).isEmpty)
}

@Test @MainActor func modelPickerAppliesShortcutsAndRetainsRaceChoices() throws {
  let provider = try modelPickerFixture()[0]
  let draft = Draft(Preferences())
  draft.newChat = NewChatChoices(projectID: "sample", permission: "full-access")
  let chat = Conversation("draft", draft, Preferences(), FixtureServer(), live: false)
  let initial = FoxModel(instanceId: provider.instanceId, model: provider.models[0].slug)
  chat.configureModels([provider], initial)
  #expect(chat.applyModelShortcut(.next))
  #expect(chat.currentModel?.effort(try #require(draft.selection)) == "High")
  #expect(chat.applyModelShortcut(.fast))
  #expect(chat.currentModel?.speed(try #require(draft.selection)) == "Fast")
  #expect(chat.applyModelShortcut(.previous))
  #expect(chat.currentModel?.effort(try #require(draft.selection)) == "Medium")
  chat.online = false
  #expect(!chat.applyModelShortcut(.fast))
  chat.online = true
  let signedOut = try #require(modelPickerFixture().last)
  chat.configureModels([signedOut], .init(instanceId: signedOut.instanceId, model: "signed-out-model"))
  #expect(chat.currentModel == nil)
  #expect(!chat.send.isEnabled)
  let choices = ModelPickerMultiple([initial], limit: 2)
  let second = FoxModel(instanceId: provider.instanceId, model: provider.models[1].slug)
  choices.toggle(second)
  choices.toggle(.init(instanceId: "other", model: "local"))
  #expect(choices.models == [initial, second])
  let tuned = second.setting("thinking", to: .choice("high"))
  choices.update(tuned)
  #expect(choices.models == [initial, tuned])
  choices.toggle(second)
  #expect(choices.models == [initial])
}

@Test @MainActor func modelPickerSavesNewChatCombination() async throws {
  let fixture = FixtureServer()
  let workspace = Workspace(fixture, Preferences(), Tabs(), live: false)
  workspace.providers = try modelPickerFixture()
  workspace.newChat()
  let chat = try #require(workspace.focused)
  let provider = workspace.providers[0]
  let model = provider.models[0]
  let value = FoxModel(instanceId: provider.instanceId, model: model.slug)
    .setting("reasoningEffort", to: .choice("high")).setting("serviceTier", to: .choice("fast"))
  chat.modelPicker().saveDefault(value, model)
  let selected = try #require(workspace.defaultModel)
  #expect(selected.pickerKey == value.pickerKey)
  #expect(model.effort(selected) == "High")
  #expect(model.speed(selected) == "Fast")
  chat.changeModel(value)
  #expect(workspace.p.recentModels == [value.pickerKey])
  workspace.newChat()
  #expect(workspace.focused?.draft.selection == selected)
}

@Test @MainActor func modelPickerKeyboardUsesTheNativeSearchAndRestoresFocus() async throws {
  _ = NSApplication.shared
  let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 500, height: 660),
    styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  defer { window.close() }
  let content = try #require(window.contentView)
  let anchor = NSButton(frame: CGRect(x: 380, y: 22, width: 96, height: 28))
  let editor = NSTextField(frame: CGRect(x: 24, y: 22, width: 200, height: 28))
  content.addSubview(anchor)
  content.addSubview(editor)
  #expect(window.makeFirstResponder(editor))
  let providers = try modelPickerFixture()
  var chosen: FoxModel?
  weak var overlay: ModelPickerOverlay?
  let style = Style(Preferences())
  let picker = ComposerModelPicker(baseCatalog: providers, style: style, online: true,
    favorites: [], recent: [], selection: FoxModel(instanceId: "studio", model: "sol"),
    close: { overlay?.close() }, choose: { chosen = $0 }, setUp: {},
    saveFavorites: { _, _ in }, saveDefault: { _, _ in }, savedOptions: { _, _ in nil })
  let panel = ModelPickerOverlay(anchor: anchor, content: content, style: style, picker: picker)
  overlay = panel
  panel.show()
  defer { panel.close() }
  content.layoutSubtreeIfNeeded()
  await withCheckedContinuation { continuation in
    DispatchQueue.main.async { continuation.resume() }
  }
  func search(in view: NSView) -> NSTextField? {
    if let field = view as? NSTextField, field.accessibilityLabel() == "Search models" { return field }
    return view.subviews.lazy.compactMap { search(in: $0) }.first
  }
  let field = try #require(search(in: panel))
  let text = try #require(field.currentEditor() as? NSTextView)
  #expect(window.firstResponder === text)
  let delegate = try #require(field.delegate)
  field.stringValue = "lightweight"
  delegate.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
  content.layoutSubtreeIfNeeded()
  await withCheckedContinuation { continuation in
    DispatchQueue.main.async { continuation.resume() }
  }
  #expect(delegate.control?(field, textView: text, doCommandBy: #selector(NSResponder.moveDown(_:))) == true)
  #expect(delegate.control?(field, textView: text, doCommandBy: #selector(NSResponder.insertNewline(_:))) == true)
  #expect(chosen?.model == "luna")
  #expect(!panel.isShown)
  #expect(editor.currentEditor() === window.firstResponder)
}

private func modelPickerFixture(large: Bool = false, levels: String = "") throws -> [Provider] {
  let base = #"""
    [
      {"instanceId":"studio","driver":"codex","displayName":"Studio","models":[
        {"slug":"sol","name":"6.2 Sol","aliases":["preferred"],"description":"Fast everyday work","contextWindowTokens":256000,
          "capabilities":{"optionDescriptors":[
            {"id":"reasoningEffort","label":"Reasoning","type":"select","currentValue":"medium","options":[
              {"id":"low","label":"Low"},{"id":"medium","label":"Medium"},{"id":"high","label":"High"},
              {"id":"xhigh","label":"Extra High"},{"id":"max","label":"Max"},{"id":"ultra","label":"Ultra"}]},
            {"id":"serviceTier","label":"Service Tier","type":"select","currentValue":"default","options":[
              {"id":"default","label":"Standard"},{"id":"fast","label":"Fast","description":"Uses more of your limit"}]},
            {"id":"contextWindow","label":"Context window","type":"select","options":[
              {"id":"standard","label":"256K","isDefault":true},{"id":"expanded","label":"512K"}]},
            {"id":"access","label":"Cyber Access","type":"select","options":[{"id":"standard","label":"Standard"}]},
            {"id":"permissions","label":"Permissions","role":"mode","type":"boolean"}]}},
        {"slug":"luna","name":"6.2 Luna","description":"Lightweight tasks","contextWindowTokens":128000,
          "capabilities":{"optionDescriptors":[{"id":"thought_level","label":"Thought level","role":"reasoning",
            "type":"select","options":[{"id":"low","label":"Low"},{"id":"high","label":"High"}]}]}},
        {"slug":"astra","name":"6.3 Astra","notice":"Complex work across many files","contextWindowTokens":1000000},
        {"slug":"no-options","name":"6.1 Terra","description":"Straightforward edits"},
        {"slug":"old","name":"5.6 Luna","description":"Older release","isLegacy":true}
      ]},
      {"instanceId":"local","driver":"local","displayName":"Local models","models":[
        {"slug":"local-small","name":"Local Small","description":"Offline ready","contextWindowTokens":32000},
        {"slug":"local-long","name":"Local Extended Context Instruct Preview with a Long Display Name","contextWindowTokens":64000}
      ]},
      {"instanceId":"signed-out","driver":"custom","displayName":"Remote agent","auth":{"status":"unauthenticated"},
        "models":[{"slug":"signed-out-model","name":"Remote Large"}]}
    ]
    """#.replacingOccurrences(of: #"{"id":"ultra","label":"Ultra"}"#, with: #"{"id":"ultra","label":"Ultra"}"# + levels)
  if !large { return try JSONDecoder().decode([Provider].self, from: Data(base.utf8)) }
  var payload = try #require(try JSONSerialization.jsonObject(with: Data(base.utf8)) as? [[String: Any]])
  var models = try #require(payload[0]["models"] as? [[String: Any]])
  for index in 6...40 {
    models.append(["slug": "model-\(index)", "name": "Model \(index)", "contextWindowTokens": 64000,
      "description": "General work", "isLegacy": index > 30])
  }
  payload[0]["models"] = models
  return try JSONDecoder().decode([Provider].self, from: JSONSerialization.data(withJSONObject: payload))
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_PICKER_PICTURES"] != nil))
@MainActor func modelPickerPictures() async throws {
  let directory = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_PICKER_PICTURES"]))
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  _ = NSApplication.shared.setActivationPolicy(.prohibited)
  let providers = try modelPickerFixture()
  let fixture = FixtureServer()
  let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 778, height: 720),
    styleMask: [.titled, .closable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  let app = Application(server: fixture, live: false, window: window)
  let workspace = app.workspace
  defer { window.close() }
  let project = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  let initial = FoxModel(instanceId: "studio", model: "sol")
  let existing = Chat(id: "distance", projectID: project.id, title: "Fix the distance function",
    status: .idle, updatedAt: .now, model: initial)
  workspace.providers = providers
  workspace.connected = true
  workspace.update(ShellState(projects: [project], chats: [existing]))
  workspace.focus(.chat(existing.id))
  workspace.status.stringValue = ""
  let content = try #require(window.contentView)
  func capture(_ name: String, width: CGFloat = 778, mode: Mode = .light, look: Look = .fox,
    catalog: [Provider], model: FoxModel? = nil, online: Bool = true, fontSize: Int? = nil,
    race: Bool = false) async throws
  {
    let size = CGSize(width: width, height: 720)
    window.setContentSize(size)
    var preferences = Preferences()
    preferences.mode = mode
    preferences.look = look
    preferences.fontSizeInterface = fontSize
    preferences.favoriteModels = [FoxModel.pickerKey("studio", "astra")]
    preferences.recentModels = [FoxModel.pickerKey("studio", "luna")]
    workspace.apply(preferences)
    window.appearance = workspace.s.appearance
    workspace.providers = catalog
    let chat = try #require(workspace.focused)
    chat.online = online
    chat.configureModels(catalog, model ?? initial)
    chat.transcript.accept(.snapshot([
      .init(id: "question", role: .user, text: "Check the route distance calculation.", createdAt: .now),
      .init(id: "answer", role: .assistant, text: "The north ridge loop now measures 6.4 km.", createdAt: .now),
    ]))
    chat.transcript.flush()
    chat.replaceComposerPrompt("Check the elevation profile next.")
    content.layoutSubtreeIfNeeded()
    if race {
      let multiple = ModelPickerMultiple([initial, .init(instanceId: "local", model: "local-small")])
      let overlay = ModelPickerOverlay(anchor: chat.modelControl, content: content,
        style: workspace.s, picker: chat.modelPicker(multiple: multiple))
      chat.modelPopover = overlay
      overlay.show()
    } else {
      chat.showModelMenu()
    }
    let overlay = try #require(chat.modelPopover)
    defer { overlay.close() }
    await Task.yield()
    content.layoutSubtreeIfNeeded()
    #expect(content.bounds.contains(overlay.panelFrame))
    let scale: CGFloat = 2
    let bitmap = try #require(NSBitmapImageRep(bitmapDataPlanes: nil,
      pixelsWide: Int(size.width * scale), pixelsHigh: Int(size.height * scale),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    bitmap.size = size
    content.cacheDisplay(in: content.bounds, to: bitmap)
    try #require(bitmap.representation(using: .png, properties: [:]))
      .write(to: directory.appending(path: name + ".png"))
  }
  let seven = try modelPickerFixture(levels: #",{"id":"persistent","label":"Beständig und sehr gründlich"}"#)
  for (level, look, name) in [("low", Look.fox, "fox"), ("xhigh", .fox, "fox"), ("persistent", .fox, "fox"), ("persistent", .oled, "oled"), ("xhigh", .terminal, "terminal")] {
    try await capture("seven-\(level)-\(name)", mode: .dark, look: look, catalog: seven,
      model: initial.setting("reasoningEffort", to: .choice(level)))
  }
  if ProcessInfo.processInfo.environment["FOX_PICKER_SEVEN"] != nil { return }
  for (mode, label): (Mode, String) in [(.light, "light"), (.dark, "dark")] {
    for width in [500, 778, 1230, 1800] {
      let tuned = width == 1230 ? initial.setting("reasoningEffort", to: .choice("high"))
        .setting("serviceTier", to: .choice("fast")) : initial
      try await capture("\(width)-\(label)", width: CGFloat(width), mode: mode, catalog: providers, model: tuned)
    }
    try await capture("one-provider-\(label)", mode: mode, catalog: [providers[0]])
    try await capture("40-models-\(label)", mode: mode, catalog: modelPickerFixture(large: true))
    try await capture("local-long-name-\(label)", mode: mode, catalog: providers,
      model: .init(instanceId: "local", model: "local-long"))
    try await capture("signed-out-\(label)", mode: mode, catalog: providers,
      model: .init(instanceId: "signed-out", model: "signed-out-model"))
    try await capture("offline-\(label)", mode: mode, catalog: providers, online: false)
    try await capture("no-options-\(label)", mode: mode, catalog: providers,
      model: .init(instanceId: "studio", model: "no-options"))
    try await capture("race-\(label)", mode: mode, catalog: providers, race: true)
    try await capture("large-text-\(label)", mode: mode, catalog: providers, fontSize: 19)
    for (look, key): (Look, String) in [(.oled, "oled"), (.paper, "paper"), (.terminal, "terminal"), (.classic, "classic")] {
      try await capture("\(key)-\(label)", mode: mode, look: look, catalog: providers)
    }
    let featured: [Look] = [.fox, .oled, .paper, .terminal, .classic]
    for (index, look) in Look.allCases.enumerated() where !featured.contains(look) {
      try await capture("theme-\(index + 1)-\(label)", mode: mode, look: look, catalog: providers)
    }
  }
}

@Test @MainActor func aSignedOutAgentGetsASignInRowAndASmallBox() throws {
  func picker(_ status: String, signIn: ((Provider) -> Void)? = { _ in }) throws -> ComposerModelPicker {
    let providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [{"instanceId":"codex","driver":"codex","displayName":"Codex","auth":{"status":"\(status)"},
        "models":[{"slug":"gpt-5.4","name":"GPT-5.4","isCustom":false,"capabilities":{"optionDescriptors":[]}}]}]
      """.utf8))
    return ComposerModelPicker(baseCatalog: providers, style: Style(Preferences()), online: true, favorites: [], recent: [],
      selection: FoxModel(instanceId: "codex", model: "gpt-5.4"), close: {}, choose: { _ in }, setUp: {}, signIn: signIn,
      saveFavorites: { _, _ in }, saveDefault: { _, _ in }, savedOptions: { _, _ in nil })
  }
  let out = try picker("unauthenticated")
  let without = try picker("unauthenticated", signIn: nil)
  #expect(out.initialHeight < 110 && out.initialHeight > without.initialHeight)
  #expect(try picker("authenticated").initialHeight >= 200)
}
