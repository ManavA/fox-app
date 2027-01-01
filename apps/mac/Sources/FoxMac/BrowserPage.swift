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
    browser.pageAsks(.init(title: Self.title(frame), message: message, cancels: false)) { _, _ in completionHandler() }
  }

  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor @Sendable (Bool) -> Void
  ) {
    guard let browser else { return completionHandler(false) }
    browser.pageAsks(.init(title: Self.title(frame), message: message)) { agreed, _ in completionHandler(agreed) }
  }

  func webView(
    _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (String?) -> Void
  ) {
    guard let browser else { return completionHandler(nil) }
    browser.pageAsks(.init(title: Self.title(frame), message: prompt, input: defaultText ?? "")) { agreed, text in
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
    guard let browser else { return nil }
    let text = action.request.url?.absoluteString ?? "", url = webAddress(text)
    guard url != nil || Browser.isBlank(text) else { return nil }
    let sized = features.width != nil || features.height != nil
    let opening = sized
      ? PageOpening.window(NSSize(width: features.width?.doubleValue ?? 480, height: features.height?.doubleValue ?? 640))
      : .tab(background: action.modifierFlags.contains(.command))
    if let child = browser.openChild?(opening) { return child.adopt(configuration, url) }
    if url != nil { webView.load(action.request) }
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

/// Decides where a page may go and what becomes a file.
@MainActor class PageNavigator: NSObject, WKNavigationDelegate {
  weak var browser: Browser?

  /// WebKit ends the loading of a page that turns out to be a file with this error.
  static func becameDownload(_ error: any Error) -> Bool {
    (error as NSError).domain == "WebKitErrorDomain" && (error as NSError).code == 102
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
  ) {
    let text = action.request.url?.absoluteString ?? "", url = webAddress(text)
    if action.shouldPerformDownload, url != nil || ["blob", "data"].contains(action.request.url?.scheme?.lowercased()) {
      return decisionHandler(.download)
    }
    if let url, action.navigationType == .linkActivated, action.modifierFlags.contains(.command),
      let child = browser?.openChild?(.tab(background: !action.modifierFlags.contains(.shift)))
    {
      decisionHandler(.cancel)
      child.open(url)
      return
    }
    decisionHandler(url != nil || Browser.isBlank(text) || action.targetFrame?.isMainFrame == false ? .allow : .cancel)
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void
  ) {
    let place = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
    let attached = place.trimmingCharacters(in: .whitespaces).lowercased().hasPrefix("attachment")
    decisionHandler(attached || !response.canShowMIMEType ? .download : .allow)
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    browser?.take(download)
  }
  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
    browser?.take(download)
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    browser?.endDialogs()
    browser?.stopped = false
  }
  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { browser?.arrived() }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    browser?.showAddress()
    browser?.finished()
    browser?.titleChanged?()
    browser?.needsLayout = true
  }
}

/// A question of a page, or about it. It covers only its own pane.
@MainActor final class PageDialog: Surface, NSTextFieldDelegate {
  struct Request {
    let title, message: String
    var input: String?
    var confirm = "OK"
    var cancels = true
    var ofPage = false
    var stops: (() -> Void)?
  }

  static let most = 20_000
  private let card = Surface()
  private let heading: NSTextField
  private let words = NSTextView(), scroll: OverlayScroll
  let field: NSTextField?
  let confirm: SoftButton
  let cancel, stop: SoftButton?
  let ofPage: Bool
  private var answer: ((Bool, String?) -> Void)?
  var ended: (() -> Void)?

