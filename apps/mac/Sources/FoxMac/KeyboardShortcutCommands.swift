import AppKit
import FoxKit
import FoxTerm

extension Workspace {
  func runKeyboardCommand(_ id: String) -> Bool {
    if let answer = coveredKeyboardCommand(id) { return answer }
    if let title = keybindingCommand(id), chatCommandBlock(title) != nil { return false }
    let chat = focused
    if let idToWrite = chat?.id ?? contextChat?.id, chatWriteBlock(idToWrite) != nil,
      Self.chatWriteShortcuts.contains(id) { return false }
    if id.hasPrefix("thread.jump."), let number = Int(id.dropFirst("thread.jump.".count)) {
      let chats = sidebar.entries.compactMap(\.chat)
      guard chats.indices.contains(number - 1) else { return false }
      open(chats[number - 1].id)
      return true
    }
    if ["terminal.toggle", "terminal.new"].contains(id), lacksTerminals(hereID) {
      explainTerminals()
      return true
    }
    if id.hasPrefix("terminal."), runTerminalKeyboardCommand(id) { return true }
    if id.hasPrefix("script."), id.hasSuffix(".run") {
      if chat?.draft.newChat != nil, chat?.runKeyboardProjectScript(String(id.dropFirst(7).dropLast(4))) == true {
        return true
      }
      return runProjectShortcut(id)
    }
    if let action = Self.keyboardTabActions[id], let tab = tabs.active {
      let pane = selected
      guard canPerform(action, on: tab, pane: pane) else { return false }
      perform(action, on: tab, pane: pane)
      return true
    }
    switch id {
    case "chat.new": startSidebarChat(usingCurrent: false)
    case "chat.newLocal": startSidebarChat(usingCurrent: true)
    case "chat.newWithoutProject": emptyScratch.run?()
    case "chat.citeSelection":
      guard let chat, let input = window?.firstResponder as? NSTextView,
        input !== chat.editor, input.selectedRange().length > 0,
        let range = Range(input.selectedRange(), in: input.string) else { return false }
      let quote = input.string[range].split(separator: "\n", omittingEmptySubsequences: false)
        .map { "> " + $0 }.joined(separator: "\n")
      chat.replaceComposerPrompt(chat.draft.text + (chat.draft.text.isEmpty ? "" : "\n\n") + quote + "\n\n")
      window?.makeFirstResponder(chat.editor)
    case "navigation.back" where usageSheet != nil: usageSheet?.close()
    case "navigation.back" where page != nil: closePage()
    case "navigation.back": guard back.isEnabled else { return false }; back.run?()
    case "navigation.forward": guard forward.isEnabled else { return false }; forward.run?()
    case "rightPanel.close":
      if let inspector { inspector.dismiss() }
      else if let pane = leaves.dropFirst().last { closePane(pane) }
      else { return false }
    case "rightPanel.new": showPalette(panes: true)
    case "rightPanel.toggle":
      if let inspector { inspector.dismiss() } else { showPalette(panes: true) }
    case "rightPanel.toggleMaximized":
      if let inspector { inspector.toggleMaximized() }
      else if let pane = leaves.dropFirst().last { toggleZoom(pane) }
      else { return false }
    case "thread.next", "thread.previous": cycleKeyboardChats(id == "thread.next" ? 1 : -1)
    case "thread.recent.next", "thread.recent.previous":
      let event = NSApp.currentEvent
      stepRecentChats(id == "thread.recent.next" ? 1 : -1,
        held: event?.type == .keyDown ? event?.modifierFlags.intersection(Self.recentKeys) ?? [] : [])
    case "thread.nextTurn": chat?.transcript.stepTurn(1)
    case "thread.previousTurn": chat?.transcript.stepTurn(-1)
    case "pullRequest.copyNumber":
      guard let number = commandChat?.sidebarPullRequests?.first?.number else { return false }
      SourceList.copy(String(number))
    case "thread.copyReference":
      if let browser = focusedBrowser, !browser.address.stringValue.isEmpty { SourceList.copy(browser.address.stringValue) }
      else if let commandChat { performSidebarAction("Copy link", chats: [commandChat]) }
      else { return false }
    case "thread.pin":
      guard let commandChat else { return false }
      sidebar.togglePin(commandChat)
    case "thread.toggleRead":
      guard let commandChat else { return false }
      if commandChat.unread { performSidebarAction("Mark as Read", chats: [commandChat]) }
      else { markUnread(commandChat.id) }
    case "thread.popout":
      guard let tab = tabs.active else { return false }
      owner?.detach(tab, selected)
    case "thread.regenerateTitle":
      guard let commandChat else { return false }
      performSidebarAction("Regenerate title", chats: [commandChat])
    case "thread.saveAsSkill":
      guard let commandChat else { return false }
      performSidebarAction("Save as skill…", chats: [commandChat])
    case "thread.undo":
      guard sidebarUndo != nil, sidebarUndoBlock == nil else { return false }
      Task { await undoSidebarAction() }
    case "threadPanel.toggle": togglePinnedChatPane()
    case "preview.toggle": toggleChatPreview()
    case "preview.find": guard let focusedBrowser else { return false }; focusedBrowser.showFind()
    case "preview.refresh": guard let focusedBrowser else { return false }; focusedBrowser.refresh()
    case "preview.focusUrl": guard let focusedBrowser else { return false }; window?.makeFirstResponder(focusedBrowser.address)
    case "preview.zoomIn": guard let focusedBrowser else { return false }; focusedBrowser.zoomPage(1)
    case "preview.zoomOut": guard let focusedBrowser else { return false }; focusedBrowser.zoomPage(-1)
    case "preview.resetZoom": guard let focusedBrowser else { return false }; focusedBrowser.zoomPage(0)
    case "appearance.cycle":
      let modes = Mode.allCases
      var updated = p
      let next = ((modes.firstIndex(of: p.mode) ?? 0) + 1) % modes.count
      updated.mode = modes[next]
      apply(updated)
      owner?.root.scheduleSave()
    case "theme.select": owner?.root.openSettings(.appearance, target: "Themes")
    case "themeEditor.toggle":
      guard let root = owner?.root else { return false }
      if let settings = root.preferences?.contentView as? Settings, settings.page == .appearance,
        let sheet = settings.window?.attachedSheet {
        settings.window?.endSheet(sheet, returnCode: .cancel)
      } else {
        root.openSettings(.appearance)
        (root.preferences?.contentView as? Settings)?.editNativeTheme(creating: true)
      }
    case "agent.peekNextNeedsYou": peekNextAttention()
    case "usage.open":
      if let usageSheet { usageSheet.close() } else { openUsage() }
    case "usage.cost", "usage.tokens", "usage.limits":
      guard let usageSheet else { return false }
      usageSheet.metric = String(id.dropFirst("usage.".count))
    case "usage.period.day", "usage.period.week", "usage.period.month", "usage.period.quarter":
      let days = ["usage.period.day": 1, "usage.period.week": 7, "usage.period.month": 30, "usage.period.quarter": 90]
      guard let usageSheet, let period = days[id] else { return false }
      usageSheet.days = period
    default:
      if id.hasPrefix("composer."), chat?.runComposerKeyboardCommand(id) == true { return true }
      guard let title = keybindingCommand(id), let command = commands.first(where: { $0.title == title }) else {
        return false
      }
      command.run()
    }
    return true
  }

