#if FOX_STORE
  import AppKit
  import FoxKit

  final class StoreWelcome: Surface {
    let logo = NSImageView()
    private let canvas: NSColor
    let heading, instructions, note: NSTextField
    private lazy var headingSize = heading.font?.pointSize ?? 15
    let method = NSSegmentedControl(
      labels: ["Pairing link", "Address and code"], trackingMode: .selectOne, target: nil,
      action: nil)
    let address = LiteralTextField()
    let secret = NSSecureTextField()
    let submit, sample, policy, again, cancel: ActionButton
    private(set) var reconnecting = false
    let recent = NSPopUpButton(frame: .zero, pullsDown: false)
    var destinations = [Destination]()
    var pair: ((URL) -> Void)?
    var resume: ((Destination) -> Void)?

    init(_ s: Style = Style(Preferences())) {
      canvas = s.canvas
      heading = s.label("Welcome to Fox-App", 12, nil, .semibold)
      instructions = NSTextField(wrappingLabelWithString: "")
      note = NSTextField(wrappingLabelWithString: "")
      submit = s.button("Continue") {}
      sample = s.button("Try a sample project") {}
      again = s.button("Try again") {}
      cancel = s.button("Cancel") {}
      policy = s.button("Privacy Policy") { StoreWelcome.privacy() }
      super.init(frame: .zero)
      appearance = s.appearance
      paint(s.canvas)
      logo.image = NSApp.applicationIconImage
      heading.alignment = .center
      for label in [instructions, note] {
        label.alignment = .center
        label.font = s.font(-1)
        label.textColor = s.muted
      }
      method.selectedSegment = 0
      method.target = self
      method.action = #selector(change)
      address.placeholderString = "https://server.example.com"
      address.setAccessibilityLabel("Server address")
      for field in [address, secret] { field.controlSize = .large }
      secret.target = submit
      secret.action = #selector(ActionButton.invoke)
      submit.paint(s.accent, s.corner(9))
      submit.contentTintColor = s.canvas
      sample.paint(s.panel, s.corner(9), s.line)
      policy.contentTintColor = s.muted
      again.paint(s.panel, s.corner(9), s.line)
      cancel.paint(s.panel, s.corner(9), s.line)
      cancel.isHidden = true
      note.maximumNumberOfLines = 3
      note.cell?.truncatesLastVisibleLine = true
      again.isHidden = true
      recent.target = self
      recent.action = #selector(reconnect)
      recent.setAccessibilityLabel("Recent servers")
      recent.isHidden = true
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
            "Check your link or code. Use HTTPS except for local or private addresses."
        }
      }
      change()
    }

    required init?(coder: NSCoder) { fatalError() }
    static func privacy() {
      guard let window = NSApp.keyWindow,
        let url = Bundle.main.url(forResource: "privacy-page", withExtension: "txt"),
        let policy = try? String(contentsOf: url, encoding: .utf8)
      else { return }
      let alert = NSAlert()
      alert.messageText = "Privacy Policy"
      let scroll = NSTextView.scrollableTextView()
      scroll.frame = NSRect(x: 0, y: 0, width: 420, height: 320)
      if let text = scroll.documentView as? NSTextView {
        text.isEditable = false
        text.font = .systemFont(ofSize: 14)
        text.textContainerInset = NSSize(width: 8, height: 8)
        text.string = policy
      }
      alert.accessoryView = scroll
      alert.addButton(withTitle: "Done")
      alert.beginSheetModal(for: window)
    }

    func reset(_ list: [Destination]) {
      destinations = list
      recent.removeAllItems()
      recent.addItem(withTitle: "Recent servers")
      for item in list { recent.addItem(withTitle: item.base.absoluteString) }
      recent.isHidden = list.isEmpty
      reconnecting = false
      heading.stringValue = "Welcome to Fox-App"
      again.isHidden = true
      method.selectedSegment = 0
      change()
    }

    func showReconnecting(_ destination: Destination) {
      reconnecting = true
      heading.stringValue = "Connecting to \(destination.name)…"
      needsLayout = true
    }

    func showKeychainWait(_ waits: Bool, _ destination: Destination?) {
      let text = NativeStrings.text("macOS asks for permission to open your keychain.")
      if reconnecting, let destination {
        if waits { heading.stringValue = text } else { showReconnecting(destination) }
      } else if waits {
        note.stringValue = text
      } else if note.stringValue == text {
        note.stringValue = "Connecting…"
      }
      let size = headingSize
      heading.font = heading.font.flatMap { NSFont(descriptor: $0.fontDescriptor, size: waits && reconnecting ? 15 : size) }
      needsLayout = true
    }

    func showUnreachable(_ destination: Destination, _ reason: String) {
      reconnecting = false
      heading.stringValue = "Welcome to Fox-App"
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
      instructions.stringValue = address.isHidden
        ? "In Fox, open Settings → Sharing & access and select your server. Choose Create pairing link, then paste it here."
        : "Enter your Fox server address and the one-time code from Settings → Sharing & access on that server."
      address.stringValue = ""
      secret.stringValue = ""
      let prompt = address.isHidden ? "Paste pairing link" : "Pairing code"
      secret.placeholderString = prompt
      secret.setAccessibilityLabel(prompt)
      note.stringValue = ""
      needsLayout = true
    }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      window?.tintTitleBar(canvas)
    }
    override func layout() {
      super.layout()
      let x = floor(bounds.midX - 176)
      var y = floor(bounds.midY - 267)
      put(logo, bounds.midX - 42, y, 84, 84)
      put(heading, x, y + 94, 352, 36)
      for view in [instructions, method, secret, submit, note, sample, policy] { view.isHidden = reconnecting }
      address.isHidden = reconnecting || method.selectedSegment == 0
      recent.isHidden = reconnecting || destinations.isEmpty
      cancel.isHidden = !reconnecting
      if reconnecting {
        put(cancel, floor(bounds.midX - 50), bounds.midY + 60, 100, 32)
        heading.frame = NSRect(x: 12, y: bounds.midY + 10, width: bounds.width - 24, height: 36)
        logo.frame.origin.y = bounds.midY - 84
        return
      }
      put(instructions, x - 22, y + 142, 396, 58)
      put(method, x, y + 202, 352, 30)
      y += 244
      let fieldHeight = min(34, ceil(secret.intrinsicContentSize.height))
      let fieldInset = floor((34 - fieldHeight) / 2)
      put(address, x, y + fieldInset, 352, fieldHeight)
      if !address.isHidden { y += 40 }
      put(secret, x, y + fieldInset, 352, fieldHeight)
      put(submit, x, y + 46, 352, 40)
      let waits = !again.isHidden
      put(note, x - 34, y + 92, waits ? 326 : 420, waits ? 54 : 42)
      put(again, x + 302, y + 94, 84, 30)
      if waits { y += 12 }
      put(sample, x, y + 142, 352, 40)
      put(recent, x, y + 197, 352, 30)
      put(policy, x, y + (recent.isHidden ? 197 : 239), 352, 26)
    }
  }
#endif
