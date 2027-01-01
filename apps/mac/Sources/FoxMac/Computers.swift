import AppKit
import CryptoKit
import FoxKit

/// What one computer offers. A window reads it for the chat, project or terminal at hand.
struct ComputerFacts {
  var name: String?
  var destination: Destination?
  var connected = false
  var permissions = Set<String>() { didSet { if !permissions.isEmpty { offeredPermissions = permissions } } }
  var offeredPermissions = Set<String>()
  var guestLinksEnabled: Bool?
  var serverInfo: ServerInfo?
  var providers = [Provider]()
  var launchSettings: WorkspaceLaunchSettings?
  var workspaceCapabilities: WorkspaceCapabilities? {
    didSet { if let workspaceCapabilities { offeredCapabilities = workspaceCapabilities } }
  }
  var offeredCapabilities: WorkspaceCapabilities?
  var projectDefaults: [String: JSONValue] = [:]
  var terminalAppearance = AppearanceTerminalSettings.defaults
  var scratchRoot: String?
  var sidebar: SidebarCapabilities?
  var canStoreComposerSecret = false

  var canOperate: Bool { connected && permissions.contains("orchestration:operate") }

  func defaultModel(_ p: Preferences) -> FoxModel? {
    let list = providers.filter(\.acceptsMessages)
    guard let agent = list.first(where: { $0.instanceId == p.agent }) ?? list.first,
      let model = agent.models.first(where: { $0.slug == p.model }) ?? agent.models.first
    else { return nil }
    return .init(instanceId: agent.instanceId, model: model.slug,
      options: p.modelOptions(agent: agent.instanceId, model: model.slug))
  }
}

struct ComputerRecord: Codable, Equatable {
  let environmentID: String
  var name: String?
  var customName: String?
  var paused: Bool?
  var importedDrafts: Bool?
  /// Every address, preferred first. Nil while there is only the one it was paired with.
  var routes: [URL]?
}

/// The messages of recently opened chats. They stay readable while their computer is away.
@MainActor final class SeenChats {
  static let limit = 20
  private var rows = [String: [ChatMessage]](), order = [String]()

  subscript(id: String) -> [ChatMessage]? { rows[id] }

  func apply(_ change: ChatUpdate, to id: String) {
    switch change {
    case .snapshot(let all):
      rows[id] = all
      order.removeAll { $0 == id }
      order.append(id)
      if order.count > Self.limit { rows[order.removeFirst()] = nil }
    case .upsert(let row):
      guard rows[id] != nil else { return }
      if let index = rows[id]?.lastIndex(where: { $0.id == row.id }) { rows[id]?[index] = row } else { rows[id]?.append(row) }
    case .remove(let gone): rows[id]?.removeAll { $0.id == gone }
    }
  }

  func forget(_ computer: String) {
    order.removeAll { ComputerID.computer($0) == computer }
    rows = rows.filter { ComputerID.computer($0.key) != computer }
  }
}

/// One paired computer next to the computer that the window opened with.
@MainActor final class Computer {
  let destination: Destination
  var id: String { destination.environmentID }
  var facts = ComputerFacts()
  var state: ConnectionState = .connecting
  var paused = false
  var asks = false
  var shell: ShellState?
  var receivedShell = false
  var terminals = [TerminalInfo]()
  var lastSeen: Date?
  #if !FOX_STORE
    let forwards = PalettePortForwards()
  #endif
  private(set) var raw: RemoteServer?
  private(set) var server: RemoteServer?
  var tasks = [Task<Void, Never>]()
  var connect: (() throws -> RemoteServer)?

  init(_ destination: Destination, name: String) {
    self.destination = destination
    facts.name = name
    facts.destination = destination
  }

  var name: String { facts.name ?? destination.base.host ?? "Computer" }
  var current: Bool { receivedShell && facts.connected && shell?.stale == false }

  var label: String {
    if asks { return "Not encrypted, not connected" }
    if paused { return "Disconnected" }
    return switch state {
    case .ready: "Connected"
    case .connecting: "Connecting…"
    case .waiting: "Offline"
    case .needsPairing: NativeStrings.text("Sign in again")
    case .failed: "Unavailable"
    }
  }

  func attach(_ remote: RemoteServer) {
    raw = remote
    server = remote.marked(as: id)
  }

  func detach() {
    tasks.forEach { $0.cancel() }
    tasks = []
    if let raw { Task { await raw.disconnect() } }
    raw = nil
    server = nil
    receivedShell = false
    facts.connected = false
    facts.permissions = []
    terminals = []
    #if !FOX_STORE
      forwards.stopAll()
    #endif
    shell?.markStale()
  }
}

