import AppKit
import FoxKit

extension Conversation {
  func sendActionMenu() -> NSMenu {
    let menu = NSMenu()
    let request = composerRequest.message?.id, edit = draft.queueFiles
    let run = activeRunID
    func stillShowsDraft() -> Bool {
      composerRequest.message?.id == request && draft.queueFiles === edit
    }
    chatWriteAction(in: menu, "Queue after current run", enabled: send.isEnabled) { [weak self] in
      guard let self, stillShowsDraft() else { return }
      submit(queue: true)
    }
    chatWriteAction(in: menu,
      "Steer current run", enabled: send.isEnabled && run != nil && !draft.freshContext
    ) { [weak self] in
      guard let self, let run, run == activeRunID, stillShowsDraft() else { return }
      _ = steerDraft()
    }
    if mayReply { menu.items.last?.toolTip = "Control-Return" }
    return menu
  }

  func showSendOptions() {
    sendActionMenu().popUp(
      positioning: nil, at: NSPoint(x: 0, y: sendOptions.bounds.height), in: sendOptions)
  }

  func updateResume(_ chat: Chat?) {
    let candidate = chat?.interrupted == true ? chat?.resultID : nil
    guard candidate != resumeCandidate else { return }
    resumeCandidate = candidate
    resumableRun = nil
    resumeTask?.cancel()
    refresh()
    guard let candidate, let remote = server as? RemoteServer else { return }
    let id = self.id
    resumeTask = Task { [weak self] in
      do {
        let run = try await remote.resumableRun(in: id)
        guard let self, !Task.isCancelled, resumeCandidate == candidate else { return }
        resumableRun = run
        refresh()
      } catch {
        if !Task.isCancelled { self?.resumeCandidate = nil }
      }
    }
  }

  func resume() {
    guard mayReply, canResume, let run = resumableRun else { return }
    draft.sending = true
    refresh()
    Task {
      defer {
        draft.sending = false
        draft.visible?.refresh()
      }
      do {
        try await server.send(.resume(id, runID: run))
        resumableRun = nil
      } catch { report?(error.localizedDescription) }
    }
  }
}

extension Workspace {
  var focusedBrowser: Browser? { selected.flatMap { panes[$0]?.content as? Browser } }

  func stepFind(_ direction: Int) {
    if let browser = focusedBrowser {
      browser.stepFind(direction)
      return
    }
    if let terminal {
      terminal.findNext(older: direction < 0)
    } else if let chat = focused {
      if chat.finding { chat.stepFind(direction) } else { chat.showFind() }
    }
  }

  func toggleChanges() {
    if inspector?.showingChanges == true { inspector?.dismiss() } else { inspectChanges() }
  }

  func markUnread(_ id: String) {
    guard !id.isEmpty, shell.chats.contains(where: { $0.id == id }) else { return }
    if let reason = chatWriteBlock(id) { report(reason); return }
    unreadSubmitted.remove(id)
    readResults[id] = shell.chats.first { $0.id == id }?.resultAt
    dispatch(.markRead(id, false), for: id)
  }

  @discardableResult
  func handleEscape() -> Bool {
    guard window?.attachedSheet == nil, NSApp.keyWindow == nil || NSApp.keyWindow === window,
      (window?.firstResponder as? NSTextView)?.hasMarkedText() != true
    else { return false }
    if let viewer = PictureViewer.shown(in: window) {
      viewer.dismiss()
      return true
    }
    if palette != nil {
      hidePalette()
      return true
    }
    if escapePeek() { return true }
    if overlay {
      toggleSidebar()
      return true
    }
    if let usageSheet {
      usageSheet.close()
      return true
    }
    if let page {
      if !page.escape() { closePage() }
      return true
    }
    if let browser = focusedBrowser, browser.finding {
      browser.showFind(false)
      return true
    }
    guard terminal == nil, selected?.isBrowser != true else { return false }
    if let chat = focused {
      #if !FOX_STORE
        if chat.speech.active { chat.discardDictation(); return true }
      #endif
      if chat.draft.heldAttachmentSend != nil { chat.cancelHeldAttachmentSend(); return true }
      if chat.draft.queueEdit != nil { chat.cancelQueueEdit(preserveChanges: true); return true }
      if !chat.suggestions.isHidden {
        chat.dismissSuggestions()
        return true
      }
      if chat.finding {
        chat.hideFind()
        return true
      }
      if chat.working && chat.online && chat.escapeStops {
        chat.escapeRun()
        return true
      }
      if (window?.firstResponder as? NSTextView)?.isEditable == true { return false }
    }
    if let effectiveZoom {
      toggleZoom(effectiveZoom)
      return true
    }
    return false
  }
}

extension Workspace {
  func findProjectFile(contents: Bool = false, fromCommands: Bool = false) {
    guard let chat = commandChat?.id, facts(for: chat).connected,
      let remote = commandServer(for: chat) as? RemoteServer else {
      report("Connect and open a chat first.")
      return
    }
    overlay = false
    let parent = fromCommands ? palette : nil
    palette?.removeFromSuperview()
    let view = Palette(s, [], contents ? "Search project contents…" : "Search files…")
    view.appearance = appearance
    if fromCommands { view.centered = true }
    if let parent {
      view.returnToParent = { [weak self, weak view] in
        guard let self, let view, palette === view else { return }
        view.searchTask?.cancel()
        view.removeFromSuperview()
        palette = parent
        addSubview(parent)
        needsLayout = true
        layoutSubtreeIfNeeded()
        window?.makeFirstResponder(parent.field)
      }
    }
    view.dismiss = { [weak self] in self?.hidePalette() }
    view.search = { [weak self, weak view] query in
      guard let view else { return }
      view.searchTask?.cancel()
      guard !query.isEmpty || !contents else {
        view.showResults([], empty: "Type to search this chat’s folder.")
        return
      }
      view.showResults([], empty: "Searching…")
      view.searchTask = Task { [weak view] in
        do {
          try await Task.sleep(for: .milliseconds(120))
          let results: [Command]
          if contents {
            let hits = try await remote.projectTextMatches(query, chat: chat)
            results = hits.map { hit in
              let location = "\(hit.path):\(hit.lineNumber)"
              let preview = hit.lineContent.trimmingCharacters(in: .whitespaces)
              return Command("Matches", location, icon: "doc.text", subtitle: preview) {
                [weak self] in self?.previewProjectFile(hit.path, chat: chat, line: hit.lineNumber)
              }
            }
          } else {
            let paths = try await remote.chatFileNames(query, chat: chat)
            results = paths.map { path in
              Command("Files", path, icon: "doc") { [weak self] in self?.previewProjectFile(path, chat: chat) }
            }
          }
          guard !Task.isCancelled else { return }
          view?.showResults(results, empty: contents ? "No matching lines." : "No matching files.")
        } catch {
          guard !Task.isCancelled else { return }
          view?.showResults([], empty: error.localizedDescription)
        }
      }
    }
    view.search?("")
    palette = view
    addSubview(view)
    needsLayout = true
    layoutSubtreeIfNeeded()
    window?.makeFirstResponder(view.field)
  }

  private func previewProjectFile(_ path: String, chat: String, line: Int? = nil) {
    inspectFiles(path: path, line: line, chat: chat)
  }
}
