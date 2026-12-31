import AppKit
import FoxKit

struct TerminalCloseOffer {
  let id = UUID()
  let count: Int
  let name: String?
  let restore: () -> Bool
  let finish: () -> Void
}

extension Tabs {
  func presentedTerminal(_ pane: Pane) -> Bool {
    containing(pane).map { !emptyTerminalDocks.contains($0) || layouts[$0]?.leaves != [pane] } == true
      || inactiveTerminalGroups.contains { $0.leaves.contains(pane) }
      || hiddenTerminalLayouts.values.contains { $0.leaves.contains(pane) }
  }
}

extension Workspace {
  var emptyStandaloneTerminal: Pane? {
    guard let tab = tabs.active, tabs.emptyTerminalDocks.contains(tab), case .pane(let pane) = tabs.layout,
      pane.terminalRef != nil else { return nil }
    return pane
  }

  func closeTerminalGroup(_ group: [Pane]) {
    let members = group.filter { $0.terminalRef.map { !closingTerminals.contains($0) } == true }
    let refs = Set(members.compactMap(\.terminalRef))
    guard !refs.isEmpty, allowsWorkspaceOperation("terminal:operate") else { return }
    confirmTerminalClose(busyTerminals(refs)) { [weak self] in
      self?.hideClosingTerminals(members, refs: refs)
    }
  }

  private func hideClosingTerminals(_ members: [Pane], refs: Set<TerminalRef>) {
    guard allowsWorkspaceOperation("terminal:operate"), refs.isDisjoint(with: closingTerminals) else { return }
    let live = refs.filter { ref in
      let state = terminals.first { $0.ref == ref }?.status
      return state == "running" || state == "starting" || (self.live && state == nil)
    }
    let layoutTab = members.compactMap(tabs.containing).first ?? tabs.active
    let before = layoutTab.flatMap { tabs.layouts[$0] }
    let layouts = tabs.inactiveTerminalGroups
    let hidden = tabs.hiddenTerminalLayouts
    let drawers = drawerPanes.filter { members.contains($0.value) }
    let focus = layoutTab.flatMap(tabs.focused)
    closingTerminals.formUnion(refs)
    for pane in members {
      drawerPanes = drawerPanes.filter { $0.value != pane }
      if let tab = tabs.containing(pane), let layout = tabs.layouts[tab] {
        let leaves = layout.leaves
        if leaves == [pane], let ref = pane.terminalRef,
          !tabs.inactiveTerminalGroups.contains(where: { $0.leaves.contains { $0.chatID == ref.chatID } })
        {
          tabs.emptyTerminalDocks.insert(tab)
          tabs.emptyTerminalDirectories[tab] = terminals.first { $0.ref == ref }?.cwd
          displayTab()
          continue
        }
        if leaves.filter({ $0.terminalRef != nil }).allSatisfy(members.contains),
          leaves.contains(where: { $0.terminalRef == nil })
        {
          tabs.emptyTerminalDocks.insert(tab)
        }
        removeTerminalPane(pane)
        if tabs.layouts[tab]?.leaves.contains(where: { $0.terminalRef != nil }) == true {
          tabs.emptyTerminalDocks.remove(tab)
        }
      } else {
        tabs.forgetTerminalGroupMember(pane)
      }
      for (id, layout) in tabs.hiddenTerminalLayouts where layout.leaves.contains(pane) {
        tabs.hiddenTerminalLayouts[id] = layout.removing(pane)
        if tabs.hiddenTerminalFocus[id] == pane { tabs.hiddenTerminalFocus[id] = nil }
      }
    }
    let after = layoutTab.flatMap { tabs.layouts[$0] }
    let afterGroups = tabs.inactiveTerminalGroups
    let afterHidden = tabs.hiddenTerminalLayouts
    for ref in refs.subtracting(live) { endClosedTerminal(ref) }
    changed?()
    guard !live.isEmpty else { return }
    offerTerminalClose(live) { [weak self] in
      guard let self, let tab = layoutTab else { return false }
      let restores = members.filter { $0.terminalRef.map(live.contains) == true }
      func living(_ tree: Layout) -> Layout? {
        members.filter { !restores.contains($0) }.reduce(Optional(tree)) { $0?.removing($1) }
      }
      if tabs.layouts[tab] == after, tabs.inactiveTerminalGroups == afterGroups,
        tabs.hiddenTerminalLayouts == afterHidden
      {
        if let before, let original = living(before) {
          if after == nil { _ = tabs.insert(original, id: tab, focused: focus) }
          else { tabs.replace(tab, with: original) }
          if let focus, original.leaves.contains(focus) { tabs.remember(focus, in: tab) }
        }
        tabs.inactiveTerminalGroups = layouts.compactMap(living)
        tabs.hiddenTerminalLayouts = hidden.compactMapValues(living)
      } else {
        let missing = restores.filter { !tabs.presentedTerminal($0) }
        if let first = missing.first, tabs.emptyTerminalDocks.contains(tab), let layout = tabs.layouts[tab],
          let chat = first.chatID, layout.leaves.contains(.chat(chat))
        {
          let group = missing.dropFirst().reduce(Layout.pane(first)) {
            $0.adding($1, beside: first, down: true)
          }
          tabs.replace(tab, with: layout.replacing(.chat(chat),
            with: .split(UUID(), false, 0.5, .pane(.chat(chat)), group)))
          tabs.remember(first, in: tab)
        } else {
          for pane in missing { tabs.inactiveTerminalGroups.append(.pane(pane)) }
        }
      }
      if tabs.layouts[tab]?.leaves.contains(where: { $0.terminalRef != nil }) == true {
        tabs.emptyTerminalDocks.remove(tab)
        tabs.emptyTerminalDirectories[tab] = nil
      }
      drawerPanes.merge(drawers.filter { restores.contains($0.value) }) { current, _ in current }
      closingTerminals.subtract(live)
      displayTab()
      return true
    }
  }

