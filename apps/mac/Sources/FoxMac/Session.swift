import AppKit
import CryptoKit
import FoxKit
import Security

struct Destination: Codable, Equatable {
  let base: URL
  let environmentID: String
  let local: Bool
  var name: String { (base.host ?? base.absoluteString) + (base.port.map { ":\($0)" } ?? "") }

  static func origin(_ link: URL) throws -> URL {
    guard var parts = URLComponents(url: link, resolvingAgainstBaseURL: false),
      parts.path.hasSuffix("/pair"), parts.fragment != nil, allows(parts)
    else { throw FoxClientError.invalidEndpoint }
    parts.fragment = nil
    parts.query = nil
    parts.path.removeLast(5)
    guard let url = parts.url else { throw FoxClientError.invalidEndpoint }
    return url
  }
  /// Without encryption only this device, private networks and the address range of Tailscale. A person allows each one once.
  static func allows(_ parts: URLComponents) -> Bool {
    guard let host = parts.host?.lowercased(), !host.isEmpty,
      parts.user == nil, parts.password == nil
    else { return false }
    if parts.scheme == "https" { return true }
    guard parts.scheme == "http" else { return false }
    if ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host) { return true }
    if host.hasSuffix(".local") {
      return host.utf8.count <= 253 && host.split(separator: ".", omittingEmptySubsequences: false)
        .allSatisfy { label in
          (1...63).contains(label.utf8.count) && label.first != "-" && label.last != "-"
            && label.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
        }
    }
    if host.first == "[", host.last == "]" {
      var address = in6_addr()
      return inet_pton(AF_INET6, String(host.dropFirst().dropLast()), &address) == 1
        && address.__u6_addr.__u6_addr8.0 == 0xfd
    }
    let bytes = host.split(separator: ".").compactMap { UInt8($0) }
    guard bytes.count == 4, bytes.map(String.init).joined(separator: ".") == host else {
      return false
    }
    let a = bytes[0], b = bytes[1]
    return a == 10 || (a == 192 && b == 168) || (a == 172 && (16...31).contains(b))
      || (a == 100 && (64...127).contains(b))
  }

  // The server on this Mac can take another port at each start.
  var savedBase: URL { local ? URL(string: "http://127.0.0.1")! : base }
  var key: String { "workspace." + savedBase.absoluteString + "#" + environmentID }
}

protocol WorkspaceKeyStore: SessionStore {
  func workspaceKey(_ destination: Destination) async throws -> SymmetricKey
  func savedWorkspaceKey(_ destination: Destination) throws -> SymmetricKey?
}

extension WorkspaceKeyStore {
  nonisolated func savedWorkspaceKey(_ destination: Destination) throws -> SymmetricKey? { nil }
}

actor NativeKeychain: WorkspaceKeyStore {
  func workspaceKey(_ destination: Destination) throws -> SymmetricKey {
    let account = "drafts#" + destination.environmentID
    if let data = try load(base: destination.savedBase, environmentID: account) {
      guard data.count == 32 else { throw FoxClientError.invalidFrame }
      return SymmetricKey(data: data)
    }
    let key = SymmetricKey(size: .bits256)
    try save(key.withUnsafeBytes { Data($0) }, base: destination.savedBase, environmentID: account)
    return key
  }
  nonisolated func savedWorkspaceKey(_ destination: Destination) throws -> SymmetricKey? {
    guard let data = try load(base: destination.savedBase, environmentID: "drafts#" + destination.environmentID),
      data.count == 32
    else { return nil }
    return SymmetricKey(data: data)
  }
  private nonisolated func query(_ base: URL, _ id: String) -> [String: Any] {
    #if FOX_STORE
    let service = Bundle.main.bundleIdentifier!
    #else
    let service = "com.foxapp.native"
    #endif
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
      kSecAttrAccount as String: base.absoluteString + "#" + id,
      kSecAttrSynchronizable as String: false,
    ]
    #if FOX_STORE
    query[kSecUseDataProtectionKeychain as String] = true
    #endif
    return query
  }
  nonisolated func load(base: URL, environmentID: String) throws -> Data? {
    var q = query(base, environmentID)
    q[kSecReturnData as String] = true
    var result: CFTypeRef?
    let code = SecItemCopyMatching(q as CFDictionary, &result)
    if code == errSecItemNotFound { return nil }
    guard code == errSecSuccess else { throw FoxClientError.needsPairing }
    return result as? Data
  }
  func save(_ value: Data?, base: URL, environmentID: String) throws {
    var q = query(base, environmentID)
    guard let value else {
      let result = SecItemDelete(q as CFDictionary)
      guard result == errSecSuccess || result == errSecItemNotFound else {
        throw FoxClientError.needsPairing
      }
      return
    }
    let data = [kSecValueData as String: value]
    var code = SecItemUpdate(q as CFDictionary, data as CFDictionary)
    if code == errSecItemNotFound {
      q[kSecValueData as String] = value
      q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      code = SecItemAdd(q as CFDictionary, nil)
    }
    guard code == errSecSuccess else { throw FoxClientError.needsPairing }
  }
}

