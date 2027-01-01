import AppKit
import FoxKit

@MainActor
final class PairingForm {
  let dialog: GeneralDialog
  private let style: Style
  private let send: (String, [String: JSONValue]) async throws -> Void
  private var step: JSONValue = .null
  private var entering = false
  private var shown = false
  private var problem: String?
  private var code = "", address = "", query = ""
  private var matchQuery: String?
  private let hidesDetails: Bool
  private weak var lookupField: PairingField?
  private var computerButtons: [SidebarAction] = []
  private var access: String?
  private var drawn = ""
  private var found: [NearbyComputer] = []
  private var chosen: NearbyComputer?
  private var tasks: [Task<Void, Never>] = []
  /// Adds the computer of a pairing link to the window.
  private let link: ((URL) -> Void)?

  init(_ style: Style, language: String?, link: ((URL) -> Void)? = nil, width: CGFloat = 520,
    hidesDetails: Bool = false, send: @escaping (String, [String: JSONValue]) async throws -> Void
  ) {
    self.style = style
    self.send = send
    self.link = link
    self.hidesDetails = hidesDetails
    dialog = GeneralDialog(style, language: language, width: width)
  }

  func present(on window: NSWindow, closed: @escaping () -> Void) {
    render()
    dialog.present(on: window) { [weak self] in
      self?.tasks.forEach { $0.cancel() }
      closed()
    }
  }

  /// Follows the steps of the pairing and the computers that show a code, while the sheet is open.
  func follow(_ server: any ProjectSettingsHost) {
    tasks.append(Task { [weak self] in
      while !Task.isCancelled {
        if let step = try? await server.projectSettingsRequest("pairing.subscribe", [:])["step"] { self?.update(step) }
        try? await Task.sleep(for: .seconds(1))
      }
    })
    guard let remote = server as? RemoteServer else { return }
    tasks.append(Task { [weak self] in
      do { for try await list in remote.nearbyComputers() { self?.accept(list) } } catch {}
    })
  }

  func accept(_ list: [NearbyComputer]) {
    guard list != found else { return }
    found = list
    if (step["step"]?.string ?? "idle") == "idle", !entering { render() }
  }

  func update(_ next: JSONValue) {
    let stale = ["paired", "failed"].contains(next["step"]?.string) && !shown
    guard next != step, !stale else { return }
    step = next
    problem = nil
    render()
  }

  private func call(_ method: String, _ input: [String: JSONValue] = [:]) {
    shown = true
    Task { [weak self] in
      do { try await self?.send(method, input) } catch {
        self?.problem = settingsRefusal(error)
        self?.render()
      }
    }
  }

  func render() {
    let focused = (dialog.panel.firstResponder as? SidebarAction)?.identifier
    let selection = lookupField?.currentEditor().flatMap { $0 as? NSTextView }?.selectedRange()
    let name = step["step"]?.string ?? "idle"
    let mark = name + String(entering) + (problem ?? "") + "\(step)" + (entering ? "" : "\(found)") + (matchQuery ?? "")
    guard mark != drawn else { return }
    drawn = mark
    dialog.clear()
    computerButtons.removeAll()
    switch name {
    case "paired": dialog.icon("checkmark", .green)
    case "failed": dialog.icon("exclamationmark.triangle", .orange)
    default: dialog.icon("desktopcomputer", .blue)
    }
    switch name {
    case "code":
      dialog.note("Enter this code on the other computer", heading: true)
      dialog.note("There, choose Add a computer. The code works once, for five minutes.")
      let value = style.label(Self.grouped(step["code"]?.string ?? ""), 7, style.text, .semibold)
      value.font = .monospacedSystemFont(ofSize: 24, weight: .semibold)
      value.alignment = .center
      value.paint(style.text.withAlphaComponent(0.06), style.corner(9))
      value.isSelectable = true
      dialog.add(value, height: 40)
      if !hidesDetails {
        let addresses = dialog.note((step["addresses"]?.elements.compactMap(\.string) ?? []).joined(separator: ", "))
        addresses.alignment = .center
        addresses.isSelectable = true
      }
      cancelButton()
    case "confirm": confirmation()
    case "paired":
      dialog.note("Paired", heading: true)
      dialog.note("The two computers now know each other.")
      dialog.button("Done", primary: true, footer: true) { [weak self] in self?.dialog.close() }.keyEquivalent = "\r"
    case "failed":
      dialog.note("Not paired", heading: true)
      dialog.note(Self.failure(step))
      cancelButton()
      dialog.button("Try again", primary: true, footer: true) { [weak self] in
        self?.entering = false
        self?.chosen = nil
        self?.call("pairing.cancel")
      }.keyEquivalent = "\r"
    default: if entering { entry() } else { start() }
    }
    if let problem, name != "idle" || entering { dialog.note(problem).textColor = style.red }
    dialog.layout()
    if let focused, let button = computerButtons.first(where: { $0.identifier == focused }) {
      dialog.panel.makeFirstResponder(button)
    } else if name == "idle", !entering, let lookupField {
      dialog.panel.makeFirstResponder(lookupField)
      if let selection, let editor = lookupField.currentEditor() as? NSTextView {
        editor.setSelectedRange(selection)
      }
    }
  }

