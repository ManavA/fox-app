import AppKit
import FoxKit

extension Conversation {
  var rememberedDraftRepositories: [String]? {
    draftProject.flatMap { workspace?.p.draftWorktreeRepositories?[$0.id] }
  }

  var selectableDraftRepositories: [DraftRepository] {
    draftRepositories.filter { $0.state == "git" && $0.hasCommits != false }
  }

  var selectedDraftRepositories: [String] {
    let paths = selectableDraftRepositories.map(\.path)
    if let desired = draft.newChat?.repositories ?? rememberedDraftRepositories {
      if paths.isEmpty { return desired }
      let selected = Set(desired)
      return paths.filter(selected.contains)
    }
    return paths.count <= 8 ? paths : []
  }

  var plainDraftWorktreeBase: String {
    let branch = draftProject.flatMap { workspace?.p.draftWorktreeBases?[$0.id] } ?? ""
    return branch.isEmpty ? "HEAD" : branch
  }

  func chooseDraftRepositories(_ paths: [String]) {
    guard let project = draftProject, let workspace, draft.newChat?.worktree == true else { return }
    let selected = Set(paths)
    let ordered = selectableDraftRepositories.map(\.path).filter(selected.contains)
    draft.newChat?.repositories = ordered
    var saved = workspace.p.draftWorktreeRepositories ?? [:]
    saved[project.id] = ordered
    workspace.p.draftWorktreeRepositories = saved
    refresh()
  }

  func setDraftRepositoryBase(_ value: String) {
    guard let project = draftProject, let workspace else { return }
    var saved = workspace.p.draftWorktreeBases ?? [:]
    saved[project.id] = value.trimmingCharacters(in: .whitespacesAndNewlines)
    workspace.p.draftWorktreeBases = saved
    refresh()
  }

  func updateDraftRepositoryControls() {
    let paths = selectableDraftRepositories
    let count = selectedDraftRepositories.count
    let choosing = draft.newChat?.worktree == true && draft.newChat?.worktreePath == nil && !isScratchChat
    draftRepositoryButton.isHidden = !choosing || paths.isEmpty
    draftRepositoryButton.isEnabled = online && !draft.sending && !draft.pendingLaunch
    draftRepositoryBaseLabel.isHidden = draftRepositoryButton.isHidden || draftCheckoutIsRepo != false
    let needsChoice = paths.count > 8 && count == 0
      && draft.newChat?.repositories == nil && rememberedDraftRepositories == nil
    draftRepositoryButton.title = if needsChoice { "Choose repositories" }
      else if count == 0 { "No repositories" }
      else if count == 1 { "1 repository" }
      else if count == paths.count { "All repositories" }
      else { "\(count) repositories" }
    draftRepositoryButton.setAccessibilityLabel("Repositories in the new folder copy: " + draftRepositoryButton.title)
    draftRepositoryBaseLabel.stringValue = plainDraftWorktreeBase == "HEAD"
      ? "Each repository starts from its own default branch"
      : "Repositories start from \(plainDraftWorktreeBase) where they have it"
  }

  func showDraftRepositories() {
    let controller = NSViewController()
    let menu = DraftRepositoryMenu(s, repositories: selectableDraftRepositories, selected: selectedDraftRepositories,
      needsChoice: draftRepositoryButton.title == "Choose repositories",
      base: draftCheckoutIsRepo == false ? (plainDraftWorktreeBase == "HEAD" ? "" : plainDraftWorktreeBase) : nil,
      choose: { [weak self] in self?.chooseDraftRepositories($0) },
      changeBase: { [weak self] in self?.setDraftRepositoryBase($0) })
    controller.view = menu
    showDraftFloatingMenu(controller, anchor: draftRepositoryButton, placement: .trailing)
    menu.focusFilter()
  }
}