struct SavedWorkspace: Codable {
  func sealed(using key: SymmetricKey) throws -> Data {
    let bytes = try JSONEncoder().encode(self)
    guard let sealed = try AES.GCM.seal(bytes, using: key).combined else {
      throw FoxClientError.invalidFrame
    }
    return sealed
  }
  static func open(_ data: Data, using key: SymmetricKey) throws -> Self {
    let bytes = try AES.GCM.open(.init(combined: data), using: key)
    return try JSONDecoder().decode(Self.self, from: bytes)
  }
  struct Message: Codable {
    let text: String
    let files: [Attachment]
    var freshContext: Bool? = nil
    var newChat: NewChatChoices? = nil
    var selection: FoxModel? = nil
    var pendingFirstMessage: FirstMessage? = nil
    var pendingFirstUploads: [Int: FoxKit.Attachment]? = nil
    var queueEdit: QueuedPromptEdit? = nil
    var answerDrafts: [String: AnswerDraft.Saved]? = nil
    var placeChosen: Bool? = nil
  }
  var windows: [SavedWorkspace]?
  var frame: String?
  var pins: Set<String>?
  var recentDraftFolders: [String]?
  var pinnedDraftMachines: Set<String>?
  var composerStash: [StashedPrompt]?
  var awayLastActive: Date?
  #if !FOX_STORE
    var tabTitles: [String: String]?
  #endif
  var tabs: Tabs
  var drafts: [String: Message]
  #if !FOX_STORE
    var recoveredDrafts: [Message]?
  #endif
  @MainActor init(_ w: Workspace) {
    #if !FOX_STORE
      recoveredDrafts = w.recoveredDrafts.isEmpty ? nil : w.recoveredDrafts
    #endif
    pins = w.sidebar.pins
    recentDraftFolders = w.recentDraftFolders
    pinnedDraftMachines = w.ownPinnedDraftMachines
    composerStash = w.owner?.parent == nil ? w.composerStash : nil
    awayLastActive = w.awayLastActive
    tabs = w.tabs
    #if !FOX_STORE
      tabs.pageAddresses = w.openPageAddresses()
    #endif
    if !w.p.restore {
      for id in tabs.ids {
        var tree = tabs.layouts[id]
        for pane in tree?.leaves ?? [] where pane.chatID.flatMap({ w.drafts[$0]?.newChat }) == nil {
          tree = tree?.removing(pane)
        }
        if let tree { tabs.replace(id, with: tree) } else { tabs.close(id) }
      }
    }
    #if !FOX_STORE
      if w.p.restore {
        let snapshot = tabs
        tabTitles = Dictionary(
          uniqueKeysWithValues: snapshot.ids.compactMap { id in
            snapshot.focused(in: id).map { (id, w.paneTitle($0)) }
          })
      }
    #endif
    drafts = w.drafts.compactMapValues { draft in
      let text = draft.queueEdit?.previousText ?? draft.text
      let edit = draft.queueEdit.map { QueuedPromptEdit(run: $0.run, previousText: $0.previousText, text: draft.text, original: $0.text,
        files: $0.files, contents: draft.queueFiles?.files) }
        ?? draft.pendingQueueEdit
      let answers = draft.answerDrafts.compactMapValues(\.saved)
      guard !text.isEmpty || !draft.files.isEmpty || draft.freshContext || draft.newChat != nil || edit != nil || !answers.isEmpty
      else { return nil }
      return Message(text: text, files: draft.files, freshContext: draft.freshContext ? true : nil,
        newChat: draft.newChat, selection: draft.newChat == nil ? nil : draft.selection,
        pendingFirstMessage: draft.pendingFirstMessage,
        pendingFirstUploads: draft.pendingLaunch ? draft.uploadedFiles : nil, queueEdit: edit,
        answerDrafts: answers.isEmpty ? nil : answers,
        placeChosen: draft.newChat == nil ? nil : draft.worktreeManuallyChosen)
    }
  }
  @MainActor func restore(_ w: Workspace) {
    #if !FOX_STORE
      w.recoveredDrafts = recoveredDrafts ?? []
    #endif
    w.sidebar.pins = pins ?? []
    w.recentDraftFolders = recentDraftFolders ?? []
    w.ownPinnedDraftMachines = pinnedDraftMachines ?? []
    if w.owner?.parent == nil {
      w.composerStash = composerStash ?? []
    } else if let composerStash {
      var seen = Set(w.composerStash.map(\.id))
      w.composerStash.append(contentsOf: composerStash.filter { seen.insert($0.id).inserted })
    }
    w.awayLastActive = awayLastActive
    if w.p.restore || !tabs.ids.isEmpty {
      w.tabs = tabs
      w.restoreSidebarFrame()
      w.restoredTabs = true
    }
    w.drafts = drafts.mapValues { item in
      let draft = Draft(w.p)
      draft.text = item.text
      draft.files = item.files
      draft.freshContext = item.freshContext == true
      draft.newChat = item.newChat
      // An older version did not save the choice. Its folder copies without the present files were chosen.
      draft.worktreeManuallyChosen = item.placeChosen ?? item.newChat.map { $0.worktree && $0.includeChanges != true } ?? false
      draft.selection = item.selection
      draft.pendingFirstMessage = item.pendingFirstMessage
      draft.uploadedFiles = item.pendingFirstUploads ?? [:]
      draft.pendingQueueEdit = item.queueEdit
      draft.answerDrafts = item.answerDrafts?.mapValues { AnswerDraft(saved: $0, preferences: w.p) } ?? [:]
      return draft
    }
  }
}