  private static let chatWriteShortcuts: Set<String> = ["chat.citeSelection", "thread.pin", "thread.toggleRead",
    "thread.regenerateTitle", "thread.saveAsSkill", "composer.mode", "composer.stash",
    "composer.sendAlternate", "composer.sendBackground", "composer.sendAndNewThread", "composer.sendAndNextThread",
    "composer.effort", "composer.increaseEffort", "composer.decreaseEffort", "composer.dictation"]

  private static let keyboardTabActions: [String: TabAction] = [
    "workspace.closeTab": .close, "workspace.closeOtherTabs": .closeOthers,
    "workspace.closeUnusedTabs": .closeUnused, "workspace.markTabUnread": .markUnread,
    "workspace.muteTab": .mute, "workspace.renameTab": .rename,
  ]

  private func cycleKeyboardChats(_ direction: Int) {
    let rows = sidebar.entries.compactMap(\.chat)
    guard !rows.isEmpty else { return }
    let index = rows.firstIndex { $0.id == commandChat?.id } ?? (direction > 0 ? -1 : 0)
    open(rows[(index + direction + rows.count) % rows.count].id)
  }

  private func runTerminalKeyboardCommand(_ id: String) -> Bool {
    switch id {
    case "terminal.next": cycleTab(1); return true
    case "terminal.previous": cycleTab(-1); return true
    case "terminal.focusDown": return focusPane(dx: 0, dy: 1)
    case "terminal.focusUp": return focusPane(dx: 0, dy: -1)
    case "terminal.focusLeft": return focusPane(dx: -1, dy: 0)
    case "terminal.focusRight": return focusPane(dx: 1, dy: 0)
    case "terminal.balancePanes":
      guard leaves.count > 1 else { return false }
      sizePanes { $0.equalized() }
      return true
    case "terminal.swapPane":
      guard let layout = tabs.layout, let pane = selected, let index = leaves.firstIndex(of: pane), leaves.count > 1
      else { return false }
      arrangePanes(layout.swapping(pane, leaves[(index + 1) % leaves.count]))
      focus(pane)
      return true
    case "terminal.movePaneToTab":
      guard let pane = selected, leaves.count > 1 else { return false }
      movePaneToOwnTab(pane)
      return true
    default: break
    }
    guard let console = terminal else { return false }
    let host = console.superview as? PaneView
    switch id {
    case "terminal.clear": console.clearHistory(nil)
    case "terminal.close":
      if inspector?.classicPane === host { inspector?.dismiss() }
      else if let selected { closePane(selected) }
    case "terminal.find": host?.search(true)
    case "terminal.nextCommand": console.nextCommand()
    case "terminal.previousCommand": console.previousCommand()
    case "terminal.scrollToBottom": console.scrollToLatest()
    case "terminal.selectAll": console.selectAll(nil)
    case "terminal.rename":
      guard let tab = tabs.active else { return false }
      perform(.rename, on: tab)
    case "terminal.writeMessage":
      guard here.permissions.contains("terminal:operate") || !live else { return false }
      showKeyboardTerminalMessage(console)
    default: return false
    }
    return true
  }

