import AppKit
import FoxKit
import WebKit

final class DeviceViewer: Surface, WKNavigationDelegate {
  private struct Target: Equatable {
    let session: DeviceSession
    let hubPath: String
  }

  private final class Messages: NSObject, WKScriptMessageHandler {
    weak var viewer: DeviceViewer?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
      guard message.frameInfo.isMainFrame, let viewer, message.webView === viewer.page,
        let body = message.body as? String,
        let event = try? JSONDecoder().decode(StreamEvent.self, from: Data(body.utf8))
      else { return }
      viewer.receive(event)
    }
  }

  private struct StreamEvent: Decodable {
    let type: String
    let status: String?
    let connected: Bool?
  }

  private var style: Style
  private let messages = Messages()
  private let status = NSTextField(labelWithString: "")
  private var page: WKWebView?
  private var target: Target?
  private var remote: RemoteServer?
  private var connecting: Task<Void, Never>?
  private var retried = false
  private var canControl = false
  private var inputConnected = false
  private var failed = false
  private lazy var home = style.button(NativeStrings.text("Home"), "house") { [weak self] in self?.command("home") }
  private lazy var rotate = style.button(NativeStrings.text("Rotate"), "rotate.right") { [weak self] in self?.command("rotate") }
  private lazy var retry = style.button(NativeStrings.text("Try again")) { [weak self] in
    self?.retried = false
    self?.connect()
  }

  init(style: Style) {
    self.style = style
    super.init(frame: .zero)
    messages.viewer = self
    status.alignment = .center
    status.lineBreakMode = .byWordWrapping
    status.maximumNumberOfLines = 3
    addSubview(status)
    addSubview(home)
    addSubview(rotate)
    addSubview(retry)
    refreshControls()
    apply(style)
  }

  required init?(coder: NSCoder) { fatalError() }
  deinit { connecting?.cancel() }

  func apply(_ style: Style) {
    self.style = style
    status.font = style.font(-1)
    status.textColor = style.muted
    [home, rotate, retry].forEach { $0.contentTintColor = style.text }
    page?.underPageBackgroundColor = style.canvas
    page?.evaluateJavaScript(
      "document.body.style.background = '\(style.dark ? "#171717" : "#ffffff")';", completionHandler: nil)
    paint(style.canvas)
  }

  func show(_ session: DeviceSession, hubPath: String, remote: RemoteServer, canControl: Bool) {
    let next = Target(session: session, hubPath: hubPath)
    guard target != next || self.remote !== remote || self.canControl != canControl else { return }
    self.canControl = canControl
    refreshControls()
    target = next
    self.remote = remote
    retried = false
    if canShow { connect() }
  }

  func clear() {
    target = nil
    remote = nil
    unload()
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if canShow {
      if page == nil, target != nil { connect() }
    } else {
      unload()
    }
  }

  override func viewDidHide() {
    super.viewDidHide()
    unload()
  }

  override func viewDidUnhide() {
    super.viewDidUnhide()
    if canShow, target != nil, page == nil, connecting == nil { connect() }
  }

  private var canShow: Bool { window != nil && !isHiddenOrHasHiddenAncestor }

  override func layout() {
    super.layout()
    let width = bounds.width
    let height = bounds.height
    if let page { put(page, 0, 0, width, max(0, height - 34)) }
    put(status, 12, max(4, height / 2 - 32), max(0, width - 24), 44)
    put(retry, max(0, (width - 104) / 2), height / 2 + 16, 104, 28)
    put(home, max(0, (width - 60) / 2), max(0, height - 31), 28, 28)
    put(rotate, max(0, (width - 60) / 2 + 32), max(0, height - 31), 28, 28)
  }

  private func refreshControls() {
    home.isEnabled = canControl && inputConnected
    rotate.isEnabled = canControl && inputConnected
    retry.isHidden = !failed
  }

  private func unload() {
    connecting?.cancel()
    connecting = nil
    if let page {
      if let responder = window?.firstResponder as? NSView,
        responder === page || responder.isDescendant(of: page) {
        window?.makeFirstResponder(nil)
      }
      page.configuration.userContentController.removeScriptMessageHandler(forName: "deviceStream")
      page.evaluateJavaScript("window.T3DeviceStream?.stop()", completionHandler: nil)
      page.stopLoading()
      page.removeFromSuperview()
      self.page = nil
    }
    inputConnected = false
    refreshControls()
  }

  private func connect() {
    unload()
    failed = false
    refreshControls()
    status.isHidden = false
    status.stringValue = NativeStrings.text("Connecting…")
    guard canShow, let target, let remote else { return }
    connecting = Task { [weak self] in
      do {
        let media = try await remote.deviceMedia(hubPath: target.hubPath)
        guard !Task.isCancelled, let self, canShow else { return }
        connecting = nil
        try load(target, media)
      } catch {
        if !Task.isCancelled { self?.showFailure() }
      }
    }
  }

  private func load(_ target: Target, _ media: DeviceMedia) throws {
    guard let url = AppResources.url("DeviceStream", "js"),
      let script = try? String(contentsOf: url, encoding: .utf8) else { throw FoxClientError.invalidFrame }
    let screen = target.session
    let settings: [String: Any] = [
      "platform": screen.platform.rawValue, "deviceId": screen.deviceId, "videoOnly": !canControl,
      "allowFocusTraversal": true,
      "access": [
        "httpBase": media.httpBase.absoluteString, "wsBase": media.wsBase.absoluteString,
        "query": ["hostId": screen.hostId, "wsTicket": media.ticket], "credentials": false,
      ],
      "colors": [
        "background": style.dark ? "#171717" : "#ffffff",
        "foreground": style.dark ? "#eeeeee" : "#222222",
        "muted": style.dark ? "#bbbbbb" : "#555555",
      ],
      "labels": [
        "screen": NativeStrings.text("Device screen"),
        "reconnectingControls": NativeStrings.text("Connecting…"),
      ],
    ]
    let json = String(decoding: try JSONSerialization.data(withJSONObject: settings), as: UTF8.self)
      .replacingOccurrences(of: "<", with: "\\u003c")
    let safeScript = script.replacingOccurrences(of: "</script", with: "<\\/script", options: .caseInsensitive)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.userContentController.add(messages, name: "deviceStream")
    let viewer = WKWebView(frame: .zero, configuration: config)
    viewer.navigationDelegate = self
    viewer.underPageBackgroundColor = style.canvas
    viewer.setAccessibilityLabel(NativeStrings.text("Device screen"))
    page = viewer
    addSubview(viewer, positioned: .below, relativeTo: status)
    needsLayout = true
    viewer.loadHTMLString("""
      <!doctype html><html><head><meta charset="utf-8">
      <meta name="referrer" content="no-referrer"></head><body><script>
      window.ReactNativeWebView = { postMessage: (body) => window.webkit.messageHandlers.deviceStream.postMessage(body) };
      const failed = () => window.ReactNativeWebView.postMessage('{"type":"status","status":"error"}');
      window.addEventListener("error", failed);
      window.addEventListener("unhandledrejection", failed);
      \(safeScript)
      try { T3DeviceStream.start(\(json)); } catch { failed(); }
      </script></body></html>
      """, baseURL: URL(fileURLWithPath: "/"))
  }

  private func command(_ button: String) {
    guard canShow, inputConnected, canControl else { return }
    page?.evaluateJavaScript("T3DeviceStream.command('\(button)')", completionHandler: nil)
  }

  private func receive(_ event: StreamEvent) {
    switch event.type {
    case "input":
      inputConnected = event.connected == true
      refreshControls()
    case "status":
      if event.status == "streaming" {
        status.isHidden = true
        failed = false
        refreshControls()
      } else if event.status == "error" { showFailure() }
    case "unauthorized":
      if retried { showFailure() }
      else { retried = true; connect() }
    default: break
    }
  }

  private func showFailure() {
    unload()
    status.stringValue = NativeStrings.text("Could not show the device.")
    status.isHidden = false
    failed = true
    refreshControls()
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
  ) {
    let initial = action.targetFrame?.isMainFrame == true
      && ["about:blank", "file:///"].contains(action.request.url?.absoluteString ?? "")
      && action.navigationType == .other
    decisionHandler(initial ? .allow : .cancel)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if webView === page { showFailure() }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if webView === page { showFailure() }
  }
}
