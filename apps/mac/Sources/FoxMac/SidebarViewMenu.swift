import AppKit
import FoxKit

extension Workspace {
  func changeList(_ change: (inout SidebarView) -> Void) {
    var next = p
    change(&next.list)
    guard next.sidebarView != p.sidebarView else { return }
    guard let root = owner?.root else { return applyList(next.sidebarView) }
    for window in [root] + root.children {
      window.workspace.applyList(next.sidebarView)
      window.workspace.commands = window.catalog()
    }
    root.workspace.changed?()
    (root.preferences?.contentView as? Settings)?.render()
  }

  func applyList(_ value: SidebarView?) {
    p.sidebarView = value
    refreshSidebarListStyle()
    updateSidebar()
    needsLayout = true
    sidebar.revealActive()
  }

  var listSort: SidebarSort { p.list.sort(for: shell.chats) }

  var sidebarViewWidth: CGFloat {
    let font = s.font(-1)
    let widths = sidebarViewMenu().items.map { (NativeStrings.text($0.title) as NSString).size(withAttributes: [.font: font]).width }
    return max(200, ceil(widths.max() ?? 0) + 80)
  }

  func sidebarViewMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let list = p.list
    func heading(_ title: String) {
      if !menu.items.isEmpty { menu.addItem(.separator()) }
      menu.chatAction(title, enabled: false) {}
    }
    func choice(_ title: String, _ on: Bool, _ change: @escaping (inout SidebarView) -> Void) {
      menu.chatAction(title) { [weak self] in self?.changeList(change) }
      menu.items.last?.state = on ? .on : .off
      menu.items.last?.indentationLevel = 1
    }
    heading("Organize by")
    for value in SidebarOrganization.allCases {
      choice(value.title, list.organize == value) { $0.organize = value }
    }
    heading("Sort by")
    for value in list.organize.sorts { choice(value.title, listSort == value) { $0.sort = value } }
    heading("Show")
    let grouped = list.groupsComputers(known: sidebar.computerRows?().count ?? 0)
    choice("Group by computer", grouped) { $0.groupsByComputer = !grouped }
    choice("Finished chats", !list.hidesFinished) { $0.hidesFinished.toggle() }
    choice("Helper agents", !list.hidesHelpers) { $0.hidesHelpers.toggle() }
    choice("Projects without chats", !list.hidesEmptyProjects) { $0.hidesEmptyProjects.toggle() }
    if p.sidebarRowLayout == nil { choice("Two lines per chat", !list.oneLine) { $0.oneLine.toggle() } }
    if p.sidebarView != nil {
      menu.addItem(.separator())
      choice("Reset to default", false) { $0 = SidebarView() }
    }
    return menu
  }

  func sidebarViewCommands(_ group: String) -> [Command] {
    let list = p.list
    func command(_ title: String, _ icon: String, _ terms: String, _ change: @escaping (inout SidebarView) -> Void) -> Command {
      Command(group, title, icon: icon, searchTerms: "view organize sidebar side list " + terms) { [weak self] in
        self?.changeList(change)
      }
    }
    let organize: [(SidebarOrganization, String, String)] = [
      (.status, "Group chats by status", "group by status state agents needs you"),
      (.project, "Group chats by project", "group by project folders"),
      (.date, "Group chats by date", "group by date day today"),
      (.list, "Show chats as one list", "one list flat no groups"),
    ]
    let sorts: [(SidebarSort, String, String)] = [
      (.activity, "Sort chats by last activity", "sort by last activity updated recent"),
      (.created, "Sort chats by creation date", "sort by created date"),
      (.name, "Sort chats by name", "sort by name title alphabet"),
      (.hand, "Sort chats by hand", "sort by hand manual drag"),
    ]
    var items = organize.filter { $0.0 != list.organize }.map { value, title, terms in
      command(title, "list.bullet", terms) { $0.organize = value }
    }
    items += sorts.filter { list.organize.sorts.contains($0.0) && $0.0 != listSort }.map { value, title, terms in
      command(title, "arrow.up.arrow.down", terms) { $0.sort = value }
    }
    items.append(command(list.hidesFinished ? "Show finished chats" : "Hide finished chats", "checkmark", "done settled") { $0.hidesFinished.toggle() })
    items.append(command(list.hidesHelpers ? "Show helper agents" : "Hide helper agents", "person.2", "workers team") { $0.hidesHelpers.toggle() })
    items.append(command(list.hidesEmptyProjects ? "Show projects without chats" : "Hide projects without chats", "folder", "empty") { $0.hidesEmptyProjects.toggle() })
    if p.sidebarRowLayout == nil {
      items.append(command(list.oneLine ? "Show two lines per chat" : "Show one line per chat", "text.alignleft", "row details") { $0.oneLine.toggle() })
    }
    if p.sidebarView != nil {
      items.append(command("Reset the view of the side list", "arrow.counterclockwise", "default") { $0 = SidebarView() })
    }
    return items
  }
}
