import AppKit
import FoxKit

extension Workspace {
  func inspectDatabase() {
    let chat = restoringInspector.flatMap { pane in shell.chats.first { $0.id == pane.chatID } } ?? contextChat
    let draft = restoringInspector?.chatID.flatMap { drafts[$0]?.newChat?.projectID } ?? draftWithProject?.project.id
    guard let project = chat?.projectID ?? draft, let panel = inspector("FoxDB") else { return }
    let search = LiteralSearchField()
    search.placeholderString = NativeStrings.text("Find decisions")
    search.sendsSearchStringImmediately = false
    search.sendsWholeSearchString = false
    search.target = panel
    search.action = #selector(Inspector.searchMemory)
    let pages = ["Decisions", "Index", "Map"]
    let pick = Choice("Memory", pages.map { NativeStrings.text($0) }, NativeStrings.text("Decisions")) { [weak panel] _ in panel?.reload() }
    panel.prose = true
    panel.reloadAction = { [weak panel] in
      guard let panel else { return }
      panel.problem = nil
      let page = pages[pick.indexOfSelectedItem]
      let typing = panel.controls.arrangedSubviews.contains(search) && page == "Decisions"
      if typing { panel.doc.subviews = []; panel.show("") }
      else {
        panel.reset()
        panel.controls.addArrangedSubview(pick)
        if page == "Decisions" { panel.controls.addArrangedSubview(search) }
      }
      panel.run {
        do {
          switch page {
          case "Map": panel.map(try await panel.remote.modules(project, panel.chat))
          case "Index": panel.ready(try await panel.remote.readiness(project, panel.chat))
          default: try await panel.memory(project, search.stringValue, nil)
          }
        } catch {
          if Task.isCancelled { return }
          panel.waiting = error as? FoxClientError == .disconnected
          if error as? FoxClientError == .rejected(foxNotIndexed) {
            let copy = page == "Decisions" ? nil : await (panel.remote as? RemoteServer)?.threadWorktree(panel.chat)
            panel.offerIndex(project, folderCopy: copy != nil)
          } else {
            panel.explain("FoxDB could not answer", error.localizedDescription, button: "Try again") { [weak panel] in panel?.reload() }
          }
        }
      }
    }
    panel.reload()
  }
}

extension Style {
  func prose(_ text: String) -> NSAttributedString {
    let lines = NSMutableParagraphStyle()
    lines.lineSpacing = 3
    return NSAttributedString(string: text, attributes: [.font: font(), .foregroundColor: self.text, .paragraphStyle: lines])
  }
}

extension Inspector {
  func explain(_ title: String, _ words: String, symbol: String = "exclamationmark.triangle", button: String? = nil,
    _ run: @escaping () -> Void = {}) {
    let buttons = button.map { [PageControl(s, NativeStrings.text($0), run)] } ?? []
    problem = PageEmpty(s, symbol: symbol, NativeStrings.text(title), NativeStrings.text(words), buttons)
  }

  /// A folder copy has its own index. Only the command in that folder makes it, as in the web app.
  func offerIndex(_ project: String, folderCopy: Bool) {
    let title = folderCopy ? "This folder copy is not indexed yet" : "This project is not indexed yet"
    guard workspace?.allowsWorkspaceOperation("terminal:operate") == true else {
      return explain(title, "Indexing requires terminal access.", symbol: "tray")
    }
    let words = "FoxDB reads the files once. Then this pane shows decisions, callers and a map of the code."
    explain(title, words, symbol: "tray", button: folderCopy ? "Index in a terminal" : "Index project") { [weak self] in
      guard let self else { return }
      if folderCopy { workspace?.conversation(chat).transcript.runSnippet("fox index .") } else { index(project) }
    }
  }

  private func index(_ project: String) {
    guard !busy else { return }
    explain("Indexing…", "This can take a few minutes. You can go on working.", symbol: "tray")
    (problem as? PageEmpty)?.work(s)
    run { [self] in
      do { try await remote.indexProject(project) } catch {
        if Task.isCancelled { return }
        explain("Indexing failed.", error.localizedDescription, button: "Try again") { [weak self] in self?.index(project) }
        return
      }
      Task { [weak self] in
        await self?.loadTask?.value
        self?.reload()
      }
    }
  }

  @objc func searchMemory() {
    memorySearch?.cancel()
    memorySearch = Task { [weak self] in
      await self?.loadTask?.value
      if !Task.isCancelled { self?.reload() }
    }
  }
  func loadMoreMemory() {
    guard let moreMemory, list.contentView.bounds.maxY > doc.frame.height - 60 else { return }
    moreMemory()
  }
  func line(_ title: String, _ action: @escaping () -> Void) {
    let b = s.button(title, nil, action)
    b.alignment = .left
    b.lineBreakMode = .byTruncatingTail
    doc.addSubview(b)
    needsLayout = true
  }
  func ready(_ result: Readiness) {
    status.stringValue = [result.state.capitalized, result.branch].compactMap { $0 }.joined(
      separator: " on ")
    let steps = result.next.map { [$0.why, $0.command].compactMap { $0 }.joined(separator: "\n") }
      .joined(separator: "\n\n")
    for (title, check) in [
      ("Callers", result.callers), ("Other folders", result.radar), ("Tests", result.tests),
      ("Notes", result.notes),
    ] {
      line(title + " (" + check.status + ")") { [weak self] in
        self?.show(title + ": " + check.status + "\n\n" + steps)
      }
    }
    show(steps.isEmpty ? "No next steps reported." : steps)
  }
  func map(_ map: ModuleMap) {
    status.stringValue = "\(map.modules.count) of \(map.modulesTotal) modules"
    for module in map.modules {
      line("\(module.id) (\(module.files) files, \(module.symbols) symbols)") { [weak self] in
        let links = map.edges.filter { $0.from == module.id || $0.to == module.id }.map {
          "\($0.from) → \($0.to) (\($0.calls) calls, \($0.certain) certain)"
        }
        self?.show(links.isEmpty ? "No relations reported." : links.joined(separator: "\n"))
      }
    }
    (doc.subviews.first as? ActionButton)?.run?()
  }
  static func memoryTitle(_ entry: Decisions.Entry) -> String {
    let date = entry.at.flatMap { try? Date($0, strategy: .iso8601) }?.formatted(date: .abbreviated, time: .omitted)
    return [entry.title, entry.author, date].compactMap { $0?.isEmpty == false ? $0 : nil }.joined(separator: " · ")
  }

  func memory(_ project: String, _ query: String, _ cursor: Int?) async throws {
    let result = try await remote.decisions(project, query: query, cursor: cursor, reference: nil)
    if cursor == nil || !result.entries.isEmpty {
      status.stringValue = NativeStrings.text(result.entries.isEmpty ? "No decisions found" : "Saved decisions")
    }
    for entry in result.entries {
      line(Self.memoryTitle(entry)) { [weak self] in
        guard let self, !busy else { return }
        run { [self] in
          let record = try await remote.decisions(
            project, query: "", cursor: nil, reference: entry.handle
          ).entries.first
          show(
            [entry.title, entry.author, entry.at, record?.body].compactMap { $0 }.joined(
              separator: "\n\n"))
        }
      }
    }
    moreMemory = result.nextCursor.map { next in { [weak self] in
      guard let self, !busy else { return }
      moreMemory = nil
      run { [self] in try await memory(project, query, next) }
    } }
    needsLayout = true
  }
}