  private func cancelButton() {
    dialog.button("Cancel", footer: true) { [weak self] in self?.dialog.close() }.keyEquivalent = "\u{1b}"
  }

  private func start() {
    dialog.note("Add a computer", heading: true)
    let input = field("Name, address or code", query)
    lookupField = input
    if let problem { dialog.note(problem) }
    let choices = matchQuery.map { matchingComputers($0) } ?? found
    for (index, computer) in choices.enumerated() {
      let name = hidesDetails ? dialog.text("Computer") + " " + String(index + 1) : computer.computer.label
      let address = hidesDetails ? nil : computer.address
      let row = SidebarAction(name, "desktopcomputer", style) { [weak self] in
        self?.chosen = computer
        self?.enter()
      }
      row.label.textColor = style.text
      row.icon.contentTintColor = style.overlayMuted
      row.trailingInset = 8
      row.handlesFirstClick = true
      row.includesInKeyLoop = true
      row.identifier = NSUserInterfaceItemIdentifier(computer.computer.environmentId + "|" + computer.address)
      computerButtons.append(row)
      row.setChromeFocus(style.accent)
      if let address {
        row.labelVerticalOffset = -8
        let detail = style.label(address, -3, style.overlayMuted)
        detail.setAccessibilityElement(false)
        row.put(detail, SidebarAction.labelX, 20, dialog.contentWidth - SidebarAction.labelX - 8, 17)
      }
      let words = [name, address].compactMap { $0 }.joined(separator: ", ")
      row.setAccessibilityLabel(words)
      row.toolTip = words
      row.label.setAccessibilityElement(false)
      dialog.add(row, height: 38)
    }
    if found.isEmpty {
      dialog.note("On the other computer, choose Add a computer, then Show a code. It appears here.")
      dialog.note("If macOS asks whether Fox can find devices on your local network, choose Allow.")
    }
    dialog.button("It is not here") { [weak self] in
      self?.chosen = nil
      self?.enter()
    }
    cancelButton()
    dialog.button("Show a code", footer: true) { [weak self] in self?.call("pairing.showCode") }
    let next = dialog.button("Next", primary: true, footer: true) { [weak self] in self?.lookUp() }
    next.keyEquivalent = "\r"
    next.isEnabled = query.contains { !$0.isWhitespace }
    input.changed = { [weak self, weak next] typed in
      guard let self else { return }
      guard query != typed else { return }
      code = ""
      query = typed
      next?.isEnabled = typed.contains { !$0.isWhitespace }
      if matchQuery != nil || problem != nil {
        matchQuery = nil
        problem = nil
        render()
      }
    }
  }

