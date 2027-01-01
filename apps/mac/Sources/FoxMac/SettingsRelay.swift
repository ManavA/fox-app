import AppKit
import FoxKit

/// The way to paired computers and phones on other networks.
struct PairingRelay {
  let on, hasWord, browserPage: Bool
  let address, state: String
  let until: Date?
  /// No other computer is paired.
  let phonesOnly: Bool

  init?(_ pairing: JSONValue?) {
    guard let relay = pairing?["relay"], let on = relay["on"]?.bool else { return nil }
    self.on = on
    hasWord = relay["hasWord"]?.bool == true
    browserPage = relay["browserPage"]?.bool == true
    address = relay["address"]?.string ?? ""
    state = relay["state"]?.string ?? "off"
    until = settingsDate(relay["until"]?.string)
    phonesOnly = pairing?["computers"]?.elements.isEmpty != false
  }

  /// Without another computer only a phone can use it, and only where a page for phones is set up.
  var isOfUse: Bool { !phonesOnly || on || browserPage }
  var wantsWord: Bool { state == "word_needed" || state == "word_refused" }

  @MainActor var words: String? {
    switch state {
    case "connecting": "Connecting to the relay…"
    case "alone": phonesOnly ? "Connected. No phone or browser is using it now." : "Connected. The other computer is off, or has this switched off."
    case "connected": "Connected."
    case "paused": until.map { NativeStrings.format("The service is paused until %@.", settingsMoment($0)) } ?? "The service is paused."
    case "word_needed": "The relay is for invited people. Enter your invite word."
    case "word_refused": "The relay refused the invite word."
    case "replaced": "Another Fox with this computer's key is connected instead."
    case "ended": phonesOnly ? "The device was removed. Open a chat on it again to pair it." : "The other computer ended this pair. Remove it and pair again."
    default: phonesOnly && on ? "Ready. Fox connects to the relay when you open a chat on another device." : nil
    }
  }
}

extension Settings {
  func relayRows(_ host: HostPage, _ pairing: JSONValue?) {
    guard let relay = PairingRelay(pairing), relay.isOfUse else { return }
    let editable = host.can("access:write")
    host.toggle("Reach my computers from anywhere",
      "On other networks, the connection goes through a relay. It sees which computers connect, when, from which IP address and how much they send, but not what they send.",
      on: relay.on, enabled: editable, status: relay.words) {
      host.call("pairing.setRelay", ["on": .bool($0)])
    }
    if relay.wantsWord || relay.phonesOnly && relay.on && !relay.hasWord {
      host.rows.item("Invite word", relay.wantsWord ? "" : "Only for a relay that is by invitation. You can add it later.", controls: [
        host.button("Enter…", for: "Invite word", enabled: editable) { [weak self] in
          guard let self, let window, window.attachedSheet == nil else { return }
          let form = SettingsForm(workspace.s, title: "Invite word", language: workspace.p.language)
          let field = form.field("Invite word", secure: true)
          form.present(on: window) { [weak field] in
            let word = field?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !word.isEmpty, word.count <= 200 else { return "Enter your invite word." }
            host.call("pairing.setRelay", ["word": .string(word)])
            return nil
          }
        },
      ])
    }
    guard relay.on else { return }
    host.fold("Advanced", id: "relay") {
      let field = host.field("Relay address", value: relay.address, enabled: editable) {
        host.call("pairing.setRelay", ["address": .string($0)])
      }
      field.accepts = { !$0.isEmpty && $0.count <= 200 }
      host.rows.item("Relay address", "Both computers need the same one. A new address forgets the invite word.", controls: [field])
    }
  }
}
