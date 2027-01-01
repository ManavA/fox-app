import AVFoundation
import CryptoKit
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
  let service: String
  init(service: String = "FoxApp.iOS.sessions") { self.service = service }

  func cache(_ item: Computer, create: Bool) throws -> SnapshotCache? {
    var key = try load(base: item.base, environmentID: item.environment)
    if key == nil && create {
      key = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
      try save(key, base: item.base, environmentID: item.environment)
    }
    guard let key else { return nil }
    let folder = Data(SHA256.hash(data: Data(item.id.utf8))).url64
    return try SnapshotCache(
      directory: URL.cachesDirectory.appending(path: folder),
      environmentID: item.environment, key: key)
  }

  private func query(_ base: URL, _ environment: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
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
  let cacheKeys = Vault(service: "FoxApp.iOS.cacheKeys")
  init() {
    if CommandLine.arguments.contains("-sample") { showSample() }
  }
  func showSample() {
    let project = SampleProject.phone()
    switchTo(FixtureServer(project: project))
    state = project.shell
    ready = true
    status = ""
  }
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
    let current = generation
    if let base, let expected = remote?.expectedID,
      let cache = try? await cacheKeys.cache(
        Computer(base: base, environment: expected), create: false),
      let saved = await cache.shell(), current == generation, !Task.isCancelled
    {
      state = saved
    }
    var feed: Task<Void, Never>?
    defer { feed?.cancel() }
    for await update in server.connection() {
      feed?.cancel()
      if Task.isCancelled || current != generation { return }
      ready = false
      switch update {
      case .ready(let info):
        ready = true
        status = ""
        var cache: SnapshotCache?
        if let base {
          let item = Computer(base: base, environment: info.environmentID)
          computers = [item] + computers.filter { $0 != item }
          cache = try? await cacheKeys.cache(item, create: true)
          guard !Task.isCancelled, current == generation else { return }
        }
        feed = Task { [cache] in await listen(server: server, cache: cache, current: current) }
        let list = try? await server.providers()
        if current == generation && !Task.isCancelled { models = list ?? [] }
      case .connecting: status = "Connecting…"
      case .waiting:
        status =
          "Computer not reachable. Check that Fox is running, join the same Wi-Fi or check the relay, and allow Local Network in Settings. Retrying…"
      case .needsPairing:
        state = ShellState()
        status = "Pair again with a fresh code from Fox Settings → Sharing & access."
      case .failed(let reason):
        state = ShellState()
        status = reason
      }
    }
  }
  func listen(server: any FoxServer, cache: SnapshotCache?, current: UUID) async {
    var initial = true
    do {
      for try await next in server.shell() {
        if Task.isCancelled || current != generation { return }
        if !initial && ready && !sample && notifications {
          let previous = Set(state.chats.filter(\.needsYou).map(\.id))
          for chat in next.chats where chat.needsYou && !previous.contains(chat.id) {
            let content = UNMutableNotificationContent()
            content.title = chat.title
            content.body = [
              chat.pendingSummary, next.projects.first { $0.id == chat.projectID }?.name,
            ].compactMap { $0 }.joined(separator: " · ")
            content.sound = .default
            try? await UNUserNotificationCenter.current().add(
              .init(identifier: "attention:" + chat.id, content: content, trigger: nil))
            if Task.isCancelled || current != generation { return }
          }
        }
        initial = false
        state = next
        if !next.stale { try? await cache?.save(next) }
      }
    } catch {
      if !Task.isCancelled && current == generation && ready {
        problem = error.localizedDescription
      }
    }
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
              text: [.accept, .acceptForSession].contains(decision)
                ? "Sample run complete. All 12 compass tests passed."
                : "I left the compass tests alone.")
          }
        case .respond(let chat, _, _):
          Task {
            await fixture.sampleReply(
              chat, text: "I’ll use that zoom preference in the map camera tests.")
          }
        case .deliver(_, _, _, .queue, _, _): break
        case .deliver(let chat, _, _, _, _, _):
          Task {
            await fixture.sampleReply(
              chat,
              text:
                "This is a **sample reply**. In a live project your connected computer runs the agent. You can review code changes and test output in Pinch to zoom."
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
  @AppStorage("theme") var theme = Theme.automatic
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
            "Open Settings → Sharing & access in Fox on your Mac or Linux computer. Use the same Wi-Fi for a local connection."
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
                        try await app.cacheKeys.save(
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
          Button("Try a sample project", systemImage: "map") { app.showSample() }
        }
      }.scrollContentBackground(.hidden).background(theme.background)
        .navigationTitle("FoxApp")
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