  init(_ request: Request, _ style: Style, answer: @escaping (Bool, String?) -> Void) {
    self.answer = answer
    ofPage = request.ofPage
    heading = style.softLabel(request.title, 13, .semibold)
    words.isEditable = false
    words.isSelectable = false
    words.drawsBackground = false
    words.textContainerInset = .zero
    words.textContainer?.lineFragmentPadding = 2
    words.font = style.soft(13)
    words.textColor = style.muted
    words.string = request.message.count > Self.most ? request.message.prefix(Self.most) + "…" : request.message
    scroll = .forText(words)
    scroll.drawsBackground = false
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
    stop = request.stops.map { SoftButton(NativeStrings.text("Stop Messages"), .plain, style: style, action: $0) }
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
    case 125: move(20)
    case 126: move(-20)
    case 121: move(scroll.contentSize.height - 20)
    case 116: move(20 - scroll.contentSize.height)
    default: super.keyDown(with: event)
    }
  }
  private func move(_ step: CGFloat) {
    let clip = scroll.contentView, most = max(0, words.frame.height - clip.bounds.height)
    clip.scroll(to: NSPoint(x: 0, y: min(most, max(0, clip.bounds.minY + step))))
    scroll.reflectScrolledClipView(clip)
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
    let side = ceil(confirm.intrinsicContentSize.width), other = cancel.map { ceil($0.intrinsicContentSize.width) + 8 } ?? 0
    let third = stop.map { ceil($0.intrinsicContentSize.width) } ?? 0
    let row: CGFloat = third > 0 && third + 8 + other + side > inner ? 34 : 0
    let most = max(18, bounds.height - 130 - input - row)
    var needed: CGFloat = 0
    if !words.string.isEmpty, let manager = words.layoutManager, let container = words.textContainer {
      words.frame.size.width = inner
      manager.ensureLayout(for: container)
      needed = ceil(manager.usedRect(for: container).height)
    }
    let text = min(needed, most)
    let height = 16 + 18 + (text > 0 ? 8 + text : 0) + input + 16 + 30 + row + 16
    put(card, floor((bounds.width - width) / 2), max(8, floor((bounds.height - height) / 3)), width, height)
    card.put(heading, 16, 16, inner, 18)
    card.put(scroll, 16, 42, inner, text)
    words.frame = NSRect(x: 0, y: 0, width: inner, height: max(needed, text))
    if let field { card.put(field, 16, height - 62 - 28 - row, inner, 24) }
    card.put(confirm, width - 16 - side, height - 46, side, 30)
    if let cancel { card.put(cancel, width - 16 - side - other, height - 46, other - 8, 30) }
    if let stop { card.put(stop, row > 0 ? width - 16 - third : 16, height - 46 - row, third, 30) }
  }
}

/// Knows whether a page plays sound and turns it off.
@MainActor final class PageSound: NSObject, WKScriptMessageHandler {
  static let name = "foxPageSound"
  private(set) var muted = false
  private var frames = [(id: String, frame: WKFrameInfo, plays: Bool)]()
  private weak var page: WKWebView?
  var playing: Bool { frames.contains { $0.plays } }