extension NewChatChoices {
  mutating func moveToProject(_ project: Project?) {
    projectID = project?.id
    folder = nil
    branch = nil
    scratch = nil
    commandID = UUID().uuidString
  }
}

extension Draft {
  func moveToProject(_ project: Project?) {
    newChat?.moveToProject(project)
    registeredFolder = false
    pendingFirstMessage = nil
  }

  var projectDraftSnapshot: SavedWorkspace.Message {
    .init(text: text, files: files, freshContext: freshContext, newChat: newChat, selection: selection)
  }
}

extension SavedWorkspace.Message {
  mutating func moveToProject(_ project: Project?) {
    newChat?.moveToProject(project)
    pendingFirstMessage = nil
    if project == nil { self = .init(text: text, files: [], freshContext: freshContext, newChat: newChat, selection: selection) }
  }

  @MainActor func restoreProjectDraft(_ preferences: Preferences) -> Draft {
    let draft = Draft(preferences)
    draft.text = text
    draft.files = files
    draft.freshContext = freshContext == true
    draft.newChat = newChat
    draft.selection = selection
    return draft
  }
}

extension SavedWorkspace {
  mutating func removeMovedProjectDrafts(_ ids: Set<String>) {
    for id in ids { drafts[id] = nil }
    Self.removeDraftTabs(ids, from: &tabs)
    for index in windows?.indices ?? 0..<0 {
      if var tabs = windows?[index].tabs {
        Self.removeDraftTabs(ids, from: &tabs)
        windows?[index].tabs = tabs
      }
    }
  }

  static func removeDraftTabs(_ draftIDs: Set<String>, from tabs: inout Tabs) {
    for id in draftIDs {
      let pane = Pane.chat(id)
      guard let tab = tabs.containing(pane), let layout = tabs.layouts[tab] else { continue }
      if let next = layout.removing(pane) { tabs.replace(tab, with: next) }
      else { tabs.close(tab) }
    }
  }
}

extension Workspace {
  func storeMovedProjectDrafts(_ drafts: [String: SavedWorkspace.Message], on destination: Destination) async throws {
    let key = try await NativeKeychain().workspaceKey(destination)
    let defaults = UserDefaults.standard
    var saved: SavedWorkspace
    if let data = defaults.data(forKey: destination.key) {
      saved = try SavedWorkspace.open(data, using: key)
    } else {
      saved = SavedWorkspace(self)
      saved.tabs = Tabs()
      saved.drafts = [:]
      saved.pins = nil
      saved.recentDraftFolders = nil
      saved.windows = nil
      #if !FOX_STORE
        saved.recoveredDrafts = nil
        saved.tabTitles = nil
      #endif
    }
    let activeTab = saved.tabs.active
    for (id, draft) in drafts {
      saved.drafts[id] = draft
      saved.tabs.open(id)
    }
    if let activeTab { saved.tabs.active = activeTab }
    defaults.set(try saved.sealed(using: key), forKey: destination.key)
  }
}
