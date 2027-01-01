#if !FOX_STORE
  import AppKit
  import FoxKit
  import WebKit

  /// Points at a part of a page. The script runs apart from the page, so the page cannot answer for it.
  @MainActor final class PagePointer: NSObject, WKScriptMessageHandler {
    static let name = "foxPagePick"
    static let world = WKContentWorld.world(name: "foxPagePick")

    struct Pick: Equatable {
      let area: Bool
      let rect: NSRect
      let tag, selector, text, html: String

      init?(_ body: Any) {
        guard let body = body as? [String: Any], let numbers = body["rect"] as? [Double], numbers.count == 4,
          numbers.allSatisfy({ $0.isFinite && abs($0) < 1_000_000 }), numbers[2] > 0, numbers[3] > 0 else { return nil }
        func words(_ key: String, _ limit: Int) -> String {
          let value = (body[key] as? String ?? "").components(separatedBy: .controlCharacters).joined(separator: " ")
          return String(value.trimmingCharacters(in: .whitespaces).prefix(limit))
        }
        area = body["area"] as? Bool == true
        rect = NSRect(x: numbers[0], y: numbers[1], width: numbers[2], height: numbers[3])
        tag = words("tag", 60)
        selector = words("selector", 1000)
        text = words("text", 300)
        html = words("html", 2000)
      }

      @MainActor var label: String {
        if area { return NativeStrings.text("Area of the page") }
        let words = text.isEmpty ? selector : text
        return tag + (words.isEmpty ? "" : " “" + String(words.prefix(40)) + "”")
      }
    }

    private(set) var active = false { didSet { changed() } }
    var changed: () -> Void = {}
    var picked: ((Pick) -> Void)?
    private weak var page: WKWebView?

    func toggle(_ page: WKWebView?) { active ? stop() : start(page) }

    func start(_ page: WKWebView?) {
      guard let page else { return }
      if self.page !== page {
        self.page = page
        page.configuration.userContentController.add(Carrier(self), contentWorld: Self.world, name: Self.name)
      }
      active = true
      page.evaluateJavaScript(Self.script + "\nfoxPick.start();", in: nil, in: Self.world)
      page.window?.makeFirstResponder(page)
    }

    func stop() {
      guard active else { return }
      active = false
      page?.evaluateJavaScript("globalThis.foxPick?.stop();", in: nil, in: Self.world)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
      guard active, message.frameInfo.isMainFrame, message.webView === page else { return }
      if message.body as? String == "cancel" { stop(); return }
      if let pick = Pick(message.body) { picked?(pick) }
    }

    /// The page keeps its message handlers, so it must not keep the picker.
    private final class Carrier: NSObject, WKScriptMessageHandler {
      weak var picker: PagePointer?
      init(_ picker: PagePointer) { self.picker = picker }
      func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        picker?.userContentController(controller, didReceive: message)
      }
    }

    static let script = #"""
      globalThis.foxPick ??= (() => {
        let frame, start, held = false, on = false;
        const post = body => window.webkit.messageHandlers.foxPagePick.postMessage(body);
        const show = r => {
          Object.assign(frame.style, { display: "block", left: r.x + "px", top: r.y + "px", width: r.width + "px", height: r.height + "px" });
        };
        const selector = element => {
          const parts = [];
          for (let node = element; node instanceof Element && parts.length < 6; node = node.parentElement) {
            if (node.id) { parts.unshift("#" + CSS.escape(node.id)); break; }
            const tag = node.localName;
            const same = node.parentElement ? [...node.parentElement.children].filter(other => other.localName === tag) : [];
            parts.unshift(same.length > 1 ? tag + ":nth-of-type(" + (same.indexOf(node) + 1) + ")" : tag);
          }
          return parts.join(" > ");
        };
        const area = event => ({
          x: Math.min(start.x, event.clientX), y: Math.min(start.y, event.clientY),
          width: Math.abs(event.clientX - start.x), height: Math.abs(event.clientY - start.y)
        });
        const quiet = event => { event.preventDefault(); event.stopImmediatePropagation(); };
        const move = event => {
          quiet(event);
          if (held) return;
          if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) { show(area(event)); return; }
          const element = document.elementFromPoint(event.clientX, event.clientY);
          if (element && !start) show(element.getBoundingClientRect());
        };
        const down = event => { quiet(event); if (!held && event.button === 0) start = { x: event.clientX, y: event.clientY }; };
        const up = event => {
          quiet(event);
          if (!start || held) return;
          const dragged = Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6;
          const element = document.elementFromPoint(start.x, start.y);
          const r = dragged ? area(event) : element?.getBoundingClientRect();
          start = undefined;
          if (!r || r.width < 1 || r.height < 1) return;
          held = true;
          show(r);
          post({ area: dragged, rect: [r.x, r.y, r.width, r.height], tag: dragged ? "" : element.localName,
            selector: dragged ? "" : selector(element), text: dragged ? "" : (element.innerText || element.getAttribute("aria-label") || element.getAttribute("alt") || "").slice(0, 600),
            html: dragged ? "" : element.outerHTML.slice(0, 2000) });
        };
        const key = event => { if (event.key === "Escape") { quiet(event); post("cancel"); } };
        const events = [["pointermove", move], ["pointerdown", down], ["pointerup", up], ["mousemove", quiet],
          ["mousedown", quiet], ["mouseup", quiet], ["click", quiet], ["dblclick", quiet], ["keydown", key]];
        return {
          start() {
            if (on) return;
            on = true; held = false; start = undefined;
            frame = document.createElement("div");
            frame.style.cssText = "all:initial;position:fixed;display:none;pointer-events:none;box-sizing:border-box;z-index:2147483647;border:2px solid #3b82f6;border-radius:4px;background:rgba(59,130,246,.12)";
            document.documentElement.append(frame);
            for (const [name, run] of events) window.addEventListener(name, run, { capture: true, passive: false });
          },
          resume() { held = false; if (frame) frame.style.display = "none"; },
          hide() { if (frame) frame.style.display = "none"; },
          stop() {
            on = false; held = false; start = undefined; frame?.remove();
            for (const [name, run] of events) window.removeEventListener(name, run, { capture: true });
          }
        };
      })();
      """#
  }

  extension Browser {
    func configurePicker() {
      picker.changed = { [weak self] in self?.paintPicker() }
      picker.picked = { [weak self] in self?.askForPageComment($0) }
      let menu = NSMenu()
      menu.chatAction(NativeStrings.text("Send page and errors to the chat")) { [weak self] in self?.sendPreview() }
      menu.chatAction("Console") { [weak self] in self?.consoleButton?.invoke() }
      sendButton?.menu = menu
    }

    func paintPicker() {
      guard let sendButton, let style = previewStyle else { return }
      let label = NativeStrings.text(picker.active ? "Stop pointing at the page" : "Point at the page")
      sendButton.paint(picker.active ? style.softAccent : .clear, style.corner(6))
      sendButton.contentTintColor = picker.active ? style.accent : sendButton.isEnabled ? style.text : style.muted
      sendButton.setAccessibilityLabel(label)
      sendButton.setAccessibilitySelected(picker.active)
      sendButton.toolTip = label
    }

    /// The place of a page rectangle in the web view.
    func viewRect(_ rect: NSRect) -> NSRect {
      let scale = (page?.pageZoom ?? 1) * (page?.magnification ?? 1)
      let scaled = NSRect(x: rect.minX * scale, y: rect.minY * scale, width: rect.width * scale, height: rect.height * scale)
      return scaled.intersection(page?.bounds ?? scaled)
    }

    func askForPageComment(_ pick: PagePointer.Pick) {
      guard let page, let style = previewStyle, page.window != nil else { return }
      let form = PageCommentForm(style, target: pick.label)
      let controller = NSViewController()
      controller.view = form
      let popover = NSPopover()
      popover.behavior = .transient
      popover.animates = Motion.enabled
      popover.appearance = style.appearance
      popover.contentViewController = controller
      let watcher = PopoverEnd { [weak self] in self?.page?.evaluateJavaScript("globalThis.foxPick?.resume();", in: nil, in: PagePointer.world) }
      popover.delegate = watcher
      form.watcher = watcher
      form.cancel = { [weak popover] in popover?.close() }
      form.add = { [weak self, weak popover] text in
        popover?.close()
        self?.addPageComment(text, pick)
      }
      let place = viewRect(pick.rect)
      popover.show(relativeTo: place.isEmpty ? NSRect(x: 0, y: 0, width: 1, height: 1) : place, of: page, preferredEdge: .maxY)
      form.window?.makeFirstResponder(form.input)
    }

    func addPageComment(_ text: String, _ pick: PagePointer.Pick) {
      guard let page, let url = page.url else { return }
      let record = TerminalMessageContext.Record(page: PreviewConsole.plainAddress(url) ?? "", title: page.title ?? "",
        label: pick.label, comment: text, selector: pick.selector, tag: pick.tag, html: pick.html)
      let configuration = WKSnapshotConfiguration()
      let rect = viewRect(pick.rect).insetBy(dx: -8, dy: -8).intersection(page.bounds)
      if !rect.isEmpty { configuration.rect = rect }
      picker.stop()
      Task { [weak self] in
        let image = try? await page.takeSnapshot(configuration: configuration)
        self?.appendPageComment(record, picture: image.flatMap(Self.png))
      }
    }

    func appendPageComment(_ record: TerminalMessageContext.Record, picture: Data?) {
      guard let workspace = hostWorkspace, let chat = workspace.focused ?? workspace.primary else {
        hostWorkspace?.report(NativeStrings.text("Open a chat beside the page first."))
        return
      }
      var files = [Attachment(name: record.label, terminalContext: record)]
      if let picture { files.append(Attachment(name: NativeStrings.text("Page part") + ".png", bytes: picture)) }
      guard chat.append(files) else { return }
      workspace.changed?()
      workspace.focus(.chat(chat.id))
    }

    static func png(_ image: NSImage) -> Data? {
      image.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:))?.representation(using: .png, properties: [:])
    }
  }

  private final class PopoverEnd: NSObject, NSPopoverDelegate {
    let ended: () -> Void
    init(ended: @escaping () -> Void) { self.ended = ended }
    func popoverDidClose(_ notification: Notification) { ended() }
  }

  final class PageCommentForm: Surface, NSTextFieldDelegate {
    let input = NSTextField()
    var add: ((String) -> Void)?
    var cancel: (() -> Void)?
    fileprivate var watcher: PopoverEnd?
    private(set) var submit: SoftButton?

    init(_ s: Style, target: String) {
      super.init(frame: NSRect(x: 0, y: 0, width: 352, height: 150))
      appearance = s.appearance
      paint(s.panel)
      put(s.softLabel(target, 12, .medium, muted: true), 14, 12, 324, 18)
      input.placeholderString = NativeStrings.text("What should change here?")
      input.setAccessibilityLabel(NativeStrings.text("What should change here?"))
      input.font = s.font(-1)
      input.textColor = s.text
      input.backgroundColor = s.canvas
      input.focusRingType = .none
      input.maximumNumberOfLines = 3
      input.delegate = self
      put(input, 12, 36, 328, 66)
      let stop = SoftButton(NativeStrings.text("Cancel"), .plain, style: s) { [weak self] in self?.cancel?() }
      let submit = SoftButton(NativeStrings.text("Add to chat"), style: s) { [weak self] in self?.commit() }
      submit.isEnabled = false
      self.submit = submit
      let width = submit.intrinsicContentSize.width, side = stop.intrinsicContentSize.width
      put(submit, 340 - width, 110, width, 30)
      put(stop, 334 - width - side, 110, side, 30)
    }
    required init?(coder: NSCoder) { fatalError() }

    private var words: String { input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }
    func controlTextDidChange(_ notification: Notification) { submit?.isEnabled = !words.isEmpty }

    func commit() { if !words.isEmpty { add?(words) } }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
      switch selector {
      case #selector(insertNewline(_:)): commit()
      case #selector(cancelOperation(_:)): cancel?()
      default: return false
      }
      return true
    }
  }
#endif
