import AVFoundation
import Security
import SwiftUI
import UserNotifications
import VisionKit

struct Computer: Codable, Identifiable, Hashable {
  let base: URL
  let environment: String
  var id: String { base.absoluteString + "#" + environment }
}

actor Vault: SessionStore {
  private func query(_ base: URL, _ environment: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "FoxApp.iOS.sessions",
      kSecAttrAccount as String: Computer(base: base, environment: environment).id,
    ]
  }
  func load(base: URL, environmentID: String) throws -> Data? {
    var q = query(base, environmentID)
    q[kSecReturnData as String] = true
    var item: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &item)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw FoxClientError.disconnected
    }
    return item as? Data
  }
  func save(_ value: Data?, base: URL, environmentID: String) throws {
    var q = query(base, environmentID)
    var status: OSStatus
    if let value {
      let attributes: [String: Any] = [
        kSecValueData as String: value,
        kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
      ]
      status = SecItemUpdate(q as CFDictionary, attributes as CFDictionary)
      if status == errSecItemNotFound {
        q.merge(attributes) { _, new in new }
        status = SecItemAdd(q as CFDictionary, nil)
      }
    } else {
      status = SecItemDelete(q as CFDictionary)
    }
    guard status == errSecSuccess || (value == nil && status == errSecItemNotFound) else {
      throw FoxClientError.disconnected
    }
  }
}

@MainActor @Observable final class Workspace {
  let vault = Vault()
  var computers =
    (try? JSONDecoder().decode(
      [Computer].self, from: UserDefaults.standard.data(forKey: "computers") ?? Data())) ?? []
  {
    didSet { UserDefaults.standard.set(try? JSONEncoder().encode(computers), forKey: "computers") }
  }
  var server: (any FoxServer)?
  var remote: RemoteServer? { server as? RemoteServer }
  var sample: Bool { server is FixtureServer }
  var base: URL?
  var generation = UUID()
  var state = ShellState()
  var selection: String?
  var models: [Provider] = []
  var ready = false
  var problem: String?
  var status = ""
  var incoming = ""
  var drafts = [String: String]()
  var notifications = false
  var label: String { sample ? "Sample" : base?.host ?? "FoxApp" }
  func connect(_ url: URL, _ credential: FoxCredential, _ expected: String? = nil) {
    do {
      let next = try RemoteServer(
        base: url, credential: credential, model: .init(instanceId: "codex", model: "default"),
        expectedEnvironmentID: expected, store: vault)
      switchTo(next, url)
    } catch { problem = error.localizedDescription }
  }
  func switchTo(_ next: (any FoxServer)?, _ url: URL? = nil) {
    let old = remote
    Task { await old?.notify(.background) }
    generation = UUID()
    selection = nil
    state = ShellState()
    drafts = [:]
    models = []
    status = "Connecting…"
    ready = false
    server = next
    base = url
  }
  func watch() async {
    guard let server else { return }
    for await update in server.connection() {
      if Task.isCancelled { return }
      ready = false
      switch update {
      case .ready(let info):
        ready = true
        status = ""
        if let base {
          let item = Computer(base: base, environment: info.environmentID)
          computers = [item] + computers.filter { $0 != item }
        }
        let list = try? await server.providers()
        if !Task.isCancelled { models = list ?? [] }
      case .connecting: status = "Connecting…"
      case .waiting:
        status =
          "Computer not reachable. Check that Fox is running, join the same Wi-Fi or check the relay, and allow Local Network in Settings. Retrying…"
      case .needsPairing: status = "Pair again with a fresh code from Fox Settings → Access."
      case .failed(let reason): status = reason
      }
    }
  }
  func listen() async {
    guard let server else { return }
    var initial = true
    do {
      for try await next in server.shell() {
        if Task.isCancelled { return }
        if !initial && ready && !sample && notifications {
          let previous = Set(state.chats.filter(\.needsYou).map(\.id))
          if next.chats.contains(where: { $0.needsYou && !previous.contains($0.id) }) {
            let content = UNMutableNotificationContent()
            content.title = "FoxApp"
            content.body = "A chat needs your attention."
            content.sound = .default
            try? await UNUserNotificationCenter.current().add(
              .init(identifier: "attention", content: content, trigger: nil))
            if Task.isCancelled { return }
          }
        }
        initial = false
        state = next
      }
    } catch { if !Task.isCancelled && ready { problem = error.localizedDescription } }
  }
  @discardableResult func send(_ command: FoxCommand) async -> Bool {
    guard ready, let server else { return false }
    let id = generation
    do {
      try await server.send(command)
      if let fixture = server as? FixtureServer {
        switch command {
        case .approve(let chat, _, let decision, _):
          Task {
            await fixture.sampleReply(
              chat,
              text: decision == .accept
                ? "Sample run complete. All 12 calibration tests passed."
                : "I left the calibration tests alone.")
          }
        case .respond(let chat, _, _):
          Task {
            await fixture.sampleReply(
              chat, text: "I’ll use that zoom preference in the map camera tests.")
          }
        case .deliver(_, _, _, .queue): break
        case .deliver(let chat, _, _, _):
          Task {
            await fixture.sampleReply(
              chat,
              text:
                "This is a **sample reply**. In a live project your connected computer runs the agent. You can review code changes and test output in the map chat."
            )
          }
        default: break
        }
      }
      return id == generation
    } catch {
      if id == generation { problem = error.localizedDescription }
      return false
    }
  }
}

