import AppKit
import FoxKit
import FoxTerm
import WebKit

/// Websites keep their sign-ins in a store that only Fox uses. Windows of a test keep nothing.
@MainActor enum BrowserData {
  static var id: UUID? = Outside.recordsOnly || ProcessInfo.processInfo.environment["FOX_ENGINE_TEST"] == "1"
    ? nil : UUID(uuidString: "6F1C5A0E-9B57-4C0A-8E55-0F0B0A7D1E14")

  static func store(keeps: Bool) -> WKWebsiteDataStore {
    guard keeps, let id else { return .nonPersistent() }
    return WKWebsiteDataStore(forIdentifier: id)
  }

  static func clear(_ store: WKWebsiteDataStore) async {
    await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
  }
}

enum PageOpening: Equatable {
  case tab(background: Bool)
  case window(NSSize)
}

struct PageAction {
  let title, symbol: String
  var enabled = true
  let run: () -> Void
}

/// Answers what a page asks of its window: messages, files and new pages.
@MainActor final class PageHost: NSObject, WKUIDelegate {
  weak var browser: Browser?

  func webView(
    _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor @Sendable () -> Void
  ) {
    guard let browser else { return completionHandler() }
    browser.ask(.init(title: Self.title(frame), message: message, cancels: false)) { _, _ in completionHandler() }
  }

  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor @Sendable (Bool) -> Void
  ) {
    guard let browser else { return completionHandler(false) }
    browser.ask(.init(title: Self.title(frame), message: message)) { agreed, _ in completionHandler(agreed) }
  }

  func webView(
    _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (String?) -> Void
  ) {
    guard let browser else { return completionHandler(nil) }
    browser.ask(.init(title: Self.title(frame), message: prompt, input: defaultText ?? "")) { agreed, text in
      completionHandler(agreed ? text : nil)
    }
  }

  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void
  ) {
    guard let browser else { return completionHandler(nil) }
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.canChooseFiles = true
    browser.chooseFiles(panel, browser.window, completionHandler)
  }

  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
    windowFeatures features: WKWindowFeatures
  ) -> WKWebView? {
    guard let browser, let url = action.request.url, webAddress(url.absoluteString) != nil else { return nil }
    let sized = features.width != nil || features.height != nil
    let opening = sized
      ? PageOpening.window(NSSize(width: features.width?.doubleValue ?? 480, height: features.height?.doubleValue ?? 640))
      : .tab(background: action.modifierFlags.contains(.command))
    if let child = browser.openChild?(opening) { return child.adopt(configuration, url) }
    if !browser.isPopup { webView.load(action.request) }
    return nil
  }

  func webViewDidClose(_ webView: WKWebView) { browser?.closed?() }

  private static func title(_ frame: WKFrameInfo) -> String {
    let origin = frame.securityOrigin
    guard !origin.host.isEmpty else { return NativeStrings.text("Message from this page") }
    let port = [0, 80, 443].contains(origin.port) ? "" : ":\(origin.port)"
    return NativeStrings.format("Message from %@", origin.host + port)
  }
}

#if FOX_STORE
  extension PageHost: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      if let url = webView.url { browser?.address.stringValue = url.absoluteString }
      browser?.finished()
      browser?.titleChanged?()
    }
  }
#endif

/// A question of a page, or about it. It covers only its own pane.
@MainActor final class PageDialog: Surface, NSTextFieldDelegate {
  struct Request {
    let title, message: String
    var input: String?
    var confirm = "OK"
    var cancels = true
  }

  private let card = Surface()
  private let heading, words: NSTextField
  let field: NSTextField?
  let confirm: SoftButton
  let cancel: SoftButton?
  private var answer: ((Bool, String?) -> Void)?
  var ended: (() -> Void)?

