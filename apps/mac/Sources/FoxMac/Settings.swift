import AppKit

final class Settings: Surface {
  enum Page: String, CaseIterable {
    case general = "General"
    case appearance = "Appearance"
    case chat = "Chat"
    case providers = "Providers"
    case keys = "Shortcuts"
    case more = "More"
  }
  var page: Page = .general
  let workspace: Workspace
  var web: Browser?
  let origin = NSTextField()
  var selection = NSSegmentedControl()
  init(_ workspace: Workspace) {
    self.workspace = workspace
    super.init(frame: .zero)
    origin.stringValue = workspace.p.origin
    origin.placeholderString = "Fox web server URL"
    origin.setAccessibilityLabel("Fox web server URL")
    selection = NSSegmentedControl(
      labels: Page.allCases.map(\.rawValue), trackingMode: .selectOne, target: self,
      action: #selector(switchPage))
    selection.setAccessibilityLabel("Settings pages")
    render()
  }
  required init?(coder: NSCoder) { fatalError() }
  @objc func switchPage() {
    page = Page.allCases[selection.selectedSegment]
    web = nil
    render()
  }
  func change(_ mutation: (inout Preferences) -> Void) {
    var p = workspace.p
    mutation(&p)
    workspace.apply(p)
    render()
  }
  func render() {
    subviews = []
    let s = workspace.s
    let p = workspace.p
    appearance = workspace.appearance
    paint(s.canvas)
    selection.selectedSegment = Page.allCases.firstIndex(of: page) ?? 0
    addSubview(selection)
    addSubview(s.label(page.rawValue, 5, nil, .semibold))
    func row(_ name: String, _ control: NSView) {
      let container = Surface()
      container.paint(s.panel, s.terminal ? 0 : 8)
      container.subviews = [s.label(name, -1), control]
      addSubview(container)
    }
    func note(_ text: String) {
      let v = NSTextField(wrappingLabelWithString: text)
      v.font = s.font(-2)
      v.textColor = s.muted
      addSubview(v)
    }
    switch page {
    case .general:
      row(
        "Reopen tabs and panes",
        Choice("Restore workspace", ["Yes", "No"], p.restore ? "Yes" : "No") { [weak self] choice in
          self?.change { $0.restore = choice == "Yes" }
        })
      row(
        "Send message with",
        Choice("Send message with", ["Return", "⌘ Return"], p.sendReturn ? "Return" : "⌘ Return") {
          [weak self] choice in self?.change { $0.sendReturn = choice == "Return" }
        })
      note(
        "Shift-Return always adds a line. Open More to connect to settings in the Fox web client.")
    case .appearance:
      row(
        "Theme",
        Choice("Theme", Look.allCases.map(\.rawValue), p.look.rawValue) { [weak self] choice in
          self?.change { $0.look = Look(rawValue: choice) ?? .fox }
        })
      let modes = Choice("Appearance", Mode.allCases.map(\.rawValue), p.mode.rawValue) {
        [weak self] choice in self?.change { $0.mode = Mode(rawValue: choice) ?? .system }
      }
      modes.isEnabled = p.look == .fox || p.look == .oled
      row("Appearance", modes)
      row(
        "Text size",
        Choice("Text size", (12...22).map(String.init), String(p.size)) { [weak self] choice in
          self?.change { $0.size = Int(choice) ?? 15 }
        })
      note(
        "Fox and OLED follow the selected appearance. Paper uses a warm light canvas. Terminal uses green monospaced text."
      )
    case .chat:
      row(
        "Default agent",
        Choice("Default agent", Conversation.agents, p.agent) { [weak self] name in
          self?.change {
            $0.agent = name
            $0.model = Conversation.models(name)[0]
          }
        })
      row(
        "Default model",
        Choice("Default model", Conversation.models(p.agent), p.model) { [weak self] name in
          self?.change { $0.model = name }
        })
      note(
        "Defaults apply to new drafts. The preview server accepts text, including attached source. Agent and model choices stay on this Mac."
      )
    case .providers:
      for agent in Conversation.agents {
        row(agent, s.label(Conversation.models(agent).joined(separator: "  ·  "), -2, s.muted))
      }
      note("These choices are for preview. Manage live providers in More → Providers.")
    case .keys:
      let list = NSScrollView()
      let doc = Surface()
      let shortcuts = workspace.commands.filter { !$0.key.isEmpty }
      doc.frame = NSRect(x: 0, y: 0, width: 500, height: CGFloat(shortcuts.count) * 32)
      doc.autoresizingMask = [.width]
      for (i, command) in shortcuts.enumerated() {
        let y = CGFloat(i) * 32
        doc.put(s.label(command.title, -2), 8, y, 350, 30)
        doc.put(s.label(command.shortcut, -2, s.accent), 368, y, 126, 30)
      }
      list.documentView = doc
      list.hasVerticalScroller = true
      list.drawsBackground = false
      addSubview(list)
    case .more:
      let routes = [
        "general", "access", "appearance", "archived", "beta", "browser", "chat",
        "computer-control", "connections", "devices", "diagnostics", "diffs", "integrations",
        "keybindings", "labs", "learning", "maintenance", "open-source-licenses", "projects",
        "providers", "scheduled-tasks", "secrets", "snap-shot", "source-control", "storage",
        "threads", "tools", "voice", "worktrees", "about",
      ]
      let choose = Choice("Web settings page", routes, routeName) { [weak self] route in
        self?.navigate(route)
      }
      row("Fox web server", origin)
      row("Web settings page", choose)
      let button = s.button("Open in Fox") { [weak self] in
        self?.navigate(choose.titleOfSelectedItem ?? "general")
      }
      button.isBordered = true
      addSubview(button)
      if let web {
        addSubview(web)
      } else {
        note("Enter your Fox web server address to open the selected page here.")
      }
    }
    needsLayout = true
  }
  var routeName = "general"
  func navigate(_ route: String) {
    routeName = route
    guard let url = webAddress(origin.stringValue), url.query == nil, url.fragment == nil else {
      origin.placeholderString = "Enter an HTTP or HTTPS base URL"
      origin.stringValue = ""
      return
    }
    workspace.p.origin = url.absoluteString
    web = Browser(workspace.s, url.appending(path: "settings/" + route).absoluteString)
    render()
  }
  override func layout() {
    super.layout()
    let w = bounds.width
    put(selection, 18, 16, w - 36, 32)
    put(subviews[1], 32, 64, w - 64, 34)
    var y: CGFloat = 112
    for v in subviews.dropFirst(2) {
      if v is NSScrollView || v is Browser {
        put(v, 30, y, w - 60, bounds.height - y - 16)
      } else if v is NSButton {
        put(v, w - 180, y, 148, 30)
        y += 40
      } else if v is NSTextField {
        put(v, 38, y + 6, w - 76, 80)
      } else {
        put(v, 30, y, w - 60, 50)
        let mid = floor(v.bounds.width / 2)
        v.put(v.subviews[0], 12, 12, mid - 16, 26)
        v.put(v.subviews[1], mid, 12, mid - 12, 26)
        y += 54
      }
    }
  }
}
