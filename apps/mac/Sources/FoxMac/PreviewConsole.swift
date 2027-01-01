#if !FOX_STORE
  import AppKit
  import WebKit

  struct PreviewConsole {
    static let limit = 60
    private(set) var entries = [String]()

    static func origin(_ url: URL) -> String? {
      guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
        let scheme = parts.scheme?.lowercased(), let host = parts.host?.lowercased(),
        parts.user == nil, parts.password == nil, ["http", "https"].contains(scheme)
      else { return nil }
      return scheme + "://" + host + ":" + String(parts.port ?? (scheme == "https" ? 443 : 80))
    }

    mutating func record(_ text: String, frame: URL, page: URL) {
      guard entries.count < Self.limit, let origin = Self.origin(page),
        Self.origin(frame) == origin
      else { return }
      let clipped = String(String.UnicodeScalarView(text.unicodeScalars.prefix(500)))
        .components(separatedBy: .controlCharacters).joined(separator: " ")
        .trimmingCharacters(in: .whitespacesAndNewlines)
      guard !clipped.isEmpty else { return }
      entries.append(clipped)
    }

    mutating func reset() { entries.removeAll() }

    /// The address without its query, which can hold private values.
    static func plainAddress(_ url: URL) -> String? {
      guard origin(url) != nil, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
      else { return nil }
      parts.query = nil
      parts.fragment = nil
      return parts.url?.absoluteString
    }

    func context(for url: URL) -> String? {
      guard let address = Self.plainAddress(url) else { return nil }
      let errors = entries.suffix(20).map { "    " + $0 }.joined(separator: "\n")
      return errors.isEmpty
        ? "Review this preview: " + address
        : "Review this preview: " + address + "\n\nBrowser console errors:\n" + errors
    }
  }

  @MainActor
  final class PreviewObserver: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    static let name = "foxPreviewConsole"
    weak var browser: Browser?

    func configure(_ settings: WKWebViewConfiguration) {
      settings.userContentController.add(self, name: Self.name)
      settings.userContentController.addUserScript(
        WKUserScript(
          source: #"""
            (() => {
              let sent = 0;
              const publish = text => {
                if (sent++ >= 60 || typeof text !== "string") return;
                try { window.webkit.messageHandlers.foxPreviewConsole.postMessage(text.slice(0, 500)); } catch {}
              };
              const safe = value => typeof value === "string" ? value
                : typeof value === "number" || typeof value === "boolean" ? String(value) : "[object]";
              window.addEventListener("error", event => publish(event.message || "Resource failed to load."));
              window.addEventListener("unhandledrejection", event => publish("Unhandled rejection: " + safe(event.reason)));
              const report = console.error;
              console.error = function (...args) {
                publish(args.slice(0, 8).map(safe).join(" "));
                return report.apply(this, args);
              };
            })();
            """#, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func userContentController(
      _ controller: WKUserContentController, didReceive message: WKScriptMessage
    ) {
      guard message.name == Self.name, message.frameInfo.isMainFrame,
        let browser, let frame = message.frameInfo.request.url, let current = browser.page?.url,
        message.webView === browser.page, let text = message.body as? String
      else { return }
      browser.recordConsole(text, from: frame, page: current)
    }

    func webView(
      _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
      decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
      let url = action.request.url, allowed = url.flatMap(PreviewConsole.origin) != nil
      if allowed, let url, action.navigationType == .linkActivated, action.modifierFlags.contains(.command),
        let child = browser?.openChild?(.tab(background: !action.modifierFlags.contains(.shift)))
      {
        decisionHandler(.cancel)
        child.open(url)
        return
      }
      decisionHandler(allowed || action.targetFrame?.isMainFrame == false ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
      browser?.picker.stop()
      browser?.endDialogs()
      browser?.stopped = false
      browser?.clearConsole()
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
      if let url = webView.url {
        browser?.address.stringValue = url.absoluteString
        browser?.wanted = url
      }
      browser?.serverWatch?.cancel()
      browser?.returnToPlace()
      browser?.previewError(nil)
      browser?.finished()
      browser?.titleChanged?()
      browser?.needsLayout = true
    }
    func webView(
      _ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error
    ) {
      if (error as NSError).code != NSURLErrorCancelled {
        browser?.previewError("Could not load this page.")
      }
    }
    func webView(
      _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
      withError error: any Error
    ) {
      if (error as NSError).code != NSURLErrorCancelled {
        let url = (error as NSError).userInfo[NSURLErrorFailingURLErrorKey] as? URL ?? webView.url
        browser?.unanswered(url, off: (error as NSError).code == NSURLErrorCannotConnectToHost)
      }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      browser?.endDialogs()
      browser?.previewError("Preview closed unexpectedly. Reload to try again.")
    }
  }

  extension Browser {
    func recordConsole(_ text: String, from frame: URL, page: URL) {
      console.record(text, frame: frame, page: page)
      refreshConsole()
    }

    func clearConsole() {
      console.reset()
      refreshConsole()
    }

    func refreshConsole() {
      let count = console.entries.count
      consoleButton?.setAccessibilityLabel("Console, \(count) errors")
      consoleButton?.title = "Console (\(count))"
      consoleButton?.toolTip = "Console (\(count))"
      consoleButton?.image = NSImage(systemSymbolName: "terminal", accessibilityDescription: nil)
      consoleButton?.imagePosition = .imageLeading
      needsLayout = true
      guard consoleOpen, let log = consoleView?.documentView as? NSTextView else { return }
      log.string =
        console.entries.isEmpty ? "No console errors." : console.entries.joined(separator: "\n")
      log.scrollToEndOfDocument(nil)
    }

    func unanswered(_ url: URL?, off: Bool = false) {
      previewError("Could not reach this address.")
      if let url, let name = url.nearbyName {
        empty.stringValue = NativeStrings.format(off ? "The server at %@ is off" : "%@ does not answer. Is its server running?", name)
        waitForServer(url)
      }
      titleChanged?()
      needsLayout = true
    }

    func previewError(_ value: String?) {
      tryAgain.isHidden = value == nil || page == nil
      empty.stringValue = NativeStrings.text(value ?? "Enter a web address to begin")
      empty.isHidden = value == nil && page != nil
      page?.isHidden = value != nil
    }

    func sendPreview() {
      guard let url = page?.url, let payload = console.context(for: url) else { return }
      sendToAgent?(payload)
    }
  }
#endif
