#if FOX_STORE
  import AppKit
  import FoxKit

  private final class StoreNote: NSTextField {
    override var stringValue: String { didSet { superview?.needsLayout = true } }
  }

  /// The first two pages of the first start: a welcome, then the computer to connect.
  final class StoreWelcome: Surface {
    private typealias M = FirstRunMeasures
    enum Page { case welcome, connect }

    private let s: Style
    var style: Style { s }
    private let fox, tile: SoftPicture
    private let card: Surface
    let dots = Surface()
    let heading, instructions, note: NSTextField
    private var waitsForKeychain = false
    let method = NSSegmentedControl(
      labels: ["Pairing link", "Address and code"].map { NativeStrings.text($0) }, trackingMode: .selectOne, target: nil,
      action: nil)
    let address = LiteralTextField()
    let secret = NSSecureTextField()
    #if FOX_STORE_ENGINE
      var useThisMac: (() -> Void)?
    var offersPermissionChoice = true
    let askFirst: NSButton
    private let permissionNote: NSTextField
      private(set) var problem = ""
      let other: SoftButton
    #endif
    let start, submit, sample, policy, again, cancel: SoftButton
    let back: SoftBackButton
    private(set) var page = Page.welcome
    private(set) var reconnecting = false
    private var waiting = ""
    private var hint = ""
    let recent = NSPopUpButton(frame: .zero, pullsDown: false)
    var destinations = [Destination]()
    var pair: ((URL) -> Void)?
    var resume: ((Destination) -> Void)?

    init(_ s: Style = Style(Preferences())) {
      func text(_ source: String) -> String { NativeStrings.text(source) }
      self.s = s
      fox = .fox(M.fox, style: s)
      tile = .tile("desktopcomputer", .indigo, style: s)
      card = Surface()
      card.paint(s.softFill, s.corner(SoftCard.corner))
      heading = s.softLabel("", M.title, .bold)
      instructions = s.softLabel("", M.line, muted: true, wraps: true)
      note = StoreNote(wrappingLabelWithString: "")
      note.font = s.soft(12)
      note.textColor = s.muted
      note.isSelectable = false
      start = SoftButton(text("Connect your computer"), .primary, style: s, arrow: true, height: SoftButton.large) {}
      #if FOX_STORE_ENGINE
        askFirst = NSButton(checkboxWithTitle: text("Ask first"), target: nil, action: nil)
      permissionNote = s.softLabel(text("Agents can change files and run commands in the folders you share with Fox without asking."), 12, muted: true, wraps: true)
      start.title = text("Use Fox on this Mac")
        other = SoftButton(text("Connect to another computer"), style: s) {}
      #endif
      submit = SoftButton(text("Connect"), .primary, style: s, arrow: true) {}
      sample = SoftButton(text("Try a sample project"), .plain, style: s) {}
      again = SoftButton(text("Try again"), style: s, height: 24) {}
      cancel = SoftButton(text("Cancel"), style: s) {}
      policy = SoftButton(text("Privacy Policy"), .plain, style: s, height: 24) { StoreWelcome.privacy(s) }
      back = SoftBackButton(s, label: text("Back")) {}
      super.init(frame: .zero)
      appearance = s.appearance
      paint(s.canvas)
      for label in [heading, instructions, note] { label.alignment = .center }
      method.selectedSegment = 0
      method.target = self
      method.action = #selector(change)
      address.placeholderString = "https://server.example.com"
      address.setAccessibilityLabel(text("Server address"))
      for field in [address, secret] { field.controlSize = .large }
      secret.target = submit
      secret.action = #selector(ActionButton.invoke)
      note.maximumNumberOfLines = 3
      note.cell?.truncatesLastVisibleLine = true
      recent.target = self
      recent.action = #selector(reconnect)
      recent.setAccessibilityLabel(text("Recent servers"))
      for view in [fox, tile, card, heading, instructions, method, address, secret, back, start, submit, sample, note, again,
        cancel, recent, policy, dots] as [NSView] { addSubview(view) }
      again.isHidden = true
      #if FOX_STORE_ENGINE
        for view in [other, askFirst, permissionNote] { addSubview(view) }
        start.run = { [weak self] in self?.useThisMac?() }
        other.run = { [weak self] in self?.show(.connect) }
      #else
        start.run = { [weak self] in self?.show(.connect) }
      #endif
      back.run = { [weak self] in self?.show(.welcome) }
      submit.run = { [weak self] in
        guard let self else { return }
        do {
          let input = secret.stringValue
          let url =
            try method.selectedSegment == 0
            ? storeLink(input) : storeLink(address.stringValue, code: input)
          secret.stringValue = ""
          pair?(url)
        } catch {
          note.stringValue =
            text("Check your link or code. Use HTTPS except for local or private addresses.")
          needsLayout = true
        }
      }
      change()
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ page: Page) {
      self.page = page
      needsLayout = true
      layoutSubtreeIfNeeded()
      guard window?.isKeyWindow == true else { return }
      window?.makeFirstResponder(page == .welcome ? start : address.isHidden ? secret : address)
    }

    static func privacy(_ style: Style) {
      guard let window = NSApp.keyWindow,
        let url = Bundle.main.url(forResource: "privacy-page", withExtension: "txt"),
        let policy = try? String(contentsOf: url, encoding: .utf8)
      else { return }
      privacy(style, text: policy, on: window)
    }

    static func privacy(_ style: Style, text policy: String, on window: NSWindow) {
      let dialog = GeneralDialog(style)
      dialog.note("Privacy Policy", heading: true)
      let scroll = NSTextView.scrollableTextView()
      scroll.drawsBackground = false
      if let text = scroll.documentView as? NSTextView {
        text.isEditable = false
        text.drawsBackground = false
        text.font = style.soft(14)
        text.textColor = style.text
        text.textContainerInset = NSSize(width: 0, height: 8)
        text.string = policy
      }
      dialog.add(scroll, height: 320)
      dialog.button("Done", primary: true, footer: true) { [weak dialog] in dialog?.close() }
      dialog.present(on: window)
    }

    func reset(_ list: [Destination]) {
      destinations = list
      recent.removeAllItems()
      recent.addItem(withTitle: NativeStrings.text("Recent servers"))
      for item in list { recent.addItem(withTitle: item.base.absoluteString) }
      reconnecting = false
      page = list.isEmpty ? .welcome : .connect
      again.isHidden = true
      method.selectedSegment = 0
      change()
    }

    #if FOX_STORE_ENGINE
      func showStarting() {
        problem = ""
        reconnecting = true
        waiting = NativeStrings.text("Starting Fox…")
        needsLayout = true
      }

      func showLocalProblem(_ reason: String) {
        problem = reason
        reconnecting = false
        page = .welcome
        needsLayout = true
      }
    #endif

    func showReconnecting(_ destination: Destination) {
      reconnecting = true
      waiting = NativeStrings.text("Connecting to %@…").replacingOccurrences(of: "%@", with: destination.name)
      needsLayout = true
    }

    func showKeychainWait(_ waits: Bool, _ destination: Destination?) {
      let asks = NativeStrings.text(keychainAsks), text = asks + " " + NativeStrings.text(keychainAdvice)
      if reconnecting, let destination {
        if waits { waiting = asks } else { showReconnecting(destination) }
        needsLayout = true
      } else if waits {
        note.stringValue = text
      } else if note.stringValue == text {
        note.stringValue = "Connecting…"
      }
      waitsForKeychain = waits
      needsLayout = true
    }

    func showUnreachable(_ destination: Destination, _ reason: String) {
      reconnecting = false
      page = .connect
      note.stringValue = reason
      note.toolTip = reason
      again.isHidden = false
      again.run = { [weak self] in self?.resume?(destination) }
      needsLayout = true
    }

    @objc func reconnect() {
      let i = recent.indexOfSelectedItem - 1
      recent.selectItem(at: 0)
      if destinations.indices.contains(i) { resume?(destinations[i]) }
    }

    @objc func change() {
      address.isHidden = method.selectedSegment == 0
      hint = address.isHidden
        ? NativeStrings.text("In Fox on your computer, open Settings, then Connections and Sharing & access. Choose Create link and paste it here.")
        : NativeStrings.text("Enter the address of your computer and the one-time code from Settings, Connections, Sharing & access.")
      address.stringValue = ""
      secret.stringValue = ""
      let prompt = NativeStrings.text(address.isHidden ? "Paste pairing link" : "Pairing code")
      secret.placeholderString = prompt
      secret.setAccessibilityLabel(prompt)
      note.stringValue = ""
      needsLayout = true
    }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      window?.tintTitleBar(s.canvas)
    }
    override func layout() {
      super.layout()
      let welcoming = page == .welcome && !reconnecting, connecting = page == .connect && !reconnecting
      for view in [fox, start, sample] { view.isHidden = !welcoming }
      #if FOX_STORE_ENGINE
        other.isHidden = !welcoming
        askFirst.isHidden = !welcoming || !offersPermissionChoice
        permissionNote.isHidden = askFirst.isHidden
      #endif
      for view in [tile, card, method, secret, submit, back, note] { view.isHidden = !connecting }
      address.isHidden = !connecting || method.selectedSegment == 0
      recent.isHidden = !connecting || destinations.isEmpty
      cancel.isHidden = !reconnecting
      instructions.isHidden = reconnecting && !waitsForKeychain
      policy.isHidden = reconnecting
      fox.isHidden = connecting
      if !connecting { again.isHidden = true }

      let width = min(M.width, bounds.width - M.sideRoom), x = floor(bounds.midX - width / 2)
      func middle(_ view: NSView, _ y: CGFloat) {
        let size = view.intrinsicContentSize
        put(view, floor(bounds.midX - size.width / 2), y, size.width, size.height)
      }
      func tall(_ label: NSTextField, _ width: CGFloat) -> CGFloat {
        ceil(label.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height)
      }
      heading.stringValue = reconnecting ? waiting : NativeStrings.text(welcoming ? "Welcome to Fox-App" : "Connect your computer")
      heading.font = s.soft(welcoming ? M.largeTitle : reconnecting && waitsForKeychain ? 15 : M.title, .bold)
      let title = ceil(heading.intrinsicContentSize.height)
      let dotsWidth = 4 * M.dot + 3 * M.dotGap
      put(dots, floor(bounds.midX - dotsWidth / 2), bounds.height - 26, dotsWidth, M.dot)
      dots.isHidden = reconnecting
      func placePolicy(_ y: CGFloat) {
        middle(policy, y)
        if dots.frame.intersects(policy.frame) {
          put(dots, policy.frame.minX - dotsWidth - 12, dots.frame.minY, dotsWidth, M.dot)
        }
      }
      dots.subviews.forEach { $0.removeFromSuperview() }
      for index in 0..<4 {
        let dot = Surface()
        dot.paint(s.text.withAlphaComponent(index == (welcoming ? 0 : 1) ? 0.8 : 0.2), s.corner(M.dot / 2))
        dots.put(dot, CGFloat(index) * (M.dot + M.dotGap), 0, M.dot, M.dot)
      }

      if reconnecting {
        instructions.stringValue = waitsForKeychain ? NativeStrings.text(keychainAdvice) : ""
        let words = waitsForKeychain ? M.underTitle + tall(instructions, width - 80) : 0
        var y = floor(bounds.midY - (M.fox + M.underFox + title + words + M.aboveButtons + 30) / 2)
        middle(fox, y)
        y += M.fox + M.underFox
        put(heading, 12, y, bounds.width - 24, title)
        if words > 0 { put(instructions, x + 40, y + title + M.underTitle, width - 80, words - M.underTitle) }
        middle(cancel, y + title + words + M.aboveButtons)
        return
      }
      if welcoming {
        instructions.stringValue = NativeStrings.text("Your coding agents, in one window. They work on your own computer.")
        #if FOX_STORE_ENGINE
          let checkbox = askFirst.intrinsicContentSize
          let noteWidth = max(120, width - checkbox.width - 12)
          let permissionHeight = permissionNote.isHidden ? 0 : max(checkbox.height, tall(permissionNote, noteWidth)) + 12
          let more: CGFloat = 40 + permissionHeight
          if !problem.isEmpty { instructions.stringValue = problem }
        #else
          let more: CGFloat = 0
        #endif
        let words = tall(instructions, width - 80)
        var y = floor(bounds.midY - (M.fox + M.underFox + title + M.underTitle + words + M.aboveButtons + 36 + 78 + more) / 2)
        middle(fox, y)
        y += M.fox + M.underFox
        put(heading, x, y, width, title)
        y += title + M.underTitle
        put(instructions, x + 40, y, width - 80, words)
        y += words + M.aboveButtons
        middle(start, y)
        #if FOX_STORE_ENGINE
          if permissionHeight > 0 {
            let top = y + 36 + M.underButtons
            put(permissionNote, x, top, noteWidth, permissionHeight - 12)
            put(askFirst, x + noteWidth + 12, top, checkbox.width, checkbox.height)
          }
          middle(other, y + 36 + M.underButtons + permissionHeight)
        #endif
        middle(sample, y + 36 + M.underButtons + more)
        placePolicy(y + 36 + M.underButtons + 34 + more)
        return
      }
      instructions.stringValue = hint
      let words = tall(instructions, width)
      let field = min(34, ceil(secret.intrinsicContentSize.height))
      let inside = 16 + 28 + 14 + field + (address.isHidden ? 0 : field + 10) + 16
      let asks = !again.isHidden
      let said = note.stringValue.isEmpty ? 0 : min(50, tall(note, width))
      let foot = 14 + said + (asks ? 32 : 0) + (recent.isHidden ? 0 : 38) + 28
      var y = max(20, floor(bounds.midY - (72 + M.underPicture + title + M.underTitle + words + M.aboveCard + inside
        + M.aboveButtons + 30 + foot) / 2))
      middle(tile, y)
      y += 72 + M.underPicture
      put(heading, x, y, width, title)
      y += title + M.underTitle
      put(instructions, x, y, width, words)
      y += words + M.aboveCard
      put(card, x, y, width, inside)
      var line = y + 16
      let wide = min(width - 32, method.intrinsicContentSize.width)
      put(method, floor(bounds.midX - wide / 2), line, wide, 28)
      line += 42
      if !address.isHidden {
        put(address, x + 16, line, width - 32, field)
        line += field + 10
      }
      put(secret, x + 16, line, width - 32, field)
      y += inside + M.aboveButtons
      let next = submit.intrinsicContentSize.width
      let left = floor(bounds.midX - (30 + 10 + next) / 2)
      put(back, left, y, 30, 30)
      put(submit, left + 40, y, next, 30)
      y += 30 + 14
      put(note, x, y, width, said)
      y += said + 8
      if asks {
        middle(again, y)
        y += 32
      }
      if !recent.isHidden {
        put(recent, floor(bounds.midX - 130), y, 260, 28)
        y += 34
      }
      placePolicy(y)
    }
  }
#endif
