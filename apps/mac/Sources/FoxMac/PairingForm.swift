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

  init(_ style: Style, language: String?, send: @escaping (String, [String: JSONValue]) async throws -> Void) {
    self.style = style
    self.send = send
    dialog = GeneralDialog(style, language: language)
  }

  func present(on window: NSWindow, closed: @escaping () -> Void) {
    render()
    dialog.present(on: window, completion: closed)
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
    let mark = name + String(entering) + (problem ?? "") + "\(step)"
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
      dialog.note("There, open Settings, Computers, Pair a computer. The code works once, for five minutes.")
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
    dialog.note("Pair a computer", heading: true)
    dialog.note("Show a code on one computer and enter it on the other one.")
    dialog.note("macOS may then ask whether Fox can find devices on your local network. Choose Allow, or this Mac cannot reach the other computer.")
    cancelButton()
    dialog.button("Enter a code", footer: true) { [weak self] in
      self?.entering = true
      self?.render()
    }
    dialog.button("Show a code", primary: true, footer: true) { [weak self] in self?.call("pairing.showCode") }
  }

  private func entry() {
    dialog.note("Enter the code", heading: true)
    dialog.note("Choose Show a code on the other computer. It shows the code and its address.")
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
    let first = field("Code", code, "ABCD-EFGH") { [weak self] in self?.code = $0 }
    _ = field("Address", address, "192.168.1.20") { [weak self] in self?.address = $0 }
    cancelButton()
    dialog.button("Next", primary: true, footer: true) { [weak self] in
      guard let self else { return }
      let word = code.filter { $0.isLetter || $0.isNumber }
      let place = address.trimmingCharacters(in: .whitespaces)
      guard !word.isEmpty, !place.isEmpty else {
        problem = "Enter the code and the address that the other computer shows."
        render()
        return
      }
      call("pairing.join", ["code": .string(word), "address": .string(place)])
    }.keyEquivalent = "\r"
    dialog.panel.makeFirstResponder(first)
  }

  private func confirmation() {
    let other = step["other"]?["label"]?.string ?? "the other computer"
    dialog.note("Pair with \(other)?", heading: true)
    dialog.note("Both computers must show the same number.")
    let digits = style.label(step["digits"]?.string ?? "", 7, style.text, .semibold)
    digits.font = .monospacedSystemFont(ofSize: 24, weight: .semibold)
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
    picker.useSettingsStyle(style, general: true)
    let row = Surface()
    row.put(picker, 0, 0, dialog.contentWidth, 28)
    dialog.add(row, height: 28)
    if waiting { dialog.note("Waiting for \(other).") }
    cancelButton()
    let pair = dialog.button("Pair", primary: true, footer: true) { [weak self] in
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
      case let left?: "The code is wrong. \(left) tries left."
      }
    case "code_ended": "The code no longer works. Show a new one."
    case "no_code": "That computer shows no code. Choose Show a code there first."
    case "address": "Enter the address that the other computer shows."
    case "unreachable": "The other computer does not answer. Both must be on the same Wi-Fi or Tailscale. On a Mac, allow Fox under Local Network. Guest Wi-Fi can block this."
    case "local_network": "macOS seems to block Fox from your local network. Allow Fox in System Settings, Privacy & Security, Local Network."
    case "declined": "The other computer said no."
    case "self": "That is this computer."
    case "needs_update": "Update Fox on \(step["older"]?.string ?? "this computer"), then pair again."
    case "busy": "Another pairing is under way here."
    default: "Pairing did not work. Check the connection and try again."
    }
  }
}

private final class PairingField: NSTextField, NSTextFieldDelegate {
  var changed: ((String) -> Void)?
  func controlTextDidChange(_ notification: Notification) { changed?(stringValue) }
}