  func configure(_ controller: WKUserContentController) {
    controller.add(self, name: Self.name)
    controller.addUserScript(WKUserScript(source: Self.script, injectionTime: .atDocumentStart, forMainFrameOnly: false))
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: String], let id = body["id"], let state = body["state"] else { return }
    page = message.webView
    frames.removeAll { $0.id == id && (state == "start" || state == "gone") }
    if state == "start" {
      frames.append((id, message.frameInfo, false))
      if frames.count > 50 { frames.removeFirst() }
      tell(message.frameInfo)
    } else if let index = frames.firstIndex(where: { $0.id == id }) {
      frames[index].plays = state == "plays"
    }
  }

  func reset() { frames.removeAll() }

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
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2), post = state => port.postMessage({ id, state });
      const tell = () => {
        const plays = [...media].some(([m, quiet]) => !m.paused && !m.ended && m.volume > 0 && !(muted ? quiet : m.muted))
          || [...contexts].some(c => c.state === "running" || held.has(c));
        if (plays !== last) { last = plays; post(plays ? "plays" : "quiet"); }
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
      addEventListener("pagehide", () => post("gone"));
      addEventListener("pageshow", event => { if (event.persisted) { last = false; post("start"); tell(); } });
      post("start");
    })();
    """#
}

extension Browser {
  static let filePages = "/api/assets/"

  static func chooseWithPanel(_ panel: NSOpenPanel, _ window: NSWindow?, _ done: @escaping @MainActor @Sendable ([URL]?) -> Void) {
    guard let window else { return done(nil) }
    panel.beginSheetModal(for: window) { done($0 == .OK ? panel.urls : nil) }
  }

  static func saveWithPanel(_ panel: NSSavePanel, _ window: NSWindow?, _ done: @escaping @MainActor @Sendable (URL?) -> Void) {
    guard let window else { return done(nil) }
    panel.beginSheetModal(for: window) { done($0 == .OK ? panel.url : nil) }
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

  func pageAsks(_ request: PageDialog.Request, answer: @escaping (Bool, String?) -> Void) {
    guard !quiet, !leaves else { return answer(false, nil) }
    questions += 1
    var request = request
    request.ofPage = true
    if questions > 1 {
      request.stops = { [weak self] in
        self?.quiet = true
        self?.endDialogs()
      }
    }
    ask(request, answer: answer)
  }

  /// A page that asks without end hears no more answers. When it still does not let go, it loses its view.
  func leave(_ next: @escaping () -> Void) {
    leaving?.cancel()
    guard let page, quiet || leaves || dialogs.contains(where: \.ofPage) else { return next() }
    leaves = true
    endDialogs()
    leaving = Task { [weak self] in
      let responds = await Self.responds(page)
      guard let self, !Task.isCancelled else { return }
      leaves = false
      if !responds { dropPage() }
      next()
    }
  }

  private static func responds(_ page: WKWebView) async -> Bool {
    let (answers, feed) = AsyncStream<Bool>.makeStream()
    page.evaluateJavaScript("0", in: nil, in: .defaultClient) { _ in feed.yield(true) }
    let limit = Task {
      try? await Task.sleep(for: .milliseconds(700))
      feed.yield(false)
    }
    defer { limit.cancel() }
    for await answer in answers { return answer }
    return false
  }

  static func isBlank(_ address: String) -> Bool { address.isEmpty || address == "about:blank" }

  func step(_ direction: Int) {
    let list = page?.backForwardList, item = direction < 0 ? list?.backItem : list?.forwardItem
    guard let item else { return }
    leave { [weak self] in
      guard let self else { return }
      if let page { page.go(to: item) } else { open(item.url) }
    }
  }

  func showAddress() {
    guard let url = page?.url else { return }
    address.stringValue = Self.isBlank(url.absoluteString) ? "" : url.absoluteString
    wanted = url
  }

  /// The new page took the place of the old one.
  func arrived() {
    arriving = nil
    questions = 0
    quiet = false
    saveLine.renew()
    sound.reset()
    if address.currentEditor() == nil { showAddress() } else { wanted = page?.url }
  }

  /// A file is not a page: the pane keeps the page that it had, and a tab made only for the file goes.
  func take(_ download: WKDownload) {
    download.delegate = PageDownload(self)
    arriving = nil
    let shown = page?.backForwardList.currentItem?.url
    if isChild, shown.map({ Self.isBlank($0.absoluteString) }) != false {
      DispatchQueue.main.async { [weak self] in self?.closed?() }
    } else if let shown {
      address.stringValue = shown.absoluteString
      wanted = shown
    }
  }

  func open(_ url: URL) {
    address.stringValue = url.absoluteString
    loadPage()
  }

  /// A page that has not begun to load does not say that it stopped.
  func stop() {
    page?.stopLoading()
    stopped = true
    leave { [weak self] in
      guard let self, page == nil else { return }
      empty.stringValue = NativeStrings.text("This page does not stop asking.")
      empty.isHidden = false
      tryAgain.isHidden = false
      titleChanged?()
      needsLayout = true
    }
  }

  func refresh(fresh: Bool = false) {
    guard page != nil else { return }
    leave { [weak self] in self?.loadAgain(fresh: fresh) }
  }

  func loadAgain(fresh: Bool = false) {
    stopped = false
    if let arriving { return open(arriving) }
    guard let page, let url = page.url else {
      if let wanted { open(wanted) } else { loadPage() }
      return
    }
    if let file, file.url.path == url.path, let workspace = hostWorkspace {
      workspace.openFile(file.path, chat: file.chat, in: self)
    } else if fresh {
      page.reloadFromOrigin()
    } else {
      page.reload()
    }
  }

  /// Takes the place of the page that is shown, so Back does not lead to the old address.
  func replace(_ url: URL) {
    guard let page, page.url != nil, !page.isHidden else { return open(url) }
    wanted = url
    page.callAsyncJavaScript("location.replace(url)", arguments: ["url": url.absoluteString], in: nil, in: .defaultClient)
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
    if BrowserHistory.isNear(url), foreign || workspace.here.destination?.local == false { return }
    if forgotten == url { return }
    forgotten = nil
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
    if let command = hostWorkspace?.commands.first(where: { $0.title == "Reload Without Cache" }), !command.key.isEmpty {
      menu.items[1].keyEquivalent = command.key
      menu.items[1].keyEquivalentModifierMask = command.flags
    }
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
      forgotten = page?.url
      if let workspace = hostWorkspace {
        workspace.root.browserHistory.clear()
        for host in workspace.panes.values { host.content.needsLayout = true }
      }
      if page?.url != nil { refresh(fresh: true) }
      hostWorkspace?.report(NativeStrings.text("Website data cleared."))
    }
  }
}

extension Browser {
  /// The keys of a window that a page opened. `nil` for a command that is not about a page.
  func offers(_ command: String) -> Bool? {
    guard isPopup else { return nil }
    switch command {
    case "Reload Preview", "Reload Without Cache", "Larger Text", "Smaller Text", "Actual Size", "Find…", "Find Next", "Find Previous":
      return page != nil
    case "Back in Browser": return page?.canGoBack == true
    case "Forward in Browser": return page?.canGoForward == true
    case "Focus Composer", "Focus Web Address": return true
    default: return nil
    }
  }

  func runs(_ command: String) -> Bool {
    guard let enabled = offers(command) else { return false }
    guard enabled else { return true }
    switch command {
    case "Reload Preview": refresh()
    case "Reload Without Cache": refresh(fresh: true)
    case "Larger Text": zoomPage(1)
    case "Smaller Text": zoomPage(-1)
    case "Actual Size": zoomPage(0)
    case "Find…": showFind()
    case "Find Next": stepFind(1)
    case "Find Previous": stepFind(-1)
    case "Back in Browser": step(-1)
    case "Forward in Browser": step(1)
    default: window?.makeFirstResponder(address)
    }
    return true
  }
}

/// A project file in the browser. Its address ends after a while, so Fox asks for a new one.
struct PageFile {
  let path, chat: String
  let url: URL
}

/// A small window that a page opened. Its page ends with it.
final class PagePopup: NSWindow {
  var ended: (() -> Void)?

  override func close() {
    let ended = ended
    self.ended = nil
    super.close()
    ended?()
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if event.characters == "+", event.modifierFlags.contains(.command), let browser = contentView as? Browser { return browser.runs("Larger Text") }
    return super.performKeyEquivalent(with: event)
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
      browser.home = self
      browser.saveFile = source.saveFile
      browser.foreign = source.foreign || here.destination?.local == false
      browser.openChild = { [weak source] in source?.openChild?($0) }
      let window = PagePopup(contentRect: NSRect(x: 0, y: 0, width: min(1200, max(360, size.width)), height: min(900, max(320, size.height + 40))),
        styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.appearanceSource = self.window
      window.title = NativeStrings.text("Browser")
      window.contentView = browser
      browser.titleChanged = { [weak window, weak browser] in
        if let window, let title = browser?.page?.title, !title.isEmpty { ScreenMask.title(title, in: window) }
      }
      browser.closed = { [weak window] in window?.close() }
      window.ended = { [weak self, weak window, weak browser] in
        browser?.endDialogs()
        browser?.dropPage()
        window?.contentView = NSView()
        self?.pagePopups.removeAll { $0 === window }
      }
      pagePopups.append(window)
      window.center()
      if live { window.makeKeyAndOrderFront(nil) }
      return browser
    case .tab(let background):
      guard usesWorkspaceTabs, let tab = tabs.containing(pane) else { return nil }
      let value = Pane.browser(UUID()), before = tabs.active, project = source.historyProject
      let foreign = source.foreign || here.destination?.local == false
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
      browser?.foreign = foreign
      browser?.saveFile = source.saveFile
      return browser
    }
  }

  func openFileInBrowser(_ path: String, chat: String) { openFile(path, chat: chat) }

  /// Shows a project file, or asks for a new address for the one that `browser` shows.
  func openFile(_ path: String, chat: String, in browser: Browser? = nil) {
    guard let server = server(for: chat) as? any ProjectFilesReader, let base = facts(for: chat).destination?.base else { return }
    opensFile = Task { [weak self, weak browser] in
      do {
        let address = try await server.filePage(path, chat: chat)
        guard let self else { return }
        guard address.hasPrefix(Browser.filePages), !address.contains(".."),
          let url = URL(string: address, relativeTo: base)?.absoluteURL, url.host == base.host
        else { throw FoxClientError.invalidEndpoint }
        let target = browser ?? showBrowser()
        target?.file = .init(path: path, chat: chat, url: url)
        if browser == nil { target?.open(url) } else { target?.replace(url) }
      } catch { self?.report(NativeStrings.text("Could not open this file.")) }
    }
  }
}
