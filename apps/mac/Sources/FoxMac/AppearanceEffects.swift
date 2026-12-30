import AppKit
import WebKit
import FoxKit

extension Application {
  static func appearanceStage(_ version: String) -> String {
    if version.localizedStandardContains("nightly") { return "Nightly" }
    if version.localizedStandardContains("dev") { return "Dev" }
    return ""
  }
}

extension Workspace {
  func animateAppearancePanel(_ panel: NSView, showing: Bool) {
    let duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0
      : Double(min(400, max(0, p.panelAnimationDurationMs ?? 0))) / 1000
    if duration == 0 {
      if !showing { panel.removeFromSuperview() }
      return
    }
    if showing { panel.alphaValue = 0 }
    NSAnimationContext.runAnimationGroup { animation in
      animation.duration = duration
      panel.animator().alphaValue = showing ? 1 : 0
    } completionHandler: { [weak panel] in
      MainActor.assumeIsolated { if !showing { panel?.removeFromSuperview() } }
    }
  }

  func updateEnvironmentBadge(sidebarWidth width: CGFloat, above material: NSView) {
    let mode = p.environmentIdentificationMode ?? "artwork"
    let assigned = switch mode {
    case "dev-artwork": "Dev"
    case "nightly-artwork": "Nightly"
    case "artwork", "pill": appearanceStage
    default: ""
    }
    let theme = p.theme(for: s.dark ? .dark : .light)
    let showArtwork = !assigned.isEmpty && mode != "pill" && theme.group != "Custom themes"
    if showArtwork {
      if environmentArtwork.superview == nil { rail.addSubview(environmentArtwork, positioned: .above, relativeTo: material) }
      environmentArtwork.stage = assigned
      environmentArtwork.tint = s.accent
      environmentArtwork.frame = NSRect(x: 0, y: 0, width: width, height: 72)
    }
    environmentArtwork.isHidden = !showArtwork
    let label = showArtwork || mode == "none" ? ""
      : (mode == "pill" || theme.group == "Custom themes" ? appearanceStage : "")
    environmentBadge.isHidden = label.isEmpty
    if !label.isEmpty {
      environmentBadge.stringValue = label
      environmentBadge.font = .systemFont(ofSize: 10, weight: .medium)
      environmentBadge.textColor = s.sidebarText
      environmentBadge.alignment = .center
      environmentBadge.paint(s.sidebar, 8, s.line)
      rail.put(environmentBadge, max(0, width - 61), 10, 49, 19)
    }
  }
}

final class SidebarEnvironmentArtwork: Surface {
  var stage = "" { didSet { if stage != oldValue { needsDisplay = true } } }
  var tint = NSColor.clear { didSet { if tint != oldValue { needsDisplay = true } } }

  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override func draw(_ dirtyRect: NSRect) {
    guard bounds.width > 0 else { return }
    NSGradient(starting: tint.withAlphaComponent(0.24), ending: tint.withAlphaComponent(0))?
      .draw(in: bounds, angle: 90)
    tint.withAlphaComponent(0.22).set()
    if stage == "Dev" {
      let lines = NSBezierPath()
      lines.lineWidth = 0.5
      for x in stride(from: 0.0, to: bounds.width, by: 16) {
        lines.move(to: NSPoint(x: x, y: 0)); lines.line(to: NSPoint(x: x, y: 52))
      }
      for y in stride(from: 4.0, to: 52, by: 12) {
        lines.move(to: NSPoint(x: 0, y: y)); lines.line(to: NSPoint(x: bounds.width, y: y))
      }
      lines.stroke()
    } else {
      for index in 0..<42 {
        let x = CGFloat((index * 61 + 14) % 287)
        let y = CGFloat((index * 19 + 10) % 48)
        let side: CGFloat = index % 5 == 0 ? 2.5 : 1.25
        NSBezierPath(ovalIn: NSRect(x: x, y: y, width: side, height: side)).fill()
      }
    }
  }
}

extension Style {
  func htmlAttachmentWidth(available: CGFloat, chat: CGFloat) -> CGFloat {
    switch htmlPreviewWidth {
    case "wide": max(chat, min(1100, available - 32))
    case "full": max(chat, available - 32)
    default: chat
    }
  }
}

final class AppearanceHTMLView: Surface, WKNavigationDelegate {
  private let browser: WKWebView
  private let status: NSTextField
  private var load: Task<Void, Never>?
  private var initialNavigation: WKNavigation?

  init(_ file: FoxKit.Attachment, source: (any ProjectReader)?, style: Style) {
    let options = WKWebViewConfiguration()
    options.websiteDataStore = .nonPersistent()
    options.defaultWebpagePreferences.allowsContentJavaScript = false
    browser = WKWebView(frame: .zero, configuration: options)
    status = style.label(source == nil ? "Connect to load " + file.name : "Loading " + file.name + "…", -2, style.muted)
    super.init(frame: .zero)
    browser.navigationDelegate = self
    browser.isHidden = true
    browser.setAccessibilityLabel(file.name)
    paint(style.panel, 8, style.line)
    layer?.masksToBounds = true
    addSubview(browser)
    addSubview(status)
    guard let source else { return }
    load = Task { [weak self] in
      do {
        let bytes = try await source.asset(["_tag": "attachment", "attachmentId": file.id])
        guard let self, !Task.isCancelled else { return }
        guard bytes.count <= 5_000_000, let html = String(data: bytes, encoding: .utf8) else {
          status.stringValue = "Couldn’t load " + file.name
          return
        }
        initialNavigation = browser.loadHTMLString(Self.restrictedDocument(html), baseURL: nil)
      } catch {
        self?.status.stringValue = "Couldn’t load " + file.name
      }
    }
  }

  static func restrictedDocument(_ html: String) -> String {
    """
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'">
    """ + html
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
    if browser.isHidden, action.request.url?.absoluteString == "about:blank", action.targetFrame?.isMainFrame == true {
      return .allow
    }
    return .cancel
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard navigation === initialNavigation else { return }
    browser.isHidden = false
    status.isHidden = true
  }

  override func layout() {
    super.layout()
    put(browser, 0, 0, bounds.width, bounds.height)
    put(status, 15, 12, bounds.width - 30, 24)
  }

  isolated deinit { load?.cancel() }
  required init?(coder: NSCoder) { fatalError() }
}
