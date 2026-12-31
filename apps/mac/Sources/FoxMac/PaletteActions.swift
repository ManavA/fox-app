import AppKit
import FoxKit

private let palettePaneCommands = ["Changes", "FoxDB", "Split with Terminal", "Split with Browser"]

extension Workspace {
  func showCommandPalette() {
    overlay = false
    palette?.searchTask?.cancel()
    palette?.removeFromSuperview()
    let actions = commandPaletteActions()
    let view = Palette(s, actions, "Search commands, projects, and chats…")
    view.appearance = appearance
    view.centered = true
    view.dropChat = { [weak self] chat, point in self?.dropPaletteChat(chat, at: point) == true }
    view.dismiss = { [weak self] in self?.hidePalette() }
    view.search = { [weak self, weak view] query in
      guard let self, let view else { return }
      searchPalette(view, query: query)
    }
    view.used = { item in
      guard item.group == "Actions" else { return }
      Self.recentPaletteCommands.removeAll { $0 == item.title }
      Self.recentPaletteCommands.insert(item.title, at: 0)
    }
    view.canChangeShortcut = { [weak self] item in self?.shortcutLabel(for: item) != nil }
    view.changeShortcut = { [weak self] item in
      guard let self, let label = shortcutLabel(for: item) else { return }
      owner?.root.openSettings(.keyboard, target: label)
    }
    palette = view
    view.showResults(paletteHome(actions))
    addSubview(view)
    needsLayout = true
    window?.makeFirstResponder(view.field)
  }

  static var recentPaletteCommands = [String]()

