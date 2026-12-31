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
  private var code = "", address = ""
  private var access: String?
  private var drawn = ""
  private var found: [NearbyComputer] = []
  private var chosen: NearbyComputer?
  private var tasks: [Task<Void, Never>] = []
  /// Adds the computer of a pairing link to the window.
  private let link: ((URL) -> Void)?

  init(_ style: Style, language: String?, link: ((URL) -> Void)? = nil,
    send: @escaping (String, [String: JSONValue]) async throws -> Void
  ) {
    self.style = style
    self.send = send
    self.link = link
    dialog = GeneralDialog(style, language: language)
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
        self?.problem = "Pairing did not work. Check the connection and try again."
        self?.render()
      }
    }
  }

  func render() {
    let name = step["step"]?.string ?? "idle"
    let mark = name + String(entering) + (problem ?? "") + "\(step)" + (entering ? "" : "\(found)")
    guard mark != drawn else { return }
    drawn = mark
    dialog.clear()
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
      let addresses = dialog.note((step["addresses"]?.elements.compactMap(\.string) ?? []).joined(separator: ", "))
      addresses.alignment = .center
      addresses.isSelectable = true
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
    if let problem { dialog.note(problem).textColor = style.red }
    dialog.layout()
  }

  private func cancelButton() {
    dialog.button("Cancel", footer: true) { [weak self] in self?.dialog.close() }.keyEquivalent = "\u{1b}"
  }

  private func start() {
    dialog.note("Add a computer", heading: true)
    dialog.note("On the other computer, choose Add a computer, then Show a code. It appears here.")
    for computer in found {
      let row = SoftButton(computer.computer.label, .second, style: style, height: 44) { [weak self] in
        self?.chosen = computer
        self?.enter()
      }
      row.lineBreakMode = .byTruncatingTail
      row.toolTip = computer.address
      dialog.add(row, height: 44)
    }
    if found.isEmpty {
      dialog.note("Looking for a computer that shows a code…")
      dialog.note("If macOS asks whether Fox can find devices on your local network, choose Allow.")
    }
    cancelButton()
    dialog.button("It is not here", footer: true) { [weak self] in
      self?.chosen = nil
      self?.enter()
    }
    dialog.button("Show a code", primary: found.isEmpty, footer: true) { [weak self] in self?.call("pairing.showCode") }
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

  private func entry() {
    if let chosen {
      dialog.note(NativeStrings.format("Enter the code that %@ shows", chosen.computer.label), heading: true)
    } else {
      dialog.note("Enter the address and the code", heading: true)
      dialog.note(link == nil ? "The other computer shows both after Show a code."
        : "The other computer shows both after Show a code. You can also paste a pairing link; it needs no code.")
      if link != nil {
        dialog.note("Only add a computer you trust. It receives your messages, selected file contents and terminal input, and commands run on it.")
      }
    }
    func field(_ label: String, _ value: String, _ hint: String, _ change: @escaping (String) -> Void) -> PairingField {
      let field = PairingField(string: value)
      field.cell = ProjectNameCell(textCell: value)
      field.isEditable = true
      field.isSelectable = true
      field.isBezeled = false
      field.drawsBackground = false
      field.cell?.isScrollable = true
      field.cell?.usesSingleLineMode = true
      field.placeholderString = hint
      field.font = style.font(0)
      field.textColor = style.text
      field.paint(style.text.withAlphaComponent(0.08), style.corner(9))
      field.setAccessibilityLabel(dialog.text(label))
      field.delegate = field
      field.changed = change
      dialog.note(label)
      dialog.add(field, height: 30)
      return field
    }
    let place = chosen == nil ? field(link == nil ? "Address" : "Address or pairing link", address, "192.168.1.20") {
      [weak self] in self?.address = $0
    } : nil
    let word = field("Code", code, "ABCD-EFGH") { [weak self] in self?.code = $0 }
    dialog.button("Back", footer: true) { [weak self] in
      self?.entering = false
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
    let other = step["other"]?["label"]?.string ?? "the other computer"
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
