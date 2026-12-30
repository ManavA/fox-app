#if !FOX_STORE
  import AppKit
  import FoxTerm

  extension Layout {
    func withPanes(from target: Layout) -> Layout? {
      let source = leaves
      let destination = target.leaves
      guard source.count == destination.count, Set(source).count == source.count,
        Set(destination).count == destination.count
      else { return nil }
      let slots = Dictionary(uniqueKeysWithValues: zip(source, destination))
      func apply(_ tree: Layout) -> Layout {
        switch tree {
        case .pane(let pane): .pane(slots[pane] ?? pane)
        case .split(_, let down, let width, let left, let right):
          .split(UUID(), down, width, apply(left), apply(right))
        }
      }
      return apply(self)
    }
  }

  extension Workspace {
    func showTerminalActions(_ host: PaneView, key: Pane, anchor: NSView) {
      guard let tab = tabs.active, let layout = tabs.layout,
        let terminal = host.content as? TerminalView
      else { return }
      let menu = NSMenu()
      menu.chatAction("Rename", enabled: allowsWorkspaceOperation("terminal:operate")) { [weak host] in
        host?.renameTerminal()
      }
      menu.chatAction("Find in terminal") { [weak host] in host?.search(true) }
      menu.chatAction("Copy mode") { [weak terminal] in terminal?.enterCopyMode(nil) }
      menu.chatAction("Move terminal to new window") { [weak self] in
        self?.owner?.detach(tab, key)
      }
      menu.chatAction("Save split layout…", enabled: layout.leaves.count > 1) { [weak self] in
        self?.prompt("Save split layout", "Use this layout on tabs with the same number of panes.")
        {
          [weak self] name in self?.saveTerminalLayout(name, layout: layout)
        }
      }
      if let saved = p.terminalLayouts, !saved.isEmpty {
        let restore = NSMenu()
        let remove = NSMenu()
        for name in saved.keys.sorted() {
          let canUse = saved[name]?.leaves.count == layout.leaves.count
          restore.chatAction(name, enabled: canUse) { [weak self] in
            self?.restoreTerminalLayout(name, tab: tab)
          }
          remove.chatAction(name) { [weak self] in self?.saveTerminalLayout(name, layout: nil) }
        }
        menu.addItem(withTitle: "Apply saved layout", action: nil, keyEquivalent: "").submenu =
          restore
        menu.addItem(withTitle: "Forget saved layout", action: nil, keyEquivalent: "").submenu =
          remove
      }
      menu.popUp(positioning: nil, at: NSPoint(x: 0, y: anchor.bounds.height), in: anchor)
    }

    func saveTerminalLayout(_ name: String, layout: Layout?) {
      guard (1...80).contains(name.count) else {
        report("Use a layout name of at most 80 characters.")
        return
      }
      let root = owner?.root.workspace ?? self
      var saved = root.p.terminalLayouts ?? [:]
      saved[name] = layout
      root.p.terminalLayouts = saved
      for child in root.owner?.children ?? [] { child.workspace.p.terminalLayouts = saved }
      p.terminalLayouts = saved
      root.changed?()
    }

    func restoreTerminalLayout(_ name: String, tab: String) {
      guard tabs.active == tab, let tree = tabs.layout,
        let next = p.terminalLayouts?[name]?.withPanes(from: tree)
      else { return }
      tabs.layouts[tab] = next
      zoomed = nil
      displayTab()
    }
  }
#endif