  func paletteHome(_ actions: [Command]) -> [Command] {
    let current = contextChat?.id
    let waiting = Array(shell.chats.filter { $0.status == .needsYou && $0.archivedAt == nil && $0.id != current }.prefix(3))
    let shown = Set(waiting.map(\.id))
    let chats = waiting.map { chat in
      Command("Needs you", chat.title, icon: "exclamationmark.bubble", subtitle: projectName(of: chat), chatID: chat.id) { [weak self] in
        self?.openPaletteChat(chat.id)
      }
    } + actions.filter { $0.group == "Recent chats" && !shown.contains($0.chatID ?? "") }.prefix(6)
    let commands = actions.filter { $0.group == "Actions" }
    let usual = ["Add project", "Open settings", "Change theme"]
    let newChat = commands.first { $0.title.hasPrefix("New chat in ") && $0.next == nil }
      ?? commands.first { $0.title == "New chat without a project" }
    var titles = Set([newChat?.title].compactMap { $0 })
    let recent = (Self.recentPaletteCommands + usual).filter { titles.insert($0).inserted }
      .compactMap { title in commands.first { $0.title == title } }.prefix(4)
    return chats + [newChat].compactMap { $0 } + recent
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

  func commandPaletteActions() -> [Command] {
    let group = "Actions"
    let projects = orderedSettingsProjects
    let active = projects.first { $0.id == contextChat?.projectID } ?? projects.first
    func menuAction(_ title: String, matching name: String, icon: String) -> Command? {
      commands.first { $0.title == name }.map {
        Command(group, title, $0.key, $0.flags, icon: icon, $0.run)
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
    if selected != nil, leaves.count > 1 || here.permissions.contains("terminal:operate") {
      items.append(Command(group, "Split down", icon: "rectangle.split.1x2") { [weak self] in
        self?.splitPaletteWorkspaceDown()
      })
    }
    if here.connected, let active {
      items.append(Command(
        group, "New chat in " + active.name, "n", [.shift, .command],
        icon: "square.and.pencil", searchTerms: "new thread create draft"
      ) { [weak self] in self?.newChat(active.id) })
      items.append(Command(
        group, "New chat in...", icon: "square.and.pencil",
        searchTerms: "new thread project pick choose select", next: { [weak self] in
          let groups = self?.projectPickerGroups ?? []
          return Palette.Level(prompt: "Search projects…", commands: groups.compactMap { group in
            guard let first = group.first else { return nil }
            if group.count == 1 {
              return Command("Projects", first.name, icon: "folder") { [weak self] in
                self?.newChat(in: first)
              }
            }
            return Command("Projects", first.name, icon: "folder", next: { [weak self] in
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
        self?.showProjectPanel(step: .newProject)
      })
      items.append(Command(group, "Clone repository…", icon: "arrow.down.to.line") { [weak self] in
        self?.showProjectPanel(step: .repository)
      })
      if let chat = contextChat, !chat.id.isEmpty {
        items.append(Command(group, "Share with guest", icon: "person.badge.plus") { [weak self] in
          self?.sharePaletteChat(chat, via: remote)
        })
        if here.permissions.contains("orchestration:operate") {
          items.append(Command(group, "Restart agent session", icon: "arrow.counterclockwise",
            searchTerms: "restart reset reload agent session skills plugins mcp") { [weak self] in
            self?.restartPaletteAgent(chat, server: remote, project: active)
          })
        }
      }
      if let active, here.permissions.contains("orchestration:operate") {
        let pinned = active.pinnedAt != nil
        items.append(Command(group, pinned ? "Unpin project" : "Pin project",
          icon: pinned ? "pin.slash" : "pin", subtitle: active.name) { [weak self] in
          Task { [weak self] in
            do { try await remote.updatePaletteProject(active.id, pinned: !pinned) }
            catch { self?.report(error.localizedDescription) }
          }
        })
      }
    }
    if let conversation = focused ?? primary {
      items += palettePromptLinkActions(conversation, project: active)
    }
    if let browser = focusedBrowser {
      items.append(Command(group, "Find on page", "f", icon: "magnifyingglass") { [weak browser] in
        browser?.showFind()
      })
    } else if focused != nil, terminal == nil {
      items.append(Command(group, "Find in current chat", "f", icon: "magnifyingglass") {
        [weak self] in self?.commands.first { $0.title == "Find…" }?.run()
      })
    }
    if !terminals.isEmpty {
      items.append(Command(group, "Terminals", icon: "terminal", next: { [weak self] in
        let items = self?.terminals.map { info in
          Command("Terminals", info.label, icon: "terminal") { [weak self] in
            self?.resumeWorkspaceTerminal(chat: info.threadId, terminal: info.terminalId)
          }
        } ?? []
        return Palette.Level(prompt: "Search terminals…", commands: items)
      }))
    }
    if here.connected, contextChat != nil, hereServer is RemoteServer {
      items += [
        Command(group, "Go to file", "p", icon: "doc.text.magnifyingglass",
          searchTerms: "open file file picker find file quick open") { [weak self] in
          self?.findProjectFile(fromCommands: true)
        },
        Command(group, "Search project contents", "f", [.shift, .command],
          icon: "text.magnifyingglass", searchTerms: "find in files grep content search") {
          [weak self] in self?.findProjectFile(contents: true, fromCommands: true)
        },
      ]
    }
    if here.connected, let add = menuAction("Add project", matching: "Add Project…", icon: "folder.badge.plus") {
      items.append(add)
    }
    #if !FOX_STORE
      if here.connected, let remote = hereServer as? RemoteServer, here.permissions.contains("terminal:operate"),
        let app = owner?.root, let host = here.destination?.base.host,
        !["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)
      {
        items.append(Command(group, "Forwarded ports", icon: "point.2.connected.trianglepath.dotted",
          searchTerms: "port forwarding tunnel localhost", next: { [weak self, weak app] in
            self?.hereForwards?.level {
              self?.prompt("Forward a port", "Enter a loopback port on the connected computer.",
                submit: "Forward") { [weak self, weak app] input in
                guard let port = UInt16(input), port > 0 else {
                  self?.report("Enter a port from 1 to 65535.")
                  return
                }
                Task { [weak self, weak app] in
                  guard let self, here.connected, (try? await remote.previewTunnelAllowed()) == true else {
                    self?.report("The preview tunnel is unavailable on this computer.")
                    return
                  }
                  self.hereForwards?.start(port, server: remote) { [weak self] message in self?.report(message) }
                }
              }
            } ?? Palette.Level(prompt: "Forwarded ports", commands: [])
          }))
      }
      if here.connected, hereServer is RemoteServer {
        items.append(Command(group, "Import", icon: "square.and.arrow.down",
          subtitle: "Projects and chats from Codex, Claude…") { [weak self] in
          self?.openWorkLibrary(.importing)
        })
      }
    #endif
    items += paletteAppearanceActions
    items.append(Command(group, "Next agent that needs you", icon: "bell",
      searchTerms: "next agent waiting approval question needs you") { [weak self] in
      guard let self else { return }
      if let next = shell.chats.first(where: { $0.status == .needsYou && $0.id != current?.id }) {
        open(next.id)
      } else {
        report("No agent needs you")
      }
    })
    if hasSeveralComputers {
      items.append(Command(group, NativeStrings.text("Choose where a new chat runs…"), icon: "desktopcomputer",
        searchTerms: "new chat computer host remote") { [weak self] in self?.askWhereToRun() })
    }
    items.append(Command(group,
      p.sidebarAgentsByState == true ? "Stop listing agents by state" : "List agents by state",
      icon: "list.bullet", searchTerms: "agents by state needs you sidebar") { [weak self] in
        self?.changePaletteAppearance { $0.sidebarAgentsByState = $0.sidebarAgentsByState != true }
      })
    items.append(Command(group,
      p.boringSidebarEnabled == true ? "Stop grouping chats by project" : "Group chats by project",
      icon: "folder", searchTerms: "sidebar group project folders") { [weak self] in
        self?.changePaletteAppearance { $0.boringSidebarEnabled = $0.boringSidebarEnabled != true }
      })
    items += conversationLookActions
    if let chat = contextChat {
      let muted = isTabMuted(.chat(chat.id))
      items.append(Command(group, muted ? "Unmute" : "Mute", icon: muted ? "bell" : "bell.slash") { [weak self] in
        self?.toggleTabMute(.chat(chat.id))
      })
    }
    #if !FOX_STORE
      if let app = owner?.root, app.localSetup != nil {
        items.append(Command(group, "Open setup", icon: "list.bullet",
          subtitle: "Look, agents, permissions, projects and phone, step by step",
          searchTerms: "set up welcome tour guide onboarding first run getting started import"
        ) { [weak app] in app?.showFirstRun() })
      }
    #endif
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
      if let active, contextChat != nil, let app = owner?.root {
        items.append(Command(group, "Project settings", icon: "folder.badge.gearshape") { [weak app] in
          app?.openSettings(.projects, project: active.id)
        })
      }
      if contextChat != nil, here.permissions.contains("filesystem:read"), hereServer is RemoteServer {
        items.append(Command(group, "Open Fox", icon: "point.3.connected.trianglepath.dotted",
          searchTerms: "foxdb ready callers tests code graph memory panel") { [weak self] in
          self?.inspectDatabase()
        })
      }
      if let chat = contextChat, shell.chats.contains(where: { $0.parentID == chat.id }) {
        items.append(Command(group, "Show subagents", icon: "person.2", next: { [weak self] in
          let children = self?.shell.chats.filter { $0.parentID == chat.id } ?? []
          return Palette.Level(prompt: "Search subagents…", commands: children.map { child in
            Command("Subagents", child.title, icon: "person.crop.circle", chatID: child.id) { [weak self] in
              self?.openSideThread(child.id)
            }
          })
        }))
      }
    #endif
    let visits = owner?.root.recentPaletteChats ?? [:]
    let activeID = contextChat?.id
    let recent = shell.chats.filter { $0.id != activeID }.sorted {
      max($0.updatedAt, visits[$0.id] ?? .distantPast) > max($1.updatedAt, visits[$1.id] ?? .distantPast)
    }
    items += recent.prefix(9).map { chat in
      Command("Recent chats", chat.title, icon: "bubble.left", subtitle: projectName(of: chat), chatID: chat.id) { [weak self] in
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

  private func splitPaletteWorkspaceDown() {
    guard let id = tabs.active else { return }
    if case .split(let divider, _, let ratio, let top, let bottom) = tabs.layout {
      tabs.replace(id, with: .split(divider, true, ratio, top, bottom))
      zoomed = nil
      displayTab()
      focus(selected)
    } else { addTerminal(down: true) }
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
    let amount = p.chatDetail ?? .normal, style = p.appLook ?? .standard
    let amounts: [(ChatDetail, String, String)] = [
      (.brief, "Answer first", "Steps folded in one line"), (.normal, "Every step", "Everything in order, open"),
      (.everything, "Full output", "Steps, thinking and terminal output"),
    ]
    return [
      Command("Actions", NativeStrings.text("Text in the conversation"), icon: "text.alignleft",
        subtitle: amounts.first { $0.0 == amount }.map { NativeStrings.text($0.1) } ?? "",
        searchTerms: "amount detail answer first every step full output brief normal everything activity",
        next: { [weak self] in
          Palette.Level(prompt: "Text in the conversation", commands: amounts.map { value, title, detail in
            Command("Text in the conversation", NativeStrings.text(title), icon: "text.alignleft",
              subtitle: NativeStrings.text(detail), checked: value == amount) { [weak self] in
              self?.changePaletteAppearance { $0.chatDetail = value }
            }
          })
        }),
      Command("Actions", NativeStrings.text("Style of the conversation"), icon: "textformat",
        subtitle: NativeStrings.text(style.title), searchTerms: "standard monospace terminal look",
        next: { [weak self] in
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
      Command("Actions", title, icon: "paintpalette", next: { [weak self] in
        let items = themes.filter {
          slot == .system || (slot == .light ? $0.light != nil : $0.dark != nil)
        }.map { look in
          Command(look.group, look.label, icon: "paintpalette") { [weak self] in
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
      Command("Actions", "Change appearance", icon: "circle.lefthalf.filled", next: { [weak self] in
        Palette.Level(prompt: "Search appearance…", commands: Mode.allCases.map { mode in
          Command("Change appearance", mode.rawValue, icon: "circle.lefthalf.filled") { [weak self] in
            self?.changePaletteAppearance { $0.mode = mode }
          }
        })
      }),
    ]
    if !p.look.hasModes, p.lightTheme == nil, p.darkTheme == nil { actions.removeLast() }
    actions.append(Command("Actions", "Theme editor", icon: "paintbrush") { [weak self] in
      guard let app = self?.owner?.root else { return }
      app.openSettings(.appearance)
      (app.preferences?.contentView as? Settings)?.editNativeTheme()
    })
    return actions
  }

  func changePaletteAppearance(_ change: (inout Preferences) -> Void) {
    let root = owner?.root
    let settings = root?.preferences?.contentView as? Settings ?? Settings(root?.workspace ?? self)
    settings.change(change)
  }

  func resumeWorkspaceTerminal(chat: String, terminal: String) {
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

  private func searchPalette(_ view: Palette, query: String) {
    view.searchTask?.cancel()
    let phrase = query.trimmingCharacters(in: .whitespacesAndNewlines)
    let local = view.matching(phrase).filter { $0.group != "Recent chats" }
    guard !phrase.isEmpty else {
      view.showResults(paletteHome(view.matching("")))
      return
    }
    let chats = shell.chats.filter { chat in
      phrase.split(whereSeparator: \.isWhitespace).allSatisfy {
        chat.title.localizedStandardContains(String($0))
      }
    }
    let titleResults = chats.map { chat in
      Command("Chats", chat.title, icon: "bubble.left", subtitle: markStyle(for: chat.id)?.summary ?? "", chatID: chat.id) { [weak self] in
        self?.openPaletteChat(chat.id)
      }
    }
    let settings = Settings.searchResults(phrase, keybindings: sharedKeybindings).map { item in
        Command("Settings", item.title, icon: item.page.icon, subtitle: item.page.rawValue) {
          [weak self] in self?.owner?.root.openSettings(item.page, target: item.row)
        }
      }
    let projects = orderedSettingsProjects.filter { project in
      guard project.archivedAt == nil, facts(for: project.id).connected else { return false }
      return phrase.split(whereSeparator: \.isWhitespace).allSatisfy {
        project.name.localizedStandardContains(String($0))
      }
    }.map { project in
      Command("Projects", "New chat in " + project.name, icon: "folder", subtitle: markStyle(for: project.id)?.summary ?? "") { [weak self] in
        self?.newChat(project.id)
      }
    }
    let projectTitles = Set(projects.map(\.title))
    let results = Palette.ranked(
      local.filter { !projectTitles.contains($0.title) } + titleResults + projects + settings, for: phrase)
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
    view.searchTask = Task { [weak self, weak view] in
      do {
        try await Task.sleep(for: .milliseconds(150))
        async let history = search(String(phrase.prefix(200)))
        async let archive = Self.archivedChats(on: remotes)
        let matches = try await history
        let archived = await archive
        try Task.checkCancellation()
        let archivedTitles = Dictionary(archived.map { ($0.id, $0.title) }, uniquingKeysWith: { first, _ in first })
        let archivedResults = archived.filter { chat in
          phrase.split(whereSeparator: \.isWhitespace).allSatisfy {
            chat.title.localizedStandardContains(String($0))
          }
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
        let id = try await create()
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

  func sharePaletteChat(_ chat: Chat, via remote: RemoteServer) {
    guard let window else { return }
    let alert = NSAlert()
    alert.messageText = "Share “" + chat.title + "” with a guest?"
    alert.informativeText = "The guest can read this chat and suggest messages. The link expires in 24 hours."
    alert.addButton(withTitle: "Create link")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] response in
      guard response == .alertFirstButtonReturn else { return }
      Task { [weak self] in
        do {
          let url = try await remote.createGuestLink(for: chat.id)
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(url.absoluteString, forType: .string)
          self?.report("Guest link copied.")
        } catch { self?.report(error.localizedDescription) }
      }
    }
  }

  private func dropPaletteChat(_ id: String, at screenPoint: NSPoint) -> Bool {
    guard usesWorkspaceTabs, let window, let tree = tabs.layout, let tab = tabs.active else { return false }
    let point = window.convertPoint(fromScreen: screenPoint)
    let moved = Pane.chat(id)
    let source = tabs.containing(moved)
    guard tree.leaves.count < 4 || source == tab,
      let target = leaves.first(where: { pane in
        guard let view = panes[pane], !view.isHidden else { return false }
        return view.bounds.contains(view.convert(point, from: nil))
      }), target != moved, let view = panes[target], shell.chats.contains(where: { $0.id == id }) else { return false }
    let side = PaneDrop(at: view.convert(point, from: nil), in: view.bounds)
    if side == .swap { return false }
    hidePalette()
    if let source {
      merge(source, moved, .pane(moved), tab, target, side)
      return true
    }
    tabs.replace(tab, with: tree.replacing(target, with: side.placing(.pane(moved), at: target)))
    tabs.remember(moved, in: tab)
    zoomed = nil
    displayTab()
    focus(moved)
    return true
  }
}
