#if FOX_STORE
  import AppKit
  import FoxKit

  final class StoreWelcome: Surface {
    let logo = NSImageView()
    let heading, instructions, note: NSTextField
    let method = NSSegmentedControl(
      labels: ["Pairing link", "Address and code"], trackingMode: .selectOne, target: nil,
      action: nil)
    let address = NSTextField()
    let secret = NSSecureTextField()
    let submit, sample, policy: ActionButton
    let recent = NSPopUpButton(frame: .zero, pullsDown: false)
    var destinations = [Destination]()
    var pair: ((URL) -> Void)?
    var resume: ((Destination) -> Void)?

    init() {
      let s = Style(Preferences())
      heading = s.label("Connect to Fox", 12, nil, .semibold)
      instructions = NSTextField(
        wrappingLabelWithString:
          "In Fox, open Settings → Access and select your server. Choose Create pairing link, then paste it here."
      )
      note = NSTextField(wrappingLabelWithString: "")
      submit = s.button("Continue") {}
      sample = s.button("Try a sample project") {}
      policy = s.button("Privacy Policy") { StoreWelcome.privacy() }
      super.init(frame: .zero)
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
      submit.paint(s.accent, 9)
      submit.contentTintColor = s.canvas
      sample.paint(s.panel, 9, s.line)
      policy.contentTintColor = s.muted
      recent.target = self
      recent.action = #selector(reconnect)
      recent.setAccessibilityLabel("Recent servers")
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
            "Use a fresh Fox pairing link or an HTTPS address and code. HTTP works on this Mac only."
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
      method.selectedSegment = 0
      change()
    }

    @objc func reconnect() {
      let i = recent.indexOfSelectedItem - 1
      recent.selectItem(at: 0)
      if destinations.indices.contains(i) { resume?(destinations[i]) }
    }

    @objc func change() {
      address.isHidden = method.selectedSegment == 0
      address.stringValue = ""
      secret.stringValue = ""
      let prompt = address.isHidden ? "Paste pairing link" : "Pairing code"
      secret.placeholderString = prompt
      secret.setAccessibilityLabel(prompt)
      note.stringValue = ""
      needsLayout = true
    }

    override func layout() {
      super.layout()
      let x = floor(bounds.midX - 176)
      var y = floor(bounds.midY - 267)
      put(logo, bounds.midX - 42, y, 84, 84)
      put(heading, x, y + 94, 352, 36)
      put(instructions, x - 22, y + 142, 396, 58)
      put(method, x, y + 202, 352, 30)
      y += 244
      put(address, x, y, 352, 34)
      if !address.isHidden { y += 40 }
      put(secret, x, y, 352, 34)
      put(submit, x, y + 46, 352, 40)
      put(note, x - 34, y + 92, 420, 42)
      put(sample, x, y + 142, 352, 40)
      put(recent, x, y + 197, 352, 30)
      put(policy, x, y + (recent.isHidden ? 197 : 239), 352, 26)
    }
  }
#endif