  init(_ request: Request, _ style: Style, answer: @escaping (Bool, String?) -> Void) {
    self.answer = answer
    heading = style.softLabel(request.title, 13, .semibold)
    words = style.softLabel(String(request.message.prefix(2000)), 13, muted: true, wraps: true)
    field = request.input.map { text in
      let field = NSTextField(string: text)
      field.font = style.soft(13)
      field.textColor = style.text
      field.backgroundColor = style.canvas
      field.focusRingType = .none
      field.setAccessibilityLabel(request.message.isEmpty ? request.title : request.message)
      return field
    }
    confirm = SoftButton(NativeStrings.text(request.confirm), .primary, style: style) {}
    confirm.keyEquivalent = ""
    cancel = request.cancels ? SoftButton(NativeStrings.text("Cancel"), .plain, style: style) {} : nil
    super.init(frame: .zero)
    paint(NSColor.black.withAlphaComponent(0.3))
    card.paint(style.panel, style.corner(12))
    addSubview(card)
    confirm.run = { [weak self] in self?.finish(true) }
    cancel?.run = { [weak self] in self?.finish(false) }
    field?.delegate = self
    setAccessibilityElement(true)
    setAccessibilityRole(.group)
    setAccessibilitySubrole(.dialog)
    setAccessibilityLabel(request.title)
    setAccessibilityModal(true)
  }

  required init?(coder: NSCoder) { fatalError() }
  isolated deinit { finish(false) }

  func finish(_ agreed: Bool) {
    guard let answer else { return }
    self.answer = nil
    answer(agreed, field?.stringValue)
    ended?()
  }

  override var acceptsFirstResponder: Bool { true }
  override func mouseDown(with event: NSEvent) { window?.makeFirstResponder(field ?? self) }
  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 36, 76: finish(true)
    case 53: finish(false)
    default: super.keyDown(with: event)
    }
  }
  override func cancelOperation(_ sender: Any?) { finish(false) }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    switch selector {
    case #selector(insertNewline(_:)): finish(true)
    case #selector(cancelOperation(_:)): finish(false)
    default: return false
    }
    return true
  }

  override func layout() {
    super.layout()
    let width = min(360, bounds.width - 24), inner = width - 32
    let input: CGFloat = field == nil ? 0 : 36
    let most = max(18, bounds.height - 130 - input)
    let needed = words.stringValue.isEmpty ? 0
      : ceil(words.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: inner, height: 10_000)).height ?? 18)
    let text = min(needed, most)
    let height = 16 + 18 + (text > 0 ? 8 + text : 0) + input + 16 + 30 + 16
    put(card, floor((bounds.width - width) / 2), max(8, floor((bounds.height - height) / 3)), width, height)
    card.put(heading, 16, 16, inner, 18)
    card.put(words, 16, 42, inner, text)
    if let field { card.put(field, 16, height - 62 - 28, inner, 24) }
    let side = ceil(confirm.intrinsicContentSize.width)
    card.put(confirm, width - 16 - side, height - 46, side, 30)
    if let cancel {
      let other = ceil(cancel.intrinsicContentSize.width)
      card.put(cancel, width - 24 - side - other, height - 46, other, 30)
    }
  }
}

/// Knows whether a page plays sound and turns it off.
@MainActor final class PageSound: NSObject, WKScriptMessageHandler {
  static let name = "foxPageSound"
  private(set) var muted = false
  private var frames = [(frame: WKFrameInfo, plays: Bool)]()
  private weak var page: WKWebView?
  var playing: Bool { frames.contains { $0.plays } }

  func configure(_ controller: WKUserContentController) {
    controller.add(self, name: Self.name)
    controller.addUserScript(WKUserScript(source: Self.script, injectionTime: .atDocumentStart, forMainFrameOnly: false))
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let text = message.body as? String else { return }
    page = message.webView
    let frame = message.frameInfo
    if text == "start" {
      if frame.isMainFrame { frames.removeAll() }
      frames.append((frame, false))
      if frames.count > 50 { frames.removeFirst() }
      if muted { tell(frame) }
    } else if let index = frames.lastIndex(where: { $0.frame.isMainFrame == frame.isMainFrame && $0.frame.request.url == frame.request.url }) {
      frames[index].plays = text == "plays"
    }
  }

  func mute(_ value: Bool) {
    muted = value
    for entry in frames { tell(entry.frame) }
  }

  private func tell(_ frame: WKFrameInfo) {
    page?.evaluateJavaScript("globalThis.__foxMute?.(\(muted)); 0", in: frame, in: .page) { _ in }
  }