  private func lookUp() {
    let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return }
    let addressLike = !text.contains(where: \.isWhitespace) && (text.contains(".") || text.contains(":"))
    let compact = text.uppercased().filter { !$0.isWhitespace && $0 != "-" }
    let codeLike = compact.count == 12 && compact.allSatisfy { "23456789ABCDEFGHJKLMNPQRSTUVWXYZ".contains($0) }
    let matches = matchingComputers(text, exactOnly: codeLike || addressLike)
    code = ""
    if matches.count == 1 {
      chosen = matches.first
      enter()
    } else if matches.count > 1 {
      matchQuery = text
      problem = "Choose a computer."
      render()
    } else if codeLike {
      code = text
      chosen = nil
      if found.isEmpty { enter() } else {
        matchQuery = nil
        problem = "Choose a computer."
        render()
      }
    } else if addressLike {
      address = text
      chosen = nil
      enter()
    } else {
      matchQuery = nil
      problem = "No computer found."
      render()
    }
  }

  private func matchingComputers(_ text: String, exactOnly: Bool = false) -> [NearbyComputer] {
    let exact = found.filter {
      $0.computer.label.localizedCaseInsensitiveCompare(text) == .orderedSame
        || $0.address.localizedCaseInsensitiveCompare(text) == .orderedSame
    }
    return exact.isEmpty && !exactOnly
      ? found.filter { $0.computer.label.localizedCaseInsensitiveContains(text) } : exact
  }

  private func enter() {
    entering = true
    problem = nil
    render()
  }

  private static func pairingLink(_ text: String) -> URL? {
    guard text.utf8.count < 16_384, let url = URL(string: text), url.fragment?.contains("token=") == true,
      (try? Destination.origin(url)) != nil else { return nil }
    return url
  }

  private func field(_ label: String, _ value: String, _ hint: String? = nil,
    _ change: ((String) -> Void)? = nil
  ) -> PairingField {
    let field = PairingField(string: value)
    field.isEditable = true
    field.isSelectable = true
    field.cell?.isScrollable = true
    field.cell?.usesSingleLineMode = true
    field.placeholderString = hint
    field.delegate = field
    field.changed = change
    dialog.note(label)
    dialog.well(field, label: label)
    return field
  }

  private func entry() {
    if let chosen {
      let name = hidesDetails ? dialog.text("Computer") : chosen.computer.label
      dialog.note(NativeStrings.format("Enter the code that %@ shows", name), heading: true)
    } else {
      dialog.note("Enter the address and the code", heading: true)
      dialog.note(link == nil ? "The other computer shows both after Show a code."
        : "The other computer shows both after Show a code. You can also paste a pairing link; it needs no code.")
      if link != nil {
        dialog.note("Only add a computer you trust. It receives your messages, selected file contents and terminal input, and commands run on it.")
      }
    }
    let place = chosen == nil ? field(link == nil ? "Address" : "Address or pairing link", address, "192.168.1.20") {
      [weak self] in self?.address = $0
    } : nil
    let word = field("Code", code, "ABCD-EFGH") { [weak self] in self?.code = $0 }
    dialog.button("Back", footer: true) { [weak self] in
      self?.entering = false
      self?.chosen = nil
      self?.matchQuery = nil
      self?.address = ""
      self?.code = ""
      self?.problem = nil
      self?.render()
    }.keyEquivalent = "\u{1b}"
    let first = place ?? word
    dialog.button("Next", primary: true, footer: true) { [weak self] in
      guard let self else { return }
      let word = code.filter { $0.isLetter || $0.isNumber }
      let place = chosen?.address ?? address.trimmingCharacters(in: .whitespacesAndNewlines)
      if chosen == nil, let link, let url = Self.pairingLink(place) {
        dialog.close()
        link(url)
        return
      }
      guard !word.isEmpty, !place.isEmpty else {
        problem = chosen == nil ? "Enter the code and the address that the other computer shows." : "Enter the code that the other computer shows."
        render()
        return
      }
      call("pairing.join", ["code": .string(word), "address": .string(place)])
    }.keyEquivalent = "\r"
    dialog.panel.makeFirstResponder(first)
  }

  private func confirmation() {
    let other = (hidesDetails ? nil : step["other"]?["label"]?.string) ?? dialog.text("Computer")
    dialog.note(NativeStrings.format("Pair with %@?", other), heading: true)
    dialog.note("Both computers must show the same number.")
    let digits = style.label(step["digits"]?.string ?? "", 7, style.text, .semibold)
    digits.font = .monospacedSystemFont(ofSize: 32, weight: .semibold)
    digits.alignment = .center
    digits.paint(style.text.withAlphaComponent(0.06), style.corner(9))
    dialog.add(digits, height: 40)
    if step["replaces"]?.bool == true { dialog.note("It replaces the computer with this name that you paired before.") }
    let choices = [("Memory only", "memory"), ("Memory and workers", "workers"), ("Full access", "full-access")]
    let current = access ?? step["asked"]?.string ?? "workers"
    dialog.note("What the computers may do on each other")
    let picker = Choice("What the computers may do on each other", choices.map(\.0),
      choices.first { $0.1 == current }?.0 ?? choices[1].0) { [weak self] title in
      self?.access = choices.first { $0.0 == title }?.1
    }
    let waiting = step["confirmed"]?.bool == true
    picker.isEnabled = !waiting
    picker.useSettingsStyle(style)
    let row = Surface()
    row.put(picker, 0, 0, dialog.contentWidth, 28)
    dialog.add(row, height: 28)
    if waiting { dialog.note(NativeStrings.format("Waiting for %@.", other)) }
    cancelButton()
    let pair = dialog.button("Codes match", primary: true, footer: true) { [weak self] in
      guard let self else { return }
      call("pairing.confirm", ["access": .string(access ?? current)])
    }
    pair.isEnabled = !waiting && !(step["showedCode"]?.bool == true && step["asked"]?.string == nil)
  }

  static func grouped(_ code: String) -> String {
    stride(from: 0, to: code.count, by: 4).map { String(code.dropFirst($0).prefix(4)) }.joined(separator: "-")
  }

  static func failure(_ step: JSONValue) -> String {
    switch step["reason"]?.string {
    case "wrong_code":
      switch step["triesLeft"]?.number.map({ Int($0) }) {
      case nil: "The code is wrong."
      case 1: "The code is wrong. One try left."
      case let left?: NativeStrings.format("The code is wrong. %@ tries left.", String(left))
      }
    case "code_ended": "The code no longer works. Show a new one."
    case "no_code": "That computer shows no code. Choose Show a code there first."
    case "address": "Enter the address that the other computer shows."
    case "unreachable": "The other computer does not answer. Both must be on the same Wi-Fi or Tailscale. On a Mac, allow Fox under Local Network. Guest Wi-Fi can block this."
    case "local_network": "macOS seems to block Fox from your local network. Allow Fox in System Settings, Privacy & Security, Local Network."
    case "declined": "The other computer said no."
    case "self": "That is this computer."
    case "needs_update": NativeStrings.format("Update Fox on %@, then pair again.", step["older"]?.string ?? NativeStrings.text("this computer"))
    case "busy": "Another pairing is under way here."
    default: "Pairing did not work. Check the connection and try again."
    }
  }
}

private final class PairingField: NSTextField, NSTextFieldDelegate {
  var changed: ((String) -> Void)?
  func controlTextDidChange(_ notification: Notification) { changed?(stringValue) }
}
