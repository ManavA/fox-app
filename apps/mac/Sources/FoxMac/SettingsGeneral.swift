import AppKit
import FoxKit
import CoreImage.CIFilterBuiltins

enum ProjectSortOrder: String, Codable, CaseIterable {
  case updated = "updated_at"
  case created = "created_at"
  case manual

  var title: String {
    switch self {
    case .updated: "Last user message"
    case .created: "Created at"
    case .manual: "Manual"
    }
  }
}

enum TimestampFormat: String, Codable, CaseIterable {
  case locale
  case twelveHour = "12-hour"
  case twentyFourHour = "24-hour"

  var title: String { self == .locale ? "System default" : rawValue }

  func display(_ date: Date) -> String {
    if self == .locale { return date.formatted() }
    let day = date.formatted(.dateTime.year().month(.abbreviated).day())
    let formatter = DateFormatter()
    formatter.dateFormat = self == .twelveHour ? "h:mm a" : "HH:mm"
    return day + ", " + formatter.string(from: date)
  }
}

extension Workspace {
  var orderedSettingsProjects: [Project] {
    let projects = shell.projects
    let ordered: [Project]
    switch p.sidebarProjectSortOrder ?? (tabs.projectOrder.isEmpty ? .updated : .manual) {
    case .created:
      ordered = projects.sorted { ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast) }
    case .manual:
      let positions = Dictionary(
        tabs.projectOrder.enumerated().map { ($0.element, $0.offset) },
        uniquingKeysWith: { first, _ in first })
      ordered = projects.sorted { (positions[$0.id] ?? Int.max) < (positions[$1.id] ?? Int.max) }
    case .updated:
      var latest: [String: Date] = [:]
      for chat in shell.chats {
        latest[chat.projectID] = max(latest[chat.projectID] ?? .distantPast, chat.updatedAt)
      }
      ordered = projects.sorted {
        (latest[$0.id] ?? .distantPast) > (latest[$1.id] ?? .distantPast)
      }
    }
    return ordered.filter { $0.pinnedAt != nil } + ordered.filter { $0.pinnedAt == nil }
  }
}

extension SourceList {
  func settingsInboxSections(_ chats: [Chat]) -> [(title: String, chats: [Chat])] {
    let waiting = chats.filter(\.needsYou)
    let pinned = chats.filter { !$0.needsYou && pins.contains($0.id) }
    let inbox = chats.filter { !$0.needsYou && !pins.contains($0.id) }
    if s.sidebarGroupChatsByProject { return [("Needs you", waiting), ("Pinned", pinned)] }
    if s.sidebarAgentsByState {
      return [("Needs you", waiting), ("Pinned", pinned)]
        + ChatStatus.allCases.filter { $0 != .needsYou }.map { state in
          (state.title, inbox.filter { $0.status == state })
        }
    }
    let working = s.sidebarWorkingShelfEnabled ? inbox.filter { $0.status == .working } : []
    let remaining = s.sidebarWorkingShelfEnabled ? inbox.filter { $0.status != .working } : inbox
    return [("Needs you", waiting), ("Pinned", pinned), ("Working", working), ("Chats", remaining)]
  }

  func confirmSettingsUnpin(_ chat: Chat) -> Bool {
    guard let window else { return false }
    let alert = NSAlert()
    alert.messageText = "Unpin “" + chat.title + "”?"
    alert.addButton(withTitle: "Unpin")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] response in
      if response == .alertFirstButtonReturn, self?.pins.contains(chat.id) == true {
        self?.togglePin(chat, confirmed: true)
      }
    }
    return true
  }
}

@MainActor
func settingsArchiveButton(_ style: Style, _ chat: Chat, archive: @escaping () -> Void)
  -> ActionButton
{
  let button = style.button("Archive", "archivebox", archive)
  guard style.confirmThreadArchive else { return button }
  var armed = false
  button.run = { [weak button] in
    if armed {
      archive()
      return
    }
    armed = true
    button?.image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil)
    button?.toolTip = "Confirm archive “" + chat.title + "”"
    button?.setAccessibilityLabel("Confirm archive")
  }
  button.interaction = { [weak button] hovering, pressed in
    if !hovering && !pressed {
      armed = false
      button?.image = NSImage(systemSymbolName: "archivebox", accessibilityDescription: nil)
      button?.toolTip = "Archive"
      button?.setAccessibilityLabel("Archive")
    }
  }
  return button
}

extension Settings {
  func phoneAlertsRow(_ rows: SettingsRows) {
    let setup = rows.action("Set up", for: "Phone") { [weak self] in self?.showPhoneAlertsSetup() }
    setup.isEnabled = workspace.connected
    rows.item(
      "Phone",
      "A message on your phone when an agent finishes, fails or needs you, also with Fox closed on the phone. There is no app to install. The computer must be on.",
      controls: [setup])
  }

  private func showPhoneAlertsSetup() {
    guard let window, workspace.live, let server = workspace.server as? RemoteServer else { return }
    let generation = hostGeneration
    Task { [weak self, weak window] in
      let address: PhoneAlertsSetup
      do { address = try await server.phoneAlertsSetup() }
      catch {
        guard let self, generation == hostGeneration else { return }
        confirm("Set up phone alerts", message: "The environment could not provide an address. Try again when it is connected.", action: "Done")
        return
      }
      guard let self, let window, window.isVisible, generation == hostGeneration else { return }
      let addressURL = address.url ?? workspace.owner?.destination?.base
      guard let url = addressURL, url.scheme == "https", url.user == nil, url.password == nil,
        url.query == nil, url.fragment == nil else {
        let instruction = switch address.state {
        case "no-tailscale": "Install Tailscale on this computer and your phone."
        case "tailscale-off": "Sign in to Tailscale on this computer."
        case "no-certificates": "Enable HTTPS certificates for your tailnet."
        default: "Share Fox at an HTTPS address the phone can open."
        }
        confirm("Set up phone alerts", message: instruction, action: "Done")
        return
      }
      let form = SettingsForm(title: "Set up phone alerts", verb: "Done")
      let field = form.field("An address with HTTPS that the phone can open", value: url.absoluteString)
      field.isEditable = false
      let qr = CIFilter.qrCodeGenerator()
      qr.message = Data(url.absoluteString.utf8)
      if let output = qr.outputImage {
        let scaled = output.transformed(by: .init(scaleX: 6, y: 6))
        if let image = CIContext().createCGImage(scaled, from: scaled.extent) {
          let view = NSImageView(image: NSImage(cgImage: image, size: NSSize(width: 130, height: 130)))
          view.imageScaling = .scaleProportionallyDown
          form.add("Scan with your phone", view, height: 132)
        }
      }
      form.note("On iPhone, open the address in Safari and choose Share → Add to Home Screen. Open Fox from the Home Screen. On Android, open the address in your browser. In Fox, go to Settings → General → Phone and turn on alerts.")
      form.present(on: window) { nil }
    }
  }
}
