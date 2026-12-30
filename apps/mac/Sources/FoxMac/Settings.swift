import AppKit
import FoxKit

final class Settings: Surface {
  enum Page: String, CaseIterable {
    case general = "General"
    case appearance = "Appearance"
    case chat = "Chat"
    case keys = "Shortcuts"
    case more = "More"
  }
  var page: Page = .general
  let workspace: Workspace
  var web: Browser?
  let origin = NSTextField()
  let selection = Surface()
  var idealSize: NSSize {
    NSSize(
      width: web == nil ? 570 : 880,
      height: web != nil
        ? 650 : page == .keys ? 450 : page == .appearance || page == .more ? 327 : 275)
  }
  init(_ workspace: Workspace) {
    self.workspace = workspace
    super.init(frame: .zero)
    origin.stringValue = workspace.p.origin
    origin.placeholderString = "Fox web server URL"
    origin.setAccessibilityLabel("Fox web server URL")
    render()
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    window?.setContentSize(idealSize)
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
    selection.subviews = []
    selection.paint(s.sidebar)
    let icons = ["gearshape", "circle.lefthalf.filled", "bubble.left", "keyboard", "globe"]
    for (i, item) in Page.allCases.enumerated() {
      #if FOX_STORE
      if item == .more { continue }
      #endif
      let b = s.button("  " + item.rawValue, icons[i]) { [weak self] in
        self?.page = item
        self?.web = nil
        self?.render()
      }
      b.alignment = .left
      b.imagePosition = .imageLeading
      b.font = NSFont.systemFont(ofSize: 13, weight: item == page ? .medium : .regular)
      b.setAccessibilitySelected(item == page)
      if item == page {
        b.paint(s.accent.withAlphaComponent(0.2), 7)
        b.contentTintColor = s.accent
      }
      selection.put(b, 9, 16 + CGFloat(i) * 35, 133, 32)
    }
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
      #if FOX_STORE
      note("Shift-Return always adds a line.")
      #else
      note(
        "Shift-Return always adds a line. Open More to connect to settings in the Fox web client.")
      #endif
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
      let catalog = workspace.providers.filter { !$0.models.isEmpty }
      let selected = workspace.defaultModel
      let provider = catalog.first { $0.instanceId == selected?.instanceId }
      let picker = Choice("Default agent", catalog.map(\.instanceId), selected?.instanceId ?? "") {
        [weak self] id in
        self?.change {
          $0.agent = id
          $0.model = catalog.first { $0.instanceId == id }?.models.first?.slug ?? ""
        }
      }
      row("Default agent", picker)
      row(
        "Default model",
        Choice("Default model", provider?.models.map(\.slug) ?? [], selected?.model ?? "") {
          [weak self] slug in self?.change { $0.model = slug }
        })
      #if FOX_STORE
      let empty = "No providers available."
      #else
      let empty = "No providers available. Manage providers in More."
      #endif
      note(
        catalog.isEmpty
          ? empty
          : "These defaults apply to new chats. Change the model for an existing chat in its composer."
      )
    case .keys:
      let list = NSScrollView()
      let doc = Surface()
      let shortcuts = workspace.commands.filter { !$0.key.isEmpty }
      doc.frame = NSRect(x: 0, y: 0, width: 365, height: CGFloat(shortcuts.count) * 32)
      doc.autoresizingMask = [.width]
      for (i, command) in shortcuts.enumerated() {
        let y = CGFloat(i) * 32
        doc.put(s.label(command.title, -2), 8, y, 235, 30)
        doc.put(s.label(command.shortcut, -2, s.accent), 248, y, 100, 30)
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
    window?.setContentSize(idealSize)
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
    put(selection, 0, 0, 151, bounds.height)
    put(subviews[1], 173, 16, w - 198, 32)
    var y: CGFloat = 61
    for v in subviews.dropFirst(2) {
      if v is NSScrollView || v is Browser {
        put(v, 172, y, w - 193, bounds.height - y - 16)
      } else if v is NSButton {
        put(v, w - 180, y, 148, 30)
        y += 40
      } else if v is NSTextField {
        put(v, 178, y + 6, w - 206, 74)
      } else {
        put(v, 172, y, w - 193, 50)
        let mid = floor(v.bounds.width / 2)
        v.put(v.subviews[0], 12, 12, mid - 16, 26)
        v.put(v.subviews[1], mid, 12, mid - 12, 26)
        y += 54
      }
    }
  }
}