extension Workspace {
  var root: Workspace { owner?.root.workspace ?? self }
  var computers: [Computer] { owner?.root.computers ?? [] }
  var hasSeveralComputers: Bool { !computers.isEmpty }

  func computer(for id: String?) -> Computer? {
    guard let mark = ComputerID.computer(id) else { return nil }
    return computers.first { $0.id == mark }
  }

  var homeFacts: ComputerFacts {
    .init(name: owner?.root.homeName ?? serverInfo?.name, destination: owner?.root.homeDestination,
      connected: connected, permissions: permissions, offeredPermissions: offeredPermissions, serverInfo: serverInfo, providers: providers,
      launchSettings: launchSettings, workspaceCapabilities: workspaceCapabilities, offeredCapabilities: offeredCapabilities,
      projectDefaults: projectDefaults, terminalAppearance: terminalAppearance, scratchRoot: scratchRoot,
      canStoreComposerSecret: canStoreComposerSecret)
  }

  func facts(for id: String?) -> ComputerFacts {
    guard let mark = ComputerID.computer(id) else { return homeFacts }
    return computers.first { $0.id == mark }?.facts ?? ComputerFacts()
  }

  /// The chat that decides which computer the toolbar, menus and panels act on.
  var hereID: String? { selected?.chatID }
  var here: ComputerFacts { facts(for: hereID) }

  func server(for id: String?) -> any FoxServer {
    guard ComputerID.computer(id) != nil else { return server }
    return computer(for: id)?.server ?? WaitingServer()
  }
  var hereServer: any FoxServer { server(for: hereID) }

  func commandServer(for id: String) -> (any FoxServer)? {
    guard ComputerID.computer(id) != nil else { return server }
    return computer(for: id)?.server
  }


  #if !FOX_STORE
    func forwards(for id: String?) -> PalettePortForwards? {
      if ComputerID.computer(id) != nil { return computer(for: id)?.forwards }
      return owner?.root.paletteForwards
    }
  #endif

  func setProviders(_ list: [Provider], for id: String?) {
    if let computer = computer(for: id) { computer.facts.providers = list } else { providers = list }
  }

  struct Place {
    let id: String?
    let facts: ComputerFacts
    var name: String { facts.name ?? "This computer" }
  }

  var places: [Place] {
    [Place(id: nil, facts: homeFacts)] + computers.map { Place(id: $0.id, facts: $0.facts) }
  }

  func environment(of id: String?) -> String {
    ComputerID.computer(id) ?? owner?.root.homeID ?? serverInfo?.environmentID ?? ""
  }

  func chatWriteBlock(_ id: String, permission: String = "orchestration:operate") -> String? {
    guard live else { return nil }
    let rights = facts(for: id).permissions
    if permission == "orchestration:operate" && rights.isEmpty { return nil }
    return writeBlock(rights, requiring: permission)
  }

  func writeBlock(_ rights: Set<String>, requiring permission: String) -> String? {
    rights.contains(permission) ? nil : NativeStrings.text("This device may only read here.")
  }

  func mayOperate(_ id: String?) -> Bool {
    if ComputerID.computer(id) == nil {
      return connected && (!live || permissions.contains("orchestration:operate"))
    }
    return computer(for: id)?.facts.canOperate == true
  }

  /// The chats and projects of the computer that this window opened with.
  var ownShell: ShellState {
    guard hasSeveralComputers else { return shell }
    return owner?.root.homeShell ?? ShellState()
  }

  func isScratch(_ project: Project) -> Bool {
    guard let folder = ComputerID.computer(project.id) == nil ? scratchRoot
      : computer(for: project.id)?.facts.scratchRoot else { return false }
    return project.path == folder
  }

  var scratchProjects: Set<String> { Set(shell.projects.lazy.filter(isScratch).map(\.id)) }

  /// False while the list of this computer is unknown or old. A tab then stays open.
  func knowsChats(of id: String) -> Bool {
    guard ComputerID.computer(id) != nil else { return owner?.root.waitsForHome != true }
    return computer(for: id)?.current == true
  }

  func isStale(_ id: String) -> Bool {
    if ComputerID.computer(id) != nil { return computer(for: id)?.current != true }
    return !connected || (hasSeveralComputers ? owner?.root.homeShell?.stale != false : shell.stale)
  }

  func olderShelf(for id: String?) -> OlderSettledShelf? {
    guard hasSeveralComputers else { return shell.olderSettled }
    if ComputerID.computer(id) != nil { return computer(for: id)?.shell?.olderSettled }
    return owner?.root.homeShell?.olderSettled
  }