private final class DraftRepositoryMenu: Surface, NSSearchFieldDelegate {
  private let style: Style
  private let repositories: [DraftRepository]
  private var selected: Set<String>
  private let choose: ([String]) -> Void
  private let changeBase: (String) -> Void
  private let filter = NSSearchField()
  private let branch = NSTextField()
  private let list = Surface()
  private let scroll = OverlayScroll()
  private let title: NSTextField

  init(_ style: Style, repositories: [DraftRepository], selected: [String], needsChoice: Bool, base: String?,
    choose: @escaping ([String]) -> Void, changeBase: @escaping (String) -> Void
  ) {
    self.style = style
    self.repositories = repositories
    self.selected = Set(selected)
    self.choose = choose
    self.changeBase = changeBase
    title = style.label(needsChoice ? "Choose the repositories this chat works on"
      : "Each gets its own folder copy on the chat's branch", -2, style.overlayMuted)
    let listHeight = CGFloat(min(7, repositories.count) * 28)
    let header: CGFloat = repositories.count > 8 ? 74 : 37
    let footer: CGFloat = base == nil ? 44 : 101
    super.init(frame: NSRect(x: 0, y: 0, width: 352, height: header + listHeight + footer))
    paintChrome(style.glassSurface(style.overlaySurface), radius: style.corner(Overlay.corner), edge: style.overlayEdge)
    if header > 37 {
      filter.delegate = self
      Overlay.searchField(filter, "Filter repositories", in: self, style: style)
    }
    put(title, 12, header - 30, 328, 24)
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = list
    put(scroll, 5, header, 342, listHeight)
    if let base {
      let prompt = style.label("Start from this branch where a repository has it", -2, style.overlayMuted)
      put(prompt, 12, header + listHeight + 5, 328, 21)
      branch.stringValue = base
      branch.placeholderString = "Each repository's default branch"
      branch.setAccessibilityLabel("Base branch")
      branch.delegate = self
      put(branch, 12, header + listHeight + 27, 328, 25)
    }
    let all = SoftButton(NativeStrings.text("Select all"), .second, style: style) { [weak self] in
      guard let self else { return }
      self.selected = Set(repositories.map(\.path))
      commitSelection()
    }
    let none = SoftButton(NativeStrings.text("Select none"), .second, style: style) { [weak self] in
      self?.selected = []
      self?.commitSelection()
    }
    put(all, 10, bounds.height - 36, all.intrinsicContentSize.width, SoftButton.height)
    put(none, all.frame.maxX + 8, bounds.height - 36, none.intrinsicContentSize.width, SoftButton.height)
    render()
  }

  required init?(coder: NSCoder) { fatalError() }

  func focusFilter() {
    if filter.superview != nil { window?.makeFirstResponder(filter) }
  }

  func controlTextDidChange(_ notification: Notification) {
    if notification.object as? NSControl === branch { changeBase(branch.stringValue) }
    else { render() }
  }

  private func commitSelection() {
    choose(repositories.map(\.path).filter(selected.contains))
    render()
  }

  private func render() {
    list.subviews = []
    let query = filter.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    let shown = repositories.filter {
      query.isEmpty || $0.name.localizedStandardContains(query) || $0.path.localizedStandardContains(query)
    }
    if shown.isEmpty {
      list.put(style.label("No repositories match", -1, style.overlayMuted), 8, 2, 318, 28)
    }
    for (index, repository) in shown.enumerated() {
      let checked = selected.contains(repository.path)
      let row = SidebarAction(repository.name, checked ? "checkmark.square" : "square", style) { [weak self] in
        guard let self else { return }
        if selected.remove(repository.path) == nil { selected.insert(repository.path) }
        commitSelection()
      }
      row.toolTip = repository.path
      row.setAccessibilityValue(checked ? 1 : 0)
      row.interaction = { [weak row, style] hover, _ in row?.lightOverlay(hover, style: style) }
      row.refreshInteraction()
      list.put(row, 3, CGFloat(index * 28), 336, 28)
    }
    list.frame.size = NSSize(width: 342, height: CGFloat(max(1, shown.count) * 28))
  }
}