  func offerTerminalClose(_ live: Set<TerminalRef>, restore: @escaping () -> Bool) {
    guard !live.isEmpty else { return }
    closingTerminals.formUnion(live)
    let name = live.count == 1 ? live.first.map(closedTerminalName) : nil
    let offer = TerminalCloseOffer(count: live.count, name: name, restore: { [weak self] in
      guard restore() else { return false }
      self?.closingTerminals.subtract(live)
      return true
    }, finish: { [weak self] in
      guard let self else { return }
      for ref in live {
        if tabs.presentedTerminal(.terminal(ref.chatID, ref.terminalID)) { closingTerminals.remove(ref) }
        else { endClosedTerminal(ref) }
      }
    })
    terminalCloseOffers.append(offer)
    Task { [weak self, id = offer.id] in
      do { try await Task.sleep(for: .seconds(10)) } catch { return }
      self?.finishTerminalClose(id: id)
    }
    needsLayout = true
  }

  private func endClosedTerminal(_ ref: TerminalRef) {
    let pane = Pane.terminal(ref.chatID, ref.terminalID)
    if openingTerminals.contains(ref) { closingTerminals.remove(ref); return }
    drawerPanes = drawerPanes.filter { $0.value.terminalRef != ref }
    let backend = server
    Task { [weak self] in
      guard let self else { return }
      defer { closingTerminals.remove(ref); needsLayout = true }
      do {
        try await backend.send(.closeTerminal(ref))
        (owner?.root.workspace ?? self).terminalMessageDrafts[ref] = nil
        tabs.removeClosedTerminal(pane)
        terminals.removeAll { $0.ref == ref }
      } catch {
        report(error.localizedDescription)
      }
    }
    discardTerminalView(pane)
  }

  func finishTerminalClose(id: UUID? = nil, undo: Bool = false) {
    guard let id = id ?? terminalCloseOffer?.id,
      let index = terminalCloseOffers.firstIndex(where: { $0.id == id })
    else { return }
    let offer = terminalCloseOffers[index]
    if undo && !offer.restore() { return }
    terminalCloseOffers.remove(at: index)
    if !undo { offer.finish() }
    needsLayout = true
  }

  private func closedTerminalName(_ ref: TerminalRef) -> String {
    guard let info = terminals.first(where: { $0.ref == ref }) else {
      return paneTitle(.terminal(ref.chatID, ref.terminalID))
    }
    return (info.hasRunningSubprocess == true ? info.programName : nil) ?? info.label
  }

  func placeTerminalCloseOffer() {
    guard let offer = terminalCloseOffer else { terminalCloseBanner.removeFromSuperview(); return }
    if terminalCloseBanner.superview == nil {
      canvas.addSubview(terminalCloseBanner, positioned: .above, relativeTo: nil)
    }
    let title = String(format: NativeStrings.text(offer.count == 1 ? "%@ closed." : "%@ terminals closed."),
      offer.name ?? "\(offer.count)")
    let words = ceil((title as NSString).size(withAttributes: [.font: s.font(-2)]).width)
    let undo = ceil((NativeStrings.text("Undo") as NSString).size(withAttributes: [.font: s.soft(12, .semibold)]).width) + 28
    let width = min(max(200, min(420, words + undo + 40)), canvas.bounds.width - 24)
    canvas.put(terminalCloseBanner, canvas.bounds.width - width - 12, canvas.bounds.height - 52, width, 40)
    Overlay.paint(terminalCloseBanner, s)
    let old = terminalCloseBanner.subviews
    if (old.first as? NSTextField)?.stringValue != title || (old.last as? SoftButton)?.contentTintColor != s.softAccentInk {
      terminalCloseBanner.subviews = [s.label(title, -2), SoftButton(NativeStrings.text("Undo"), .second, style: s, height: 24) { [weak self] in
        self?.finishTerminalClose(undo: true)
      }]
    }
    terminalCloseBanner.put(terminalCloseBanner.subviews[0], 14, 10, width - undo - 32, 20)
    terminalCloseBanner.put(terminalCloseBanner.subviews[1], width - undo - 8, 8, undo, 24)
  }
}
