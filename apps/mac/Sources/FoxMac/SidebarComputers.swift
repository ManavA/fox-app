import AppKit
import FoxKit

struct SidebarComputerRow {
  let id: String
  var name: String
  let connected: Bool
  var address: String?
  var lastSeen: Date?

  @MainActor var status: String {
    NativeStrings.text(connected ? "Connected" : "Away")
  }

  @MainActor var lastSeenWords: String? {
    connected ? nil : lastSeen.map { Connections.away($0) }
  }

  @MainActor var lastSeenDetail: String? {
    guard !connected else { return nil }
    return [status, lastSeenWords].compactMap { $0 }.joined(separator: " · ")
  }
}

extension Workspace {
  func configureSidebarComputers() {
    sidebar.computerRows = { [weak self] in self?.sidebarComputers() ?? [] }
    sidebar.computerMenuItems = { [weak self] id in self?.sidebarComputerMenu(id) ?? NSMenu() }
    sidebar.computerOlderShelf = { [weak self] id in
      guard let self, !sidebarOlderDone.contains(id) else { return nil }
      let sample = ComputerID.any(id.isEmpty ? nil : id)
      guard facts(for: sample).connected else { return nil }
      return olderShelf(for: sample)
    }
    sidebar.loadComputerSettled = { [weak self] id in
      guard let self, sidebarOlderTask == nil else { return }
      sidebarOlderTask = Task { [weak self] in await self?.loadOlderSidebarChats(on: id) }
    }
    sidebar.reconnectComputer = { [weak self] id in
      guard let app = self?.owner?.root else { return }
      app.connectAgain(id.isEmpty ? app.homeID : id)
    }
  }

  private func sidebarComputers() -> [SidebarComputerRow] {
    guard let app = owner?.root else { return [] }
    func address(_ destination: Destination?) -> String? {
      guard let base = destination?.base, let host = base.host else { return nil }
      let user = base.user.map { $0 + "@" } ?? ""
      return user + host + (base.port.map { ":" + String($0) } ?? "")
    }
    var rows = [SidebarComputerRow(id: "", name: NativeStrings.text(app.homeName),
      connected: app.workspace.connected, address: address(app.destination), lastSeen: app.homeLastSeen)]
    let peers = Dictionary(app.computers.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let arranged = app.pairedEnvironments.compactMap { peers[$0.environmentID] }
    let arrangedIDs = Set(arranged.map(\.id))
    rows += (arranged + app.computers.filter { !arrangedIDs.contains($0.id) }).map { computer in
      SidebarComputerRow(id: computer.id, name: computer.name, connected: computer.facts.connected,
        address: address(computer.destination), lastSeen: computer.lastSeen)
    }
    if p.broadcastMode == true {
      for index in rows.indices {
        rows[index].name = NativeStrings.text("Computer") + " " + String(index + 1)
        rows[index].address = nil
      }
      return rows
    }
    let nameCounts = Dictionary(grouping: rows, by: { $0.name.lowercased() })
    var used = Set(rows.filter { nameCounts[$0.name.lowercased(), default: []].count == 1 }.map { $0.name.lowercased() })
    for index in rows.indices {
      let name = rows[index].name
      guard nameCounts[name.lowercased(), default: []].count > 1 else { continue }
      if let address = rows[index].address { rows[index].name = name + " · " + address }
      let label = rows[index].name
      var count = 2
      while !used.insert(rows[index].name.lowercased()).inserted {
        rows[index].name = label + " · " + String(count)
        count += 1
      }
    }
    return rows
  }

  private func sidebarComputerMenu(_ id: String) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.autoenablesItems = false
    guard let app = owner?.root else { return menu }
    let key = id.isEmpty ? app.homeID : id
    let target = id.isEmpty ? nil : id
    menu.chatAction("New chat here", enabled: mayOperate(ComputerID.join(target, "chat"))) { [weak self] in
      self?.newChat(on: target)
    }
    menu.chatAction("Details") { [weak app] in app?.openConnection(key) }
    menu.chatAction("Reconnect") { [weak app] in app?.connectAgain(key) }
    if !id.isEmpty || app.destination?.local == false && !app.computers.isEmpty {
      let name = sidebarComputers().first { $0.id == id }?.name ?? app.homeName
      menu.chatAction("Remove…") { [weak self] in self?.confirmForget(key, name: name) }
    }
    let rows = sidebarComputers().map(\.id)
    let knownOrder = p.list.computerOrder ?? []
    var order = knownOrder.filter { rows.contains($0) }
    order += rows.filter { !order.contains($0) }
    if let position = order.firstIndex(of: id) {
      menu.addItem(.separator())
      if position > 0 {
        menu.chatAction("Move up") { [weak self] in
          order.swapAt(position, position - 1)
          self?.changeList { $0.computerOrder = order }
        }
      }
      if position + 1 < order.count {
        menu.chatAction("Move down") { [weak self] in
          order.swapAt(position, position + 1)
          self?.changeList { $0.computerOrder = order }
        }
      }
    }
    return menu
  }
}