  private func showKeyboardTerminalMessage(_ console: TerminalView) {
    guard let window, window.attachedSheet == nil else { return }
    let form = SettingsForm(s, title: "Write message", verb: "Write", language: p.language)
    let editor = form.multiline("Terminal message")
    let write = { [weak console, weak self] (submit: Bool) in
      guard let console, let self, console.window === window, allowsWorkspaceOperation("terminal:operate") else { return }
      console.writeMessage(editor.string, submit: submit)
    }
    form.second = ("Send", { write(true) })
    form.present(on: window) {
      write(false)
      return nil
    }
  }

  @discardableResult
  func focusPane(dx: CGFloat, dy: CGFloat) -> Bool {
    guard leaves.count > 1, let selected, let layout = workspaceLayout,
      let initial = layout.frame(of: selected, in: bounds) else { return false }
    let candidates = leaves.compactMap { pane -> (Pane, CGFloat)? in
      guard pane != selected, let frame = layout.frame(of: pane, in: bounds) else { return nil }
      let x = frame.midX - initial.midX
      let y = frame.midY - initial.midY
      let forward = x * dx + y * dy
      guard forward > 0 else { return nil }
      return (pane, forward + 2 * abs(x * dy - y * dx))
    }
    if let best = candidates.min(by: { $0.1 < $1.1 }) { focus(best.0) }
    return true
  }
}

extension Conversation {
  func runComposerKeyboardCommand(_ id: String) -> Bool {
    switch id {
    case "composer.branch": branch.run?()
    case "composer.workspace", "composer.host": checkout.run?()
    case "composer.cycleHost": return cycleKeyboardComposerHost()
    case "composer.previousWorktree":
      guard draft.newChat != nil, case .ready(let branches) = draftBranches,
        let previous = branches.first(where: { !$0.current && $0.worktreePath != nil }) else { return false }
      selectDraftBranch(previous)
    case "composer.mode":
      guard permission.isEnabled, let showPermissions = permission.run else { return false }
      showPermissions()
    case "composer.stash":
      if canStashPrompt { stashPrompt() } else { showStash() }
    case "composer.sendAlternate":
      if followUpBehavior == .steer { submit(queue: true) }
      else if !steerDraft() { return false }
    case "composer.sendBackground":
      guard draft.newChat != nil, send.isEnabled, let workspace else { return false }
      let project = draft.newChat?.projectID
      submit { [weak workspace, weak self] in
        guard workspace?.focused === self else { return }
        workspace?.newChat(project)
      }
    case "composer.sendAndNewThread":
      guard send.isEnabled, let workspace else { return false }
      let project = draft.newChat?.projectID ?? workspace.current?.projectID
      submit { [weak workspace, weak self] in
        guard workspace?.focused === self else { return }
        workspace?.newChat(project)
      }
    case "composer.sendAndNextThread":
      guard send.isEnabled, let workspace else { return false }
      submit { [weak workspace, weak self] in
        guard workspace?.focused === self else { return }
        workspace?.cycleTab(1)
      }
    case "composer.effort": showModelMenu(focusThinking: true)
    case "composer.increaseEffort": changeKeyboardEffort(1)
    case "composer.decreaseEffort": changeKeyboardEffort(-1)
    case "composer.dictation":
      #if FOX_STORE
        window?.makeFirstResponder(editor)
        return NSApp.sendAction(NSSelectorFromString("startDictation:"), to: nil, from: editor)
      #else
        toggleDictation()
      #endif
    default: return false
    }
    return true
  }

  private func changeKeyboardEffort(_ direction: Int) {
    guard let selection = draft.selection, let model = currentModel,
      let option = model.options.first(where: { $0.role == "reasoning" || $0.id == "effort" }),
      let choices = option.options, !choices.isEmpty else { return }
    let previous = selection.options?.first(where: { $0.id == option.id })?.value ?? option.currentValue
    let index = choices.firstIndex { previous == .choice($0.id) } ?? 0
    let value = choices[min(choices.count - 1, max(0, index + direction))].id
    var options = selection.options ?? []
    options.removeAll { $0.id == option.id }
    options.append(ModelSetting(option.id, .choice(value)))
    changeModel(FoxModel(instanceId: selection.instanceId, model: selection.model, options: options))
  }

}