  func markStyle(for id: String) -> SidebarComputerMark? {
    guard hasSeveralComputers else { return nil }
    return owner?.root.computerMarks[ComputerID.computer(id) ?? ""]
  }

  func rekeyDraft(_ id: String, to computer: String?) -> String {
    let next = ComputerID.join(computer, ComputerID.local(id))
    guard next != id else { return id }
    let draft = drafts[id] ?? root.drafts[id]
    for workspace in [self, root] {
      workspace.drafts[id] = nil
      workspace.drafts[next] = draft
    }
    if let view = panes.removeValue(forKey: .chat(id)) ?? parked.removeValue(forKey: .chat(id)) {
      view.removeFromSuperview()
    }
    tabs.rename(id, to: next)
    return next
  }

  func dropConversations(of computer: String) {
    for (key, host) in panes where ComputerID.computer(key.chatID) == computer {
      host.removeFromSuperview()
      panes[key] = nil
    }
    parked = parked.filter { ComputerID.computer($0.key.chatID) != computer }
  }

  /// Computers and projects for a new chat. The last choice comes first.
  func newChatPlaces(_ choose: @escaping (Computer?, Project?) -> Void) -> [Command] {
    let saved = root.p.lastComputer
    let places: [(id: String?, facts: ComputerFacts)] = [(nil, homeFacts)] + computers.map { ($0.id, $0.facts) }
    let ordered = places.enumerated().sorted { first, second in
      let a = (first.element.id ?? "") == saved, b = (second.element.id ?? "") == saved
      return a == b ? first.offset < second.offset : a
    }.map(\.element)
    let last = root.p.lastProjects ?? [:]
    return ordered.flatMap { place -> [Command] in
      let name = place.facts.name ?? "This computer"
      let target = place.id.flatMap { id in computers.first { $0.id == id } }
      guard mayOperate(ComputerID.join(place.id, "chat")) else {
        return [Command(name, said("%1$@ is not connected", name), icon: "bolt.horizontal.circle", subtitle: "Connect") { [weak self] in
          self?.connectPlace(place.id, name: name, then: choose)
        }]
      }
      let projects = orderedSettingsProjects.filter {
        ComputerID.computer($0.id) == place.id && $0.archivedAt == nil && !isScratch($0)
      }
      let names = Dictionary(projects.map { ($0.name, 1) }, uniquingKeysWith: +)
      let recent = last[place.id ?? ""]
      let rows = (projects.filter { $0.id == recent } + projects.filter { $0.id != recent }).map { project in
        Command(name, project.name, icon: "folder", subtitle: names[project.name, default: 0] > 1 ? project.path : "",
          searchTerms: name + " " + project.path, image: ProjectMark.image(project, style: s)) {
          choose(target, project)
        }
      }
      let scratch = place.facts.scratchRoot == nil && !rows.isEmpty ? [] : [
        Command(name, "No project", icon: "square.dashed", searchTerms: name) { choose(target, nil) },
      ]
      return rows + scratch
    }
  }

  func connectPlace(_ computer: String?, name: String, wait: Duration = .seconds(12),
    then choose: @escaping (Computer?, Project?) -> Void
  ) {
    guard let app = owner?.root else { return }
    let mark = ComputerID.join(computer, "chat")
    app.connectAgain(computer ?? app.homeID)
    report(said("Connecting to %1$@…", name))
    let end = ContinuousClock.now + wait
    Task { [weak self] in
      while let self, !mayOperate(mark), ContinuousClock.now < end { try? await Task.sleep(for: .milliseconds(200)) }
      guard let self else { return }
      guard mayOperate(mark) else { return report(said("%1$@ is not reachable. Is Fox open there?", name)) }
      report("")
      if palette == nil { showSidebarChoices(newChatPlaces(choose), title: "Where should this chat run?") }
    }
  }

  func askWhereToRun(group: NamedChatGroup? = nil) {
    showSidebarChoices(newChatPlaces { [weak self] computer, project in
      guard let self else { return }
      if let project { newChat(project.id, group: group) }
      else {
        newChat(on: computer?.id)
        if facts(for: focused?.id).scratchRoot != nil { focused?.startWithoutProject() }
      }
    }, title: "Where should this chat run?")
  }

  func rememberPlace(_ project: String?, of chat: String) {
    guard hasSeveralComputers else { return }
    let place = ComputerID.computer(chat) ?? ""
    root.p.lastComputer = place
    if let project {
      root.p.lastProjects = (root.p.lastProjects ?? [:]).merging([place: project]) { $1 }
      if let key = shell.projects.first(where: { $0.id == project })?.repositoryKey {
        root.p.lastCopies = (root.p.lastCopies ?? [:]).merging([key: project]) { $1 }
      }
    }
    owner?.root.saveDevicePreferences()
  }
}