struct Scanner: UIViewControllerRepresentable {
  let found: (String) -> Void
  class Coordinator: NSObject, DataScannerViewControllerDelegate {
    let parent: Scanner
    init(_ parent: Scanner) { self.parent = parent }
    func dataScanner(
      _ scanner: DataScannerViewController, didAdd items: [RecognizedItem],
      allItems: [RecognizedItem]
    ) {
      for item in items {
        if case .barcode(let code) = item, let value = code.payloadStringValue {
          scanner.stopScanning()
          parent.found(value)
          return
        }
      }
    }
  }
  func makeCoordinator() -> Coordinator { Coordinator(self) }
  func makeUIViewController(context: Context) -> DataScannerViewController {
    let scanner = DataScannerViewController(
      recognizedDataTypes: [.barcode(symbologies: [.qr])], recognizesMultipleItems: false)
    scanner.delegate = context.coordinator
    Task { try? scanner.startScanning() }
    return scanner
  }
  func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}
}

struct Connect: View {
  @Environment(Workspace.self) var app
  @State private var address = ""
  @State private var code = ""
  @State private var scan = false
  @State private var scanned = ""
  @State private var pending: PhonePair?
  var body: some View {
    NavigationStack {
      Form {
        Section {
          Label("Connect to Fox", systemImage: "desktopcomputer").font(.title2.bold())
          Text(
            "Open Settings → Access in Fox on your Mac or Linux computer. Use the same Wi-Fi for a local connection."
          ).foregroundStyle(.secondary)
        }
        if !app.computers.isEmpty {
          Section("Computers") {
            ForEach(app.computers) { item in
              Button(item.base.absoluteString) { app.connect(item.base, .stored, item.environment) }
                .swipeActions {
                  Button("Forget", role: .destructive) {
                    Task {
                      do {
                        try await app.vault.save(
                          nil, base: item.base, environmentID: item.environment)
                        app.computers.removeAll { $0 == item }
                      } catch { app.problem = "Couldn’t remove this session." }
                    }
                  }
                }
            }
          }
        }
        Section {
          if DataScannerViewController.isSupported {
            Button("Scan QR code", systemImage: "qrcode.viewfinder") {
              Task {
                if await AVCaptureDevice.requestAccess(for: .video),
                  DataScannerViewController.isAvailable
                {
                  scan = true
                } else {
                  app.problem =
                    "Camera unavailable. Check camera access in Settings or paste a link."
                }
              }
            }
          }
          TextField("Pairing link or server address", text: $address).keyboardType(.URL)
          SecureField("Code for manual pairing", text: $code)
          Button("Connect") { prepare(address, code) }.disabled(address.isEmpty)
        }.textInputAutocapitalization(.never).autocorrectionDisabled()
        Section {
          Button("Try a sample project", systemImage: "map") { app.switchTo(FixtureServer()) }
        }
      }.navigationTitle("FoxApp")
    }
    .sheet(
      isPresented: $scan,
      onDismiss: {
        if !scanned.isEmpty {
          prepare(scanned, "")
          scanned = ""
        }
      }
    ) {
      NavigationStack {
        Scanner { value in
          scanned = value
          scan = false
        }.toolbar { Button("Cancel") { scan = false } }
      }
    }
    .onAppear { consume() }
    .onChange(of: app.incoming) { if !scan { consume() } }
    .alert(
      "Connect to this computer?",
      isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
      presenting: pending
    ) { pair in
      Button("Connect") { app.connect(pair.base, .pairing(pair.token)) }
      Button("Cancel", role: .cancel) {}
    } message: { pair in
      Text(
        pair.base.absoluteString
          + (pair.base.scheme == "http"
            ? "\nUnencrypted connection. Only continue on a trusted network." : ""))
    }
  }
  func consume() {
    if !app.incoming.isEmpty {
      prepare(app.incoming, "")
      app.incoming = ""
    }
  }
  func prepare(_ raw: String, _ code: String) {
    do { pending = try PhonePair(raw, code) } catch {
      app.problem = "Paste a fresh Fox pairing link or enter the server address and code."
    }
  }
}
