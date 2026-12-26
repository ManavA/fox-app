// A window that only the tests use. It writes every change to state.json next to its bundle.
import AppKit
import WebKit

final class Delegate: NSObject, NSApplicationDelegate, NSTextFieldDelegate, NSTableViewDataSource,
  WKScriptMessageHandler
{
  var window: NSWindow!
  let status = NSTextField(labelWithString: "Ready")
  let name = NSTextField()
  let secret = NSSecureTextField()
  let notify = NSButton(checkboxWithTitle: "Send updates", target: nil, action: nil)
  let size = NSPopUpButton()
  let table = NSTableView()
  var state: [String: Any] = ["saves": 0, "clicks": 0]

  func applicationDidFinishLaunching(_ note: Notification) {
    window = NSWindow(
      contentRect: NSRect(x: 80, y: 80, width: 720, height: 560),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    window.title = "Fox Test Window"
    window.isReleasedWhenClosed = false
    let view = NSView(frame: window.contentRect(forFrameRect: window.frame))
    window.contentView = view

    func place(_ item: NSView, _ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ label: String) {
      item.frame = NSRect(x: x, y: y, width: w, height: h)
      item.setAccessibilityLabel(label)
      view.addSubview(item)
    }
    place(name, 20, 510, 300, 26, "Name")
    name.delegate = self
    place(secret, 340, 510, 300, 26, "Passcode")
    secret.delegate = self
    notify.target = self
    notify.action = #selector(changed)
    place(notify, 20, 470, 200, 24, "Send updates")
    size.addItems(withTitles: ["Small", "Medium", "Large"])
    size.target = self
    size.action = #selector(changed)
    place(size, 240, 470, 160, 26, "Size")
    let save = NSButton(title: "Save", target: self, action: #selector(save))
    place(save, 420, 468, 100, 30, "Save")
    let ask = NSButton(title: "Delete…", target: self, action: #selector(ask))
    place(ask, 530, 468, 100, 30, "Delete…")
    status.frame = NSRect(x: 20, y: 436, width: 600, height: 20)
    view.addSubview(status)

    let column = NSTableColumn(identifier: .init("row"))
    column.title = "Rows"
    table.addTableColumn(column)
    table.dataSource = self
    let scroll = NSScrollView()
    scroll.documentView = table
    scroll.hasVerticalScroller = true
    scroll.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(
      self, selector: #selector(changed), name: NSView.boundsDidChangeNotification,
      object: scroll.contentView)
    place(scroll, 20, 240, 300, 180, "Rows")

    let config = WKWebViewConfiguration()
    config.userContentController.add(self, name: "test")
    let web = WKWebView(frame: .zero, configuration: config)
    place(web, 340, 240, 360, 180, "Page")
    web.loadHTMLString(
      """
      <h1>Page</h1><input aria-label="Page field" oninput="webkit.messageHandlers.test.postMessage(this.value)">
      <button onclick="this.textContent='Pressed'">Press me</button>
      """, baseURL: nil)

    let area = ClickArea(frame: .zero)
    area.clicked = { [weak self] in
      guard let self else { return }
      self.state["clicks"] = (self.state["clicks"] as! Int) + 1
      self.changed()
    }
    // No accessibility on purpose: only coordinates reach it.
    area.frame = NSRect(x: 20, y: 20, width: 680, height: 200)
    view.addSubview(area)

    let menu = NSMenu()
    for title in ["App", "File", "Edit"] {
      let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      item.submenu = NSMenu(title: title)
      menu.addItem(item)
    }
    menu.items[1].submenu!.addItem(
      withTitle: "Mark as done…", action: #selector(done), keyEquivalent: "d"
    ).target = self
    menu.items[2].submenu!.addItem(
      withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    NSApp.mainMenu = menu

    write()
    // Shown without taking focus from the person at the Mac.
    window.orderFrontRegardless()
    // macOS puts a new app in front when nothing else is.
    if NSApp.isActive { NSApp.deactivate() }
  }

  func write() {
    state["name"] = name.stringValue
    state["secret_length"] = secret.stringValue.count
    state["notify"] = notify.state == .on
    state["size"] = size.titleOfSelectedItem ?? ""
    state["status"] = status.stringValue
    state["scroll"] = Double(table.enclosingScrollView?.contentView.bounds.origin.y ?? 0)
    let url = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("state.json")
    try? JSONSerialization.data(withJSONObject: state).write(to: url, options: .atomic)
  }

  @objc func changed() { write() }
  func controlTextDidChange(_ note: Notification) { write() }
  @objc func save() {
    state["saves"] = (state["saves"] as! Int) + 1
    // Late on purpose, so a fixed delay would either miss it or waste time.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
      self.status.stringValue = "Saved \(self.name.stringValue)"
      self.write()
    }
  }
  @objc func done() {
    status.stringValue = "Done"
    write()
  }
  @objc func ask() {
    let alert = NSAlert()
    alert.messageText = "Delete the note?"
    alert.addButton(withTitle: "Delete")
    alert.addButton(withTitle: "Keep")
    alert.beginSheetModal(for: window) { answer in
      self.status.stringValue = answer == .alertFirstButtonReturn ? "Deleted" : "Kept"
      self.write()
    }
  }
  func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
    state["page"] = message.body
    write()
  }
  func numberOfRows(in tableView: NSTableView) -> Int { 500 }
  func tableView(_ t: NSTableView, objectValueFor c: NSTableColumn?, row: Int) -> Any? { "Row \(row + 1)" }
}

final class ClickArea: NSView {
  var clicked: () -> Void = {}
  override func draw(_ rect: NSRect) {
    NSColor.systemOrange.setFill()
    bounds.fill()
  }
  override func isAccessibilityElement() -> Bool { false }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) { clicked() }
}

let app = NSApplication.shared
let delegate = Delegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
