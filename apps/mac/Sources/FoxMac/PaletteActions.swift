import AppKit
import FoxKit

private let palettePaneCommands = ["Changes", "FoxDB", "Split with Terminal", "Split with Browser"]

extension Workspace {
  func showCommandPalette() {
    closeMenusForSearch()
    overlay = false
    palette?.searchTask?.cancel()
    palette?.removeFromSuperview()
    let actions = commandPaletteActions().map(Self.withMenuNames)
    let view = Palette(s, actions, "Search commands, projects, and chats…")
    view.appearance = appearance
    view.centered = true
    view.dropChat = { [weak self] chat, point in self?.dropPaletteChat(chat, at: point) == true }
    view.dismiss = { [weak self] in self?.hidePalette() }
    view.search = { [weak self, weak view] query in
      guard let self, let view else { return }
      searchPalette(view, query: query)
    }
    choseInSearch = false
    view.used = { [weak self] item in
      self?.choseInSearch = true
      guard item.group == "Actions" else { return }
      Self.recentPaletteCommands.removeAll { $0 == item.title }
      Self.recentPaletteCommands.insert(item.title, at: 0)
    }
    view.canChangeShortcut = { [weak self] item in
      self?.here.permissions.contains("orchestration:operate") == true && self?.shortcutLabel(for: item) != nil
    }
    view.changeShortcut = { [weak self] item, key in await self?.changePaletteShortcut(item, key: key) ?? (nil, nil) }
    view.paneChanged = { [weak self, weak view] in
      guard let self, let view else { return }
      let actions = commandPaletteActions().map(Self.withMenuNames)
      view.replaceCommands(actions, more: paletteCommands(beside: actions))
    }
    palette = view
    view.more = paletteCommands(beside: actions)
    view.showResults(paletteHome(actions))
    addSubview(view)
    needsLayout = true
    window?.makeFirstResponder(view.field)
  }

  static var recentPaletteCommands = [String]()

  func paletteHome(_ actions: [Command]) -> [Command] {
    let current = commandChat?.id
    let waiting = Array(sidebar.attentionChats.filter { $0.id != current }.prefix(3))
    let shown = Set(waiting.map(\.id))
    let chats = waiting.map { chat in
      Command("Needs you", chat.title, icon: "exclamationmark.bubble", subtitle: projectName(of: chat), chatID: chat.id,
        image: chatMark(chat)) { [weak self] in
        self?.openPaletteChat(chat.id)
      }
    } + actions.filter { $0.group == "Recent chats" && !shown.contains($0.chatID ?? "") }.prefix(6)
    let commands = actions.filter { $0.group == "Actions" }
    let every = commands + paletteCommands(beside: actions)
    let usual = ["Add project", "Open settings", "Change theme"]
    let newChat = commands.first { $0.icon == "square.and.pencil" && $0.next == nil && $0.title != "New chat without a project" }
      ?? commands.first { $0.title == "New chat without a project" }
    var titles = Set([newChat?.title].compactMap { $0 })
    let recent = (Self.recentPaletteCommands + usual).filter { titles.insert($0).inserted }
      .compactMap { title in every.first { $0.title == title } }.prefix(4)
    return chats + [newChat].compactMap { $0 } + recent
  }

  private func chatMark(_ chat: Chat) -> NSImage? {
    projectMark(chat.projectID)
  }

  private func projectMark(_ id: String) -> NSImage? {
    shell.projects.first { $0.id == id }.map { ProjectMark.image($0, style: s) }
  }