extension Conversation {
  var place: ComputerFacts { workspace?.facts(for: id) ?? ComputerFacts() }
}

extension Layout {
  func renaming(_ change: (String) -> String?) -> Self? {
    switch self {
    case .pane(let pane): return pane.renaming(change).map(Layout.pane)
    case .split(let id, let down, let ratio, let first, let second):
      guard let a = first.renaming(change) else { return second.renaming(change) }
      guard let b = second.renaming(change) else { return a }
      return .split(id, down, ratio, a, b)
    }
  }
}

extension Pane {
  func renaming(_ change: (String) -> String?) -> Self? {
    switch self {
    case .chat(let id): change(id).map(Pane.chat)
    case .terminal(let id, let terminal): change(id).map { .terminal($0, terminal) }
    case .dock(let surface, let id): change(id).map { .dock(surface, $0) }
    case .web, .browser: self
    }
  }
}

extension SavedWorkspace {
  /// Gives every saved chat and project a new name, and drops those without one.
  func renaming(_ change: (String) -> String?) -> Self {
    var next = self
    next.tabs.renameAll(change)
    next.windows = windows?.map { $0.renaming(change) }.filter { !$0.tabs.ids.isEmpty }
    next.pins = pins.map { Set($0.compactMap(change)) }
    next.drafts = Dictionary(drafts.compactMap { id, message in
      guard let name = change(id) else { return nil }
      var message = message
      if var choices = message.newChat {
        choices.projectID = choices.projectID.flatMap(change)
        choices.group = choices.group.flatMap { group in
          change(group.id).map { NamedChatGroup(id: $0, name: group.name, icon: group.icon) }
        }
        choices.pendingModelLaunches = nil
        message.newChat = choices
      }
      message.pendingFirstMessage = nil
      message.pendingFirstUploads = nil
      return (name, message)
    }, uniquingKeysWith: { first, _ in first })
    return next
  }

  /// Makes another computer the one that the window opens with.
  func opening(on next: String, instead previous: String, keepingPrevious: Bool) -> Self {
    renaming { id in
      switch ComputerID.computer(id) {
      case nil: keepingPrevious ? ComputerID.join(previous, id) : nil
      case next?: ComputerID.local(id)
      default: id
      }
    }
  }
}

struct SidebarComputerMark: Equatable {
  let name, letters, label: String
  let connected: Bool
  var summary: String { connected ? name : detail }
  var detail: String { name + ", " + label.lowercased() }

  static func letters(_ names: [String]) -> [String] {
    let clean = names.map { name in Array(name.filter { $0.isLetter || $0.isNumber }.uppercased()) }
    var used = Set<String>()
    return clean.enumerated().map { index, name in
      var result = name.first.map(String.init) ?? String(index + 1)
      let others = clean.enumerated().filter { $0.offset != index && $0.element.first == name.first }.map(\.element)
      if let first = name.first, !others.isEmpty {
        let own = name.indices.dropFirst().first { place in
          others.allSatisfy { !$0.indices.contains(place) || $0[place] != name[place] }
        }
        if let own { result = String([first, name[own]]) }
        var number = 1
        while used.contains(result) || own == nil && number == 1 {
          result = String(first) + String(number)
          number += 1
        }
      }
      used.insert(result)
      return result
    }
  }

  func image(_ color: NSColor) -> NSImage {
    let image = NSImage(size: NSSize(width: 17, height: 15), flipped: false) { [letters, connected] _ in
      color.setStroke()
      let screen = NSBezierPath(roundedRect: NSRect(x: 1, y: 3.5, width: 15, height: 10.5), xRadius: 2, yRadius: 2)
      screen.lineWidth = 1
      if !connected { screen.setLineDash([2, 1.6], count: 2, phase: 0) }
      screen.stroke()
      let foot = NSBezierPath()
      foot.move(to: NSPoint(x: 5.5, y: 1))
      foot.line(to: NSPoint(x: 11.5, y: 1))
      foot.lineWidth = 1
      foot.stroke()
      let text = NSAttributedString(string: letters, attributes: [
        .font: NSFont.systemFont(ofSize: letters.count > 1 ? 6.5 : 7.5, weight: .semibold), .foregroundColor: color,
      ])
      let size = text.size()
      text.draw(at: NSPoint(x: 8.5 - size.width / 2, y: 8.75 - size.height / 2))
      return true
    }
    image.accessibilityDescription = detail
    return image
  }
}