  private static let script = #"""
    (() => {
      const port = window.webkit?.messageHandlers?.foxPageSound;
      if (!port || globalThis.__foxMute) return;
      const media = new Map(), contexts = new Set(), held = new Set();
      let muted = false, last = false;
      const tell = () => {
        const plays = [...media].some(([m, quiet]) => !m.paused && !m.ended && m.volume > 0 && !(muted ? quiet : m.muted))
          || [...contexts].some(c => c.state === "running" || held.has(c));
        if (plays !== last) { last = plays; port.postMessage(plays ? "plays" : "quiet"); }
      };
      const change = event => {
        const m = event.target;
        if (muted && !m.muted) { media.set(m, false); m.muted = true; }
        tell();
      };
      const watch = m => {
        if (!media.has(m)) {
          media.set(m, m.muted);
          for (const name of ["playing", "pause", "ended", "emptied"]) m.addEventListener(name, () => {
            if (m.paused && !muted) media.delete(m);
            tell();
          });
          m.addEventListener("playing", () => { if (!media.has(m)) media.set(m, m.muted); tell(); });
          m.addEventListener("volumechange", change);
        }
        if (muted) m.muted = true;
      };
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { watch(this); return play.apply(this, arguments); };
      document.addEventListener("play", event => { if (event.target instanceof HTMLMediaElement) watch(event.target); }, true);
      const hold = c => { if (c.state === "running") { held.add(c); AudioContext.prototype.suspend.call(c); } };
      for (const name of ["AudioContext", "webkitAudioContext"]) {
        const Base = window[name];
        if (!Base) continue;
        const Own = class extends Base {
          constructor(...values) {
            super(...values);
            contexts.add(this);
            this.addEventListener("statechange", () => {
              if (this.state === "closed") { contexts.delete(this); held.delete(this); } else if (muted) hold(this);
              tell();
            });
          }
          resume() {
            if (!muted) return super.resume();
            held.add(this);
            return Promise.resolve();
          }
        };
        Object.defineProperty(Own, "name", { value: name });
        window[name] = Own;
      }
      Object.defineProperty(globalThis, "__foxMute", { value: value => {
        if (value === muted) return;
        if (value) for (const m of media.keys()) media.set(m, m.muted);
        muted = value;
        for (const [m, quiet] of media) m.muted = value || quiet;
        if (value) { for (const c of contexts) hold(c); } else { for (const c of [...held]) { held.delete(c); c.resume(); } }
        tell();
      } });
      port.postMessage("start");
    })();
    """#
}

extension Browser {
  static let filePages = "/api/assets/"

  static func chooseWithPanel(_ panel: NSOpenPanel, _ window: NSWindow?, _ done: @escaping @MainActor @Sendable ([URL]?) -> Void) {
    guard let window else { return done(nil) }
    panel.beginSheetModal(for: window) { done($0 == .OK ? panel.urls : nil) }
  }

  func ask(_ request: PageDialog.Request, answer: @escaping (Bool, String?) -> Void) {
    guard let style = previewStyle else { return answer(false, nil) }
    let dialog = PageDialog(request, style, answer: answer)
    dialog.ended = { [weak self, weak dialog] in self?.ended(dialog) }
    dialogs.append(dialog)
    showDialog()
    NSAccessibility.post(element: self, notification: .announcementRequested, userInfo: [
      .announcement: request.title + ". " + request.message, .priority: NSAccessibilityPriorityLevel.high.rawValue,
    ])
  }

  private func ended(_ dialog: PageDialog?) {
    guard let dialog else { return }
    let had = (window?.firstResponder as? NSView).map { $0 === dialog || $0.isDescendant(of: dialog) } ?? false
    dialog.removeFromSuperview()
    dialogs.removeAll { $0 === dialog }
    showDialog()
    if had, dialogs.isEmpty { window?.makeFirstResponder(page ?? address) }
  }

  /// A dialog takes the keys only from its own pane, never from a message that a person writes.
  private func showDialog() {
    guard let dialog, dialog.superview == nil else { return }
    let holder = window?.firstResponder as? NSView
    addSubview(dialog)
    needsLayout = true
    layoutSubtreeIfNeeded()
    if let holder, holder.isDescendant(of: self) { window?.makeFirstResponder(dialog.field ?? dialog) }
  }

  func endDialogs() { for dialog in dialogs { dialog.finish(false) } }

  func open(_ url: URL) {
    address.stringValue = url.absoluteString
    loadPage()
  }

  /// A page that has not begun to load does not say that it stopped.
  func stop() {
    page?.stopLoading()
    stopped = true
  }

  func refresh(fresh: Bool = false) {
    guard let page else { return }
    stopped = false
    if page.url == nil { loadPage() } else if fresh { page.reloadFromOrigin() } else { page.reload() }
  }

  func showLoading() {
    guard let style = previewStyle else { return }
    if page?.isLoading != true { stopped = false }
    let loads = page?.isLoading == true && !stopped
    if loads != loading {
      loading = loads
      let title = NativeStrings.text(loads ? "Stop" : "Reload")
      reload.image = style.symbol(loads ? "xmark" : "arrow.clockwise", label: title)
      reload.toolTip = title
      reload.setAccessibilityLabel(title)
    }
    progress.paint(style.accent)
    back.isEnabled = page?.canGoBack == true
    forward.isEnabled = page?.canGoForward == true
    needsLayout = true
  }

  /// The page is there. Addresses that end soon or hold a key are not remembered.
  func finished() {
    guard let url = page?.url, webAddress(url.absoluteString) != nil, !url.path.hasPrefix(Self.filePages), !isPopup,
      let workspace = hostWorkspace else { return }
    let local = Style.nearbyAddress((url.host ?? "") + (url.port.map { ":\($0)" } ?? "")) != nil
    if local, workspace.here.destination?.local == false { return }
    let title = page?.title
    awaitsTitle = title?.isEmpty != false
    workspace.root.browserHistory.add(url, title: title, project: historyProject)
  }

  /// The title may come after the page.
  func named() {
    titleChanged?()
    if awaitsTitle, page?.title?.isEmpty == false { finished() }
  }

  var historyProject: String {
    project ?? hostWorkspace?.current?.projectID ?? hostWorkspace?.contextChat?.projectID ?? ""
  }

  var pageActions: [PageAction] {
    let shown = page?.url
    return [
      .init(title: "Open in Your Browser", symbol: "arrow.up.right.square", enabled: shown != nil) { [weak self] in
        if let url = self?.page?.url { Outside.open(url) }
      },
      .init(title: "Reload Without Cache", symbol: "arrow.clockwise", enabled: shown != nil) { [weak self] in self?.refresh(fresh: true) },
      .init(title: "Picture of the Page", symbol: "camera", enabled: shown != nil) { [weak self] in self?.takePicture() },
    ]
      + (sound.playing || sound.muted ? [.init(title: sound.muted ? "Unmute" : "Mute", symbol: sound.muted ? "speaker.wave.2" : "speaker.slash") {
        [weak self] in
        guard let self else { return }
        sound.mute(!sound.muted)
      }] : [])
      + [.init(title: "Clear Website Data…", symbol: "trash") { [weak self] in self?.askToClear() }]
  }

  func pageMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = previewStyle?.appearance
    let actions = pageActions
    for action in actions.dropLast() { menu.chatAction(action.title, enabled: action.enabled, run: action.run) }
    menu.items[1].keyEquivalent = "r"
    menu.items[1].keyEquivalentModifierMask = [.command, .shift]
    let find = NSMenu()
    find.chatAction("Find in Page", enabled: page?.url != nil) { [weak self] in self?.showFind() }
    let row = find.items[0]
    find.removeItem(row)
    row.keyEquivalent = "f"
    menu.insertItem(row, at: 1)
    let sizes = NSMenu()
    for (title, key, step) in [("Larger", "=", 1), ("Smaller", "-", -1), ("Actual Size", "0", 0)] {
      sizes.chatAction(title, enabled: page != nil) { [weak self] in self?.zoomPage(step) }
      sizes.items.last?.keyEquivalent = key
    }
    let percent = Int(((page?.pageZoom ?? 1) * 100).rounded())
    let name = NativeStrings.text("Page Size")
    let size = NSMenuItem(title: percent == 100 ? name : "\(name) · \(percent)%", action: nil, keyEquivalent: "")
    size.submenu = sizes
    size.isEnabled = page != nil
    menu.insertItem(size, at: 4)
    menu.addItem(.separator())
    if let last = actions.last { menu.chatAction(last.title, run: last.run) }
    return menu
  }

  func takePicture() {
    guard let page else { return }
    Task { [weak self] in
      guard let image = try? await page.takeSnapshot(configuration: nil),
        let data = image.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:))?.representation(using: .png, properties: [:])
      else {
        self?.hostWorkspace?.report(NativeStrings.text("Could not take a picture of this page."))
        return
      }
      self?.keepPicture(data)
    }
  }

  private func keepPicture(_ data: Data) {
    guard let workspace = hostWorkspace else { return }
    if let chat = workspace.focused ?? workspace.primary {
      let name = (page?.url?.host ?? NativeStrings.text("Browser")) + ".png"
      guard chat.append([Attachment(name: name, bytes: data)]) else { return }
      workspace.changed?()
    } else {
      copyPicture(data)
      workspace.report(NativeStrings.text("Picture copied."))
    }
  }

  static func copyToPasteboard(_ data: Data) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setData(data, forType: .png)
  }

  func askToClear() {
    ask(.init(title: NativeStrings.text("Clear website data?"),
      message: NativeStrings.text("You will be signed out of every website in Fox."), confirm: "Clear Data")) { [weak self] agreed, _ in
      if agreed { self?.clearData() }
    }
  }

  func clearData() {
    let store = page?.configuration.websiteDataStore ?? BrowserData.store(keeps: keepsData)
    clearing = Task { [weak self] in
      await BrowserData.clear(store)
      guard let self else { return }
      if page?.url != nil { refresh(fresh: true) }
      hostWorkspace?.report(NativeStrings.text("Website data cleared."))
    }
  }
}

extension Workspace {
  /// Gives a page that another page opened a tab of its own, or a small window for a sign-in.
  func openPageChild(_ opening: PageOpening, from pane: Pane) -> Browser? {
    guard let source = (panes[pane] ?? parked[pane])?.content as? Browser else { return nil }
    switch opening {
    case .window(let size):
      let browser = Browser(s)
      browser.isPopup = true
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: min(1200, max(360, size.width)), height: min(900, max(320, size.height + 40))),
        styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.appearanceSource = self.window
      window.title = NativeStrings.text("Browser")
      window.contentView = browser
      browser.titleChanged = { [weak window, weak browser] in
        if let title = browser?.page?.title, !title.isEmpty { window?.title = title }
      }
      browser.closed = { [weak window] in window?.close() }
      pagePopups.removeAll { live && !$0.isVisible }
      pagePopups.append(window)
      window.center()
      if live { window.makeKeyAndOrderFront(nil) }
      return browser
    case .tab(let background):
      guard usesWorkspaceTabs, let tab = tabs.containing(pane) else { return nil }
      let value = Pane.browser(UUID()), before = tabs.active, project = source.historyProject
      tabs.insert(.pane(value), at: tabs.ids.firstIndex(of: tab).map { $0 + 1 })
      if background {
        tabs.active = before
        parked[value] = makePane(value)
        rebuildStrip()
        changed?()
      } else {
        zoomed = nil
        displayTab()
        focus(value)
      }
      let browser = (panes[value] ?? parked[value])?.content as? Browser
      browser?.project = project
      return browser
    }
  }

  func openFileInBrowser(_ path: String, chat: String) {
    guard let server = server(for: chat) as? any ProjectFilesReader, let base = facts(for: chat).destination?.base else { return }
    opensFile = Task { [weak self] in
      do {
        let address = try await server.filePage(path, chat: chat)
        guard let self else { return }
        guard address.hasPrefix(Browser.filePages), !address.contains(".."),
          let url = URL(string: address, relativeTo: base)?.absoluteURL, url.host == base.host
        else { throw FoxClientError.invalidEndpoint }
        showBrowser()?.open(url)
      } catch { self?.report(NativeStrings.text("Could not open this file.")) }
    }
  }
}