  private func chatPlace(_ chat: Chat) -> String {
    let computer = hasSeveralComputers ? facts(for: chat.id).name ?? "" : ""
    return [projectName(of: chat), computer].filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private func projectName(of chat: Chat) -> String {
    shell.projects.first { $0.id == chat.projectID }?.name ?? ""
  }

  func shortcutLabel(for item: Command) -> String? {
    guard !item.key.isEmpty, let sharedKeybindings else { return nil }
    return KeyboardShortcutRows.resolved(sharedKeybindings).first { rule in
      guard let binding = rule.shortcut.binding else { return false }
      return binding.key == item.key.lowercased() && binding.flags == item.flags.rawValue
    }?.label
  }

  func changePaletteShortcut(_ item: Command, key: String, on host: (any KeyboardSettingsHost)? = nil) async -> (keys: String?, problem: String?) {
    func rows() -> [KeyboardShortcutRows.Row] {
      KeyboardShortcutRows.groups(config: sharedKeybindings, send: p.effectiveSendShortcut, search: "").flatMap(\.rows)
    }
    guard let host = host ?? server as? any KeyboardSettingsHost, let label = shortcutLabel(for: item),
      let row = rows().first(where: { $0.label == label }) else { return (nil, nil) }
    let taken = KeyboardShortcutRows.conflictLabels(for: key, when: row.when, excluding: row, rows: rows())
    guard taken.isEmpty else { return (nil, said("Used by %1$@", taken.joined(separator: ", "))) }
    do {
      try await host.saveSettingsKeybinding(.init(command: row.command, key: key, when: row.when.isEmpty ? nil : row.when),
        replacing: row.rule?.target)
      acceptKeybindings(try await host.settingsKeybindings().fillingMetadata(from: sharedKeybindings))
      owner?.installMenus()
      return (rows().first { $0.command == row.command }?.keyMarks.joined(), nil)
    } catch { return (nil, error.localizedDescription) }
  }

  func commandPaletteActions() -> [Command] {
    let group = "Actions"
    let projects = orderedSettingsProjects
    let project = commandChat.flatMap { chat in projects.first { $0.id == chat.projectID } }
    let active = project ?? projects.first { ComputerID.computer($0.id) == ComputerID.computer(hereID) }
    func menuAction(_ title: String, matching name: String, icon: String) -> Command? {
      commands.first { $0.title == name }.map { command in
        var item = Command(group, title, command.key, command.flags, icon: icon, command.run)
        item.writeBlock = { [weak self] in self?.chatCommandBlock(name) }
        return item
      }
    }

    var items: [Command] = []
    if selected != nil {
      items.append(Command(group, "Open beside...", icon: "rectangle.split.2x1", next: { [weak self] in
        self?.besidePaletteLevel() ?? Palette.Level(prompt: "Choose what to open beside", commands: [])
      }))
    }
    if leaves.count > 1, let zoom = menuAction("Zoom pane", matching: "Zoom Pane", icon: "arrow.up.left.and.arrow.down.right") {
      items.append(zoom)
    }
    items += paneCommands(group)
    if focused != nil {
      if let stop = menuAction("Stop", matching: "Stop", icon: "stop.fill") { items.append(stop) }
      if focused?.queuedSteer != nil || chatCommandBlock("Steer Queued Message") != nil,
        let steer = menuAction("Steer Queued Message", matching: "Steer Queued Message", icon: "arrow.turn.up.right")
      { items.append(steer) }
    }
    if let side = sideChatCommand(group) { items.append(side) }
    if leaves.count > 1, let tab = tabs.active, let keep = selected {
      items.append(Command(group, NativeStrings.text("Close other panes"), icon: "xmark.rectangle", searchTerms: "close all panels") {
        [weak self] in
        guard let self, tabs.layouts[tab]?.leaves.contains(keep) == true else { return }
        if tabs.active != tab { selectTab(tab) }
        focus(keep)
        closeOtherPanes()
      })
    }
    if selected != nil, leaves.count > 1 || paletteSplitSurface != nil {
      items.append(Command(group, "Split down", icon: "rectangle.split.1x2") { [weak self] in
        self?.splitPaletteWorkspaceDown()
      })
    }
    if here.connected, let active {
      items.append(Command(
        group, said("New chat in %1$@", active.name), "n", [.shift, .command],
        icon: "square.and.pencil", searchTerms: "new thread create draft"
      ) { [weak self] in self?.newChat(active.id) })
      items.append(Command(
        group, "New chat in...", icon: "square.and.pencil",
        searchTerms: "new thread project pick choose select", next: { [weak self] in
          let groups = self?.projectPickerGroups ?? []
          return Palette.Level(prompt: "Search projects…", commands: groups.compactMap { group -> Command? in
            guard let first = group.first else { return nil }
            if group.count == 1 {
              return Command("Projects", first.name, icon: "folder", image: self?.projectMark(first.id)) { [weak self] in
                self?.newChat(in: first)
              }
            }
            return Command("Projects", first.name, icon: "folder", image: self?.projectMark(first.id), next: { [weak self] in
              Palette.Level(prompt: "Choose a folder…", commands: group.map { project in
                Command("Folders", project.title, icon: "folder") { [weak self] in
                  self?.newChat(in: project)
                }
              })
            })
          }, empty: "No matching projects.")
        }))
    }
    if here.connected, let remote = hereServer as? RemoteServer {
      items.append(Command(group, "New chat without a project", "n", [.option, .command],
        icon: "square.dashed") { [weak self] in
        self?.openCreatedPaletteProject(remote) { try await remote.ensureScratchProject() }
      })
      items.append(Command(group, "New project", icon: "folder.badge.plus") { [weak self] in
        self?.startNewProject()
      })
      items.append(Command(group, "Clone repository…", icon: "arrow.down.to.line") { [weak self] in
        self?.showProjectPanel(step: .repository)
      })
      if let active, !isScratch(active) {
        let groupMembers = projectPickerGroups.first { $0.contains { $0.id == active.id } }?.map(\.project) ?? [active]
        let writable = groupMembers.filter { facts(for: $0.id).canOperate && commandServer(for: $0.id) is RemoteServer }
        let pinned = groupMembers.contains { $0.pinnedAt != nil }
        if !writable.isEmpty {
          items.append(Command(group, pinned ? "Unpin project" : "Pin project",
            icon: pinned ? "pin.slash" : "pin", subtitle: active.name) { [weak self] in
            Task { [weak self] in
              guard let self else { return }
              for member in writable {
                guard facts(for: member.id).canOperate, let server = commandServer(for: member.id) as? RemoteServer else { continue }
                do { try await server.updatePaletteProject(ComputerID.local(member.id), pinned: !pinned) }
                catch { report(error.localizedDescription) }
              }
            }
          })
        }
      }
    }
    if let conversation = focused {
      items += palettePromptLinkActions(conversation, project: focused?.draftProject ?? project)
      items += conversation.teamCommands(group)
    }
    if let browser = focusedBrowser {
      items.append(Command(group, "Find on page", "f", icon: "magnifyingglass") { [weak browser] in
        browser?.showFind()
      })
      items += browser.pageActions.filter { $0.enabled && $0.title != "Reload Without Cache" }.map {
        Command(group, $0.title, icon: $0.symbol, searchTerms: "browser web page cookies cache screenshot", $0.run)
      }
    } else if focused != nil, terminal == nil {
      items.append(Command(group, "Find in current chat", "f", icon: "magnifyingglass") {
        [weak self] in self?.commands.first { $0.title == "Find…" }?.run()
      })
    }
    if !terminals.isEmpty {
      items.append(Command(group, "Terminals", icon: "terminal", searchTerms: "blocked working idle done all computers", next: { [weak self] in
        self?.terminalListLevel() ?? Palette.Level(prompt: "Search terminals…", commands: [])
      }))
    }
    if let chat = commandChat, !chat.id.isEmpty, facts(for: chat.id).connected, let remote = commandServer(for: chat.id) as? RemoteServer {
      var share = Command(group, "Share with guest", icon: "person.badge.plus") { [weak self] in
        self?.sharePaletteChat(chat)
      }
      share.writeBlock = { [weak self] in self?.guestLinkBlock(chat.id) }
      if facts(for: chat.id).guestLinksEnabled != false { items.append(share) }

      if facts(for: chat.id).canOperate || chatWriteBlock(chat.id) != nil {
        var restart = Command(group, "Restart agent session", icon: "arrow.counterclockwise",
          searchTerms: "restart reset reload agent session skills plugins mcp") { [weak self] in
          guard let self, facts(for: chat.id).canOperate, chatWriteBlock(chat.id) == nil else { return }
          restartPaletteAgent(chat, server: remote, project: project)
        }
        restart.writeBlock = { [weak self] in self?.chatWriteBlock(chat.id) }
        items.append(restart)
      }
    }
    if here.connected, commandChat != nil, hereServer is RemoteServer {
      let searches = [
        Command(group, "Go to file", "p", icon: "doc.text.magnifyingglass",
          searchTerms: "open file file picker find file quick open") { [weak self] in
          self?.findProjectFile(fromCommands: true)
        },
        Command(group, "Search project contents", "f", [.shift, .command],
          icon: "text.magnifyingglass", searchTerms: "find in files grep content search") {
          [weak self] in self?.findProjectFile(contents: true, fromCommands: true)
        },
      ]
      items += searches.map {
        var item = $0
        item.replacesPalette = true
        return item
      }
    }
    if here.connected, let add = menuAction("Add project", matching: "Add Project…", icon: "folder.badge.plus") {
      items.append(add)
    }
    #if !FOX_STORE
      if forwardingTarget != nil {
        items.append(Command(group, "Forwarded ports", icon: "point.2.connected.trianglepath.dotted",
          searchTerms: "port forwarding tunnel localhost", next: { [weak self] in
            self?.forwardedPortsLevel() ?? Palette.Level(prompt: "Search forwarded ports…", commands: [])
          }))
      }
      if here.connected, hereServer is RemoteServer {
        items.append(Command(group, "Import", icon: "square.and.arrow.down",
          subtitle: "Projects and chats from Codex, Claude…") { [weak self] in
          self?.openWorkLibrary(.importing)
        })
      }
    #endif
    items += linkCommands
    items += paletteAppearanceActions
    items.append(Command(group, "Next agent that needs you", icon: "bell",
      searchTerms: "next agent waiting approval question needs you") { [weak self] in
      self?.openNextAttention()
    })
    if hasSeveralComputers {
      items.append(Command(group, NativeStrings.text("Choose where a new chat runs…"), icon: "desktopcomputer",
        searchTerms: "new chat computer host remote") { [weak self] in self?.askWhereToRun() })
    }
    items += sidebarViewCommands(group)
    items += conversationLookActions
    if var speed = speedAction, let chat = focused {
      speed.writeBlock = { [weak self, weak chat] in chat.flatMap { self?.chatWriteBlock($0.id) } }
      items.append(speed)
    }
    items.append(Command(group,
      p.paneHeadersOnHover == true ? "Always show pane headers" : "Show pane headers on hover",
      icon: "rectangle.topthird.inset.filled", searchTerms: "pane header title bar hover") { [weak self] in
        self?.changePaletteAppearance { $0.paneHeadersOnHover = $0.paneHeadersOnHover != true }
      })
    if let chat = commandChat {
      if let cycle = menuAction("Change Chat Detail", matching: "Change Chat Detail", icon: "text.alignleft") {
        items.append(cycle)
      }
      for level in ChatDetail.allCases where level != p.detail(of: chat.id) {
        items.append(Command(group, NativeStrings.text("Show") + ": " + NativeStrings.text(level.title), icon: "text.alignleft",
          searchTerms: "chat detail amount output steps thinking brief normal everything") { [weak self] in self?.setChatDetail(level) })
      }
      let look = p.appLook ?? .standard
      for style in AppLook.allCases where style != look {
        items.append(Command(group, NativeStrings.text("Style") + ": " + NativeStrings.text(style.title), icon: "textformat",
          searchTerms: "look terminal monospace standard font") { [weak self] in
            self?.changePaletteAppearance { $0.appLook = style }
          })
      }
      if focused?.savedPrompts != nil {
        items.append(Command(group, NativeStrings.text("Saved prompts"), icon: "text.bubble",
          searchTerms: "saved prompts save as prompt template snippet") { [weak self] in self?.focused?.showSavedPrompts() })
      }
      let muted = isTabMuted(.chat(chat.id))
      items.append(Command(group, muted ? "Unmute" : "Mute", icon: muted ? "bell" : "bell.slash") { [weak self] in
        self?.toggleTabMute(.chat(chat.id))
      })
    }
    #if !FOX_STORE
      if let app = owner?.root, let setup = app.localSetup, (hereServer as? RemoteServer) === setup.server {
        items.append(Command(group, "Open setup", icon: "list.bullet",
          subtitle: "Look, agents, permissions, projects and phone, step by step",
          searchTerms: "set up welcome tour guide onboarding first run getting started import"
        ) { [weak app] in app?.showFirstRun() })
      }
    #endif
    if let app = owner?.root {
      items.append(Command(group, "Show the walkthrough", icon: "figure.walk",
        searchTerms: "tour guide help getting started intro features") { [weak app] in app?.tour.startWalk() })
      items.append(Command(group, "See what else Fox can do", icon: "sparkles",
        searchTerms: "tour walkthrough help features cards learn") { [weak app] in app?.tour.openFromMenu() })
    }
    items.append(Command(group, "Open settings", ",", icon: "gearshape",
      searchTerms: "preferences configuration keybindings") { [weak self] in
      self?.owner?.root.showSettings()
    })
    if here.connected, owner?.root.destination != nil {
      items.append(Command(group, "Use Fox in another app (MCP)", icon: "link",
        searchTerms: "copy mcp server address connect") { [weak self] in
        self?.owner?.root.openSettings(.access, target: "MCP URL")
      })
    }
    #if !FOX_STORE
      let available = projects.filter { $0.archivedAt == nil && !isScratch($0) }
      let settingsProject = [project, active].compactMap { $0 }
        .first { candidate in available.contains { $0.id == candidate.id } } ?? available.first
      if let settingsProject, let app = owner?.root {
        items.append(Command(group, "Project settings", icon: "folder.badge.gearshape", subtitle: settingsProject.name) { [weak app] in
          app?.openSettings(.projects, project: settingsProject.id)
        })
      }
      if let chat = commandChat,
        (chat.runningHelperCount ?? 0) > 0 || shell.chats.contains(where: { $0.parentID == chat.id }) {
        items.append(Command(group, "Show helpers", icon: "person.2", searchTerms: "subagents workers agents group") { [weak self] in
          self?.showSubagents(of: chat.id)
        })
      }
    #endif
    let visits = owner?.root.recentPaletteChats ?? [:]
    let activeID = commandChat?.id
    let recent = shell.chats.filter { $0.id != activeID }.sorted {
      max($0.updatedAt, visits[$0.id] ?? .distantPast) > max($1.updatedAt, visits[$1.id] ?? .distantPast)
    }
    items += recent.prefix(9).map { chat in
      Command("Recent chats", chat.title, icon: "bubble.left", subtitle: projectName(of: chat), chatID: chat.id,
        image: chatMark(chat)) { [weak self] in
        self?.openPaletteChat(chat.id)
      }
    }
    return items
  }

  private func besidePaletteLevel() -> Palette.Level {
    let panes = palettePaneCommands.compactMap { title in
      commands.first { $0.title == title }.map { command in
        Command("Panes", command.title, command.key, command.flags, icon: "rectangle.split.2x1", command.run)
      }
    }
    let chats = shell.chats.filter { !leaves.contains(.chat($0.id)) }.map { chat in
      Command("Chats", chat.title, icon: "bubble.left", subtitle: markStyle(for: chat.id)?.summary ?? "") { [weak self] in
        self?.showPanel(.chat(chat.id))
      }
    }
    return Palette.Level(prompt: "Choose what to open beside", commands: panes + chats)
  }

  private var paletteSplitSurface: WorkspaceSplitSurface? {
    if here.permissions.contains("terminal:operate") { return .terminal }
    guard usesWorkspaceTabs else { return nil }
    return workspaceSplitSurfaces.first { $0 != .terminal && $0 != .linked && canPresentWorkspaceSurface($0) }
  }

  private func splitPaletteWorkspaceDown() {
    guard let id = tabs.active else { return }
    if leaves.count == 1, let surface = paletteSplitSurface {
      if surface == .terminal {
        addTerminal(down: true)
        return
      }
      openWorkspaceSurface(surface)
    }
    if case .split(let divider, _, let ratio, let top, let bottom) = tabs.layout {
      tabs.replace(id, with: .split(divider, true, ratio, top, bottom))
      zoomed = nil
      displayTab()
      focus(selected)
    }
  }

  func rememberRecentPaletteChat(_ id: String) {
    guard let app = owner?.root else { return }
    app.recentPaletteChats[id] = .now
    if app.recentPaletteChats.count > 48,
      let oldest = app.recentPaletteChats.min(by: { $0.value < $1.value })?.key {
      app.recentPaletteChats[oldest] = nil
    }
  }

  private func openPaletteChat(_ id: String, archivedTitle: String? = nil, message: String? = nil) {
    if let archivedTitle { owner?.root.archivedPaletteChats[id] = archivedTitle }
    open(id)
    if let message {
      let apps = owner.map { [$0.root] + $0.root.children } ?? []
      let pane = Pane.chat(id)
      let chat = (panes[pane]?.content as? Conversation)
        ?? apps.lazy.compactMap { $0.workspace.panes[pane]?.content as? Conversation }.first
      chat?.transcript.revealMessage(message)
    }
  }

  var conversationLookActions: [Command] {
    let amount = p.chatDetail ?? .brief, style = p.appLook ?? .standard
    let amounts: [(ChatDetail, String, String)] = [
      (.brief, "Answer first", "Steps folded in one line"), (.normal, "Every step", "Everything in order, open"),
      (.everything, "Full output", "Steps, thinking and terminal output"),
    ]
    return [
      Command("Actions", NativeStrings.text("Text in the conversation"), icon: "text.alignleft",
        subtitle: amounts.first { $0.0 == amount }.map { NativeStrings.text($0.1) } ?? "",
        searchTerms: "amount detail answer first every step full output brief normal everything activity",
        valueName: "Text", next: { [weak self] in
          Palette.Level(prompt: "Text in the conversation", commands: amounts.map { value, title, detail in
            Command("Text in the conversation", NativeStrings.text(title), icon: "text.alignleft",
              subtitle: NativeStrings.text(detail), checked: value == amount) { [weak self] in
              self?.changePaletteAppearance { $0.chatDetail = value }
            }
          })
        }),
      Command("Actions", NativeStrings.text("Style of the conversation"), icon: "textformat",
        subtitle: NativeStrings.text(style.title), searchTerms: "standard monospace terminal look",
        valueName: "Style", next: { [weak self] in
          Palette.Level(prompt: "Style of the conversation", commands: AppLook.allCases.map { value in
            Command("Style of the conversation", NativeStrings.text(value.title), icon: "textformat",
              checked: value == style) { [weak self] in
              self?.changePaletteAppearance { $0.appLook = value }
            }
          })
        }),
    ]
  }

  private var paletteAppearanceActions: [Command] {
    let themes = Look.settingsChoices + (p.customThemes ?? []).map(\.look)
    func themeAction(_ title: String, slot: Mode) -> Command {
      Command("Actions", title, icon: "paintpalette", valueName: slot == .system ? "Theme" : "", next: { [weak self] in
        let items = themes.filter {
          slot == .system || (slot == .light ? $0.light != nil : $0.dark != nil)
        }.map { look in
          let chosen = slot == .system ? self?.p.look == look : self?.p.theme(for: slot) == look
          return Command(ThemePicker.groupTitle(look.group), look.label, icon: "paintpalette", subtitle: chosen ? "Current" : "", checked: chosen,
            image: look.swatch(dark: slot == .dark || slot == .system && self?.s.dark == true)) { [weak self] in
            self?.changePaletteAppearance { $0.chooseTheme(look, for: slot) }
          }
        }
        return Palette.Level(prompt: "Search themes", commands: items, empty: "No matching themes.")
      })
    }
    var actions = [
      themeAction("Change theme", slot: .system),
      themeAction("Change light theme", slot: .light),
      themeAction("Change dark theme", slot: .dark),
      Command("Actions", "Change appearance", icon: "circle.lefthalf.filled", valueName: "Appearance", next: { [weak self] in
        Palette.Level(prompt: "Search appearance…", commands: Mode.allCases.map { mode in
          Command("Change appearance", mode.rawValue, icon: "circle.lefthalf.filled", checked: self?.p.mode == mode) { [weak self] in
            self?.changePaletteAppearance { $0.mode = mode }
          }
        })
      }),
    ]
    if !p.look.hasModes, p.lightTheme == nil, p.darkTheme == nil { actions.removeLast() }
    actions.append(Command("Actions", "Theme editor", icon: "paintbrush") { [weak self] in
      _ = self?.runKeyboardCommand("themeEditor.toggle")
    })
    return actions
  }

  func changePaletteAppearance(_ change: (inout Preferences) -> Void) {
    let root = owner?.root
    let settings = root?.preferences?.contentView as? Settings ?? Settings(root?.workspace ?? self)
    settings.change(change)
  }

  func resumeWorkspaceTerminal(chat: String, terminal: String) {
    if terminal == TerminalRef.chatProgram { showProgram(of: chat); return }
    let pane = Pane.terminal(chat, terminal)
    if !usesWorkspaceTabs {
      open(chat)
      showPanel(pane)
      return
    }
    if let existing = tabs.containing(pane) {
      tabs.remember(pane, in: existing)
      selectTab(existing)
    } else {
      tabs.insert(.pane(pane))
      zoomed = nil
      displayTab()
      focus(pane)
    }
  }

  var speedAction: Command? {
    guard let chat = focused, chat.online, let selection = chat.draft.selection,
      let model = chat.modelProvider(selection.instanceId)?.pickerModel(selection.model) else { return nil }
    guard let option = model.speedOption else {
      return Command("Actions", NativeStrings.text("Speed"), icon: "bolt", subtitle: NativeStrings.text("Standard only"),
        searchTerms: "speed fast") { [weak chat] in chat?.showModelMenu() }
    }
    let current = option.value(in: selection)
    let commands: [Command] = option.pickerValues.map { value in
      let detail = value.speedDetail.map { NativeStrings.text($0) } ?? ""
      return Command("Speed", NativeStrings.text(value.label), icon: "bolt", subtitle: detail, checked: current == value.value) { [weak chat] in
        guard let chat, let chosen = chat.draft.selection, chosen.pickerKey == selection.pickerKey else { return }
        chat.changeModel(chosen.setting(option.id, to: value.value))
      }
    }
    return Command("Actions", NativeStrings.text("Speed"), icon: "bolt", subtitle: model.speedWords(selection),
      searchTerms: "speed fast standard service tier", valueName: "Speed", next: { Palette.Level(prompt: "Speed", commands: commands) })
  }

  func modelValues(_ phrase: String) -> [Command] {
    guard let chat = focused, chat.online, phrase.count >= 2 else { return [] }
    let agent = chat.draft.newChat == nil ? chat.draft.selection?.instanceId : nil
    return ModelPickerCatalog(providers: chat.catalog).entries.filter { entry in
      entry.available && entry.model.isLegacy != true && (agent == nil || entry.provider.instanceId == agent)
        && (PaletteMatch.rank(entry.model.name, phrase) ?? PaletteMatch.last) < 5
    }.map { entry in
      var item = Command("Actions", NativeStrings.text("Model") + ": " + entry.model.name, icon: "cpu", subtitle: entry.provider.title,
        checked: chat.draft.selection.map { $0.instanceId == entry.provider.instanceId && $0.model == entry.model.slug } ?? false) {
        [weak chat] in chat?.changeModel(FoxModel(instanceId: entry.provider.instanceId, model: entry.model.slug))
      }
      item.writeBlock = { [weak self, weak chat] in chat.flatMap { self?.chatWriteBlock($0.id) } }
      return item
    }
  }

  private func searchPalette(_ view: Palette, query: String) {
    view.searchTask?.cancel()
    let phrase = query.trimmingCharacters(in: .whitespacesAndNewlines)
    let local = view.matching(phrase).filter { $0.group != "Recent chats" }
    guard !phrase.isEmpty else {
      view.showResults(paletteHome(view.matching("")))
      return
    }
    let visits = owner?.root.recentPaletteChats ?? [:]
    let chats = shell.chats.filter { PaletteMatch.rank($0.title, phrase) != nil }.sorted {
      max($0.updatedAt, visits[$0.id] ?? .distantPast) > max($1.updatedAt, visits[$1.id] ?? .distantPast)
    }
    let titleResults = chats.map { chat in
      Command("Chats", chat.title, icon: "bubble.left", subtitle: chatPlace(chat), chatID: chat.id, image: chatMark(chat)) { [weak self] in
        self?.openPaletteChat(chat.id)
      }
    }
    let open = (owner?.root.preferences as? SettingsWindow)?.settings
    let settings = Settings.searchResults(phrase, keybindings: sharedKeybindings, localized: true, terminals: owner?.offersTerminals != false).filter {
      open?.pageIsAvailable($0.page) != false
    }.map { item in
        Command("Settings", item.title, icon: item.page.icon, subtitle: item.page.rawValue) {
          [weak self] in self?.owner?.root.openSettings(item.page, target: item.row)
        }
      }
    let projects = orderedSettingsProjects.filter { project in
      guard project.archivedAt == nil, facts(for: project.id).connected else { return false }
      return PaletteMatch.rank(project.name, phrase) != nil
    }.map { project in
      Command("Projects", said("New chat in %1$@", project.name), icon: "folder", subtitle: markStyle(for: project.id)?.summary ?? "",
        image: ProjectMark.image(project, style: s)) { [weak self] in
        self?.newChat(project.id)
      }
    }
    let projectTitles = Set(projects.map(\.title))
    let results = (Palette.ranked(
      local.filter { !projectTitles.contains($0.title) } + view.further(phrase) + Palette.values(view.values, matching: phrase) + modelValues(phrase)
        + terminalResults(phrase) + titleResults + projects + settings, for: phrase) + helpResults(phrase)).reduce(into: [Command]()) { rows, item in
      if item.group != "Actions" || !rows.contains(where: { $0.group == "Actions" && $0.title == item.title }) { rows.append(item) }
    }
    guard phrase.count >= 2, let search = historySearch(older: false) else {
      view.showResults(results, empty: "No matching results.")
      return
    }
    view.showResults(results, empty: "Searching chat messages…")
    let knownTitles = Dictionary(shell.chats.map { ($0.id, $0.title) }, uniquingKeysWith: { first, _ in first })
    let titleIDs = Set(chats.map(\.id))
    let remotes = places.filter(\.facts.connected).compactMap {
      server(for: ComputerID.any($0.id)) as? RemoteServer
    }
    let archive = view.archive ?? Task { await Self.archivedChats(on: remotes) }
    view.archive = archive
    view.searchTask = Task { [weak self, weak view] in
      do {
        try await Task.sleep(for: .milliseconds(150))
        async let history = search(String(phrase.prefix(200)))
        let matches = try await history
        let archived = await archive.value
        try Task.checkCancellation()
        let archivedTitles = Dictionary(archived.map { ($0.id, $0.title) }, uniquingKeysWith: { first, _ in first })
        let archivedResults = archived.filter { chat in
          PaletteMatch.rank(chat.title, phrase) != nil
        }.map { chat in
          Command("Archived chats", chat.title, icon: "archivebox") { [weak self] in
            self?.openPaletteChat(chat.id, archivedTitle: chat.title)
          }
        }
        let messages = matches.compactMap { hit -> Command? in
          let archivedTitle = archivedTitles[hit.threadId]
          guard let title = knownTitles[hit.threadId] ?? archivedTitle,
            hit.messageId != nil || !titleIDs.contains(hit.threadId) else {
            return nil
          }
          return Command("In messages", title, icon: "text.bubble", subtitle: hit.snippet) {
            [weak self] in
            self?.openPaletteChat(hit.threadId, archivedTitle: archivedTitle, message: hit.messageId)
          }
        }
        view?.append(messages + archivedResults, empty: "No matching results.")
      } catch {
        guard !Task.isCancelled else { return }
        view?.append([], empty: "Couldn't search chat messages.")
      }
    }
  }

  private nonisolated static func archivedChats(on remotes: [RemoteServer]) async -> [SavedChat] {
    await withTaskGroup(of: [SavedChat].self) { group in
      for remote in remotes { group.addTask { (try? await remote.archivedChats()) ?? [] } }
      return await group.reduce(into: []) { $0 += $1 }
    }
  }

  private func openCreatedPaletteProject(
    _ remote: RemoteServer, create: @escaping () async throws -> String
  ) {
    Task { [weak self] in
      guard let self else { return }
      do {
        let id = ComputerID.join(remote.markedComputer, ComputerID.local(try await create()))
        if !shell.projects.contains(where: { $0.id == id }) {
          var stream = remote.shell().makeAsyncIterator()
          guard let state = try await stream.next(),
            let project = state.projects.first(where: { $0.id == id }) else {
            report("The project was created. Refresh projects before opening a chat.")
            return
          }
          if !shell.projects.contains(where: { $0.id == id }) { shell.projects.append(project) }
        }
        openAddedProject(id)
      } catch { report(error.localizedDescription) }
    }
  }

  static func suggestedClonePath(_ remote: String, base: String?, grouped: Bool) -> String {
    let value = remote.contains("://") ? remote : "ssh://" + remote.replacingOccurrences(of: ":", with: "/")
    guard let url = URL(string: value), let host = url.host else { return "" }
    let parts = url.path.split(separator: "/").map(String.init)
    guard let last = parts.last else { return "" }
    let name = last.hasSuffix(".git") ? String(last.dropLast(4)) : last
    let prefix = base.flatMap { $0.isEmpty ? nil : $0 } ?? "~/"
    let safe: (String) -> Bool = { !$0.isEmpty && $0 != "." && $0 != ".." && !$0.contains("\\") }
    let relative = grouped ? [host] + parts.dropLast() + [name] : [name]
    guard relative.allSatisfy(safe) else { return "" }
    return prefix + (prefix.hasSuffix("/") ? "" : "/") + relative.joined(separator: "/")
  }

  func guestLinkBlock(_ id: String) -> String? {
    if let reason = chatWriteBlock(id) { return reason }
    guard live, !facts(for: id).permissions.isSuperset(of: ["access:write", "orchestration:read"]) else { return nil }
    return NativeStrings.text("This connection cannot create guest links.")
  }

  func sharePaletteChat(_ chat: Chat) {
    guard facts(for: chat.id).connected, facts(for: chat.id).guestLinksEnabled != false,
      let remote = commandServer(for: chat.id) as? RemoteServer else { return }
    sharePaletteChat(chat, via: remote)
  }

  func sharePaletteChat(_ chat: Chat, via remote: RemoteServer, copy: ((URL) -> Void)? = nil) {
    guard guestLinkBlock(chat.id) == nil else { return }
    let id = ComputerID.local(chat.id)
    func status() async -> GuestLinkStatus {
      do { return try await remote.guestShare(id) == nil ? .closed : .open }
      catch { return .unknown }
    }
    Task { [weak self] in
      let current = await status()
      self?.askToShare(chat, status: current, check: status, copy: copy ?? Self.copyLink) {
        try await remote.createGuestLink(for: id)
      }
    }
  }

  enum GuestLinkStatus {
    case closed, open, unknown

    var warning: String {
      switch self {
      case .closed: "The link works once and expires in 24 hours."
      case .open: "A new link ends the current one."
      case .unknown: "Could not check the guest link. A link may already be open. A new link ends it."
      }
    }
  }

  func askToShare(_ chat: Chat, status: GuestLinkStatus, check: @escaping () async -> GuestLinkStatus,
    copy: @escaping (URL) -> Void, create: @escaping () async throws -> URL
  ) {
    guard let window, window.attachedSheet == nil else { return }
    let message = ["The guest sees the chat as you do, including command output and the agent's reasoning. Each message they send waits for you.",
      status.warning].map { said($0) }.joined(separator: " ")
    GeneralDialog.ask(s, title: said("Share “%1$@” with a guest?", chat.title), message: message, symbol: "person.badge.plus",
      buttons: [("Cancel", .cancel), ("Create link", .primary)]) { [weak self] pressed in
      guard pressed == 1 else { return }
      Task { [weak self] in
        guard let self, guestLinkBlock(chat.id) == nil else { return }
        let current = await check()
        guard guestLinkBlock(chat.id) == nil else { return }
        if current != status, current == .unknown || status == .closed {
          askToShare(chat, status: current, check: check, copy: copy, create: create)
          return
        }
        do {
          copy(try await create())
          report("Guest link copied.", in: chat.id)
        } catch { report(error.localizedDescription, in: chat.id) }
      }
    }.present(on: window)
  }

  private static func copyLink(_ url: URL) {
    SourceList.copy(url.absoluteString)
  }

  private func dropPaletteChat(_ id: String, at screenPoint: NSPoint) -> Bool {
    guard usesWorkspaceTabs, let window, let source = dragSource(chat: id) else { return false }
    hidePalette()
    return drop(source, at: window.convertPoint(fromScreen: screenPoint))
  }
}
