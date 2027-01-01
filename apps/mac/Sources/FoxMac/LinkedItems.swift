import AppKit
import FoxKit

extension SidebarPullRequest {
  var key: PullRequestKey? {
    if let host, let repository { return PullRequestKey(host: host, repository: repository, number: number) }
    return PullRequestQuery.pullRequestURL(url).map { PullRequestKey(host: $0.host, repository: $0.repository, number: $0.number) }
  }
}

extension PullRequestKey {
  /// The page of the request, without a tab or a comment behind it. Nil on a host whose addresses are not known.
  var page: String? {
    let middle: String
    switch host {
    case "github.com": middle = "pull"
    case "bitbucket.org": middle = "pull-requests"
    case _ where host.contains("gitlab"): middle = "-/merge_requests"
    default: return nil
    }
    return "https://\(host)/\(repository)/\(middle)/\(number)"
  }
}

extension Workspace {
  func linkedPullRequests(_ chat: String) -> [SidebarPullRequest] {
    shell.chats.first { $0.id == chat }?.sidebarPullRequests ?? []
  }

  /// The request a person means by "the pull request" of a chat: the newest open one, else the newest.
  func mainPullRequest(_ chat: String) -> SidebarPullRequest? {
    let all = linkedPullRequests(chat).filter { webAddress($0.url) != nil }
    return all.last { $0.snapshot?.state == "open" } ?? all.last
  }

  /// The full view of a pull request for a pane, or nil where this computer cannot read it.
  func pullRequestView(_ url: String, chat: String) -> PullRequestView? {
    guard server(for: chat) is any PagesHost, let project = shell.chats.first(where: { $0.id == chat })?.projectID,
      let address = webAddress(url), case .pullRequest(let ref)? = forgeTarget(address, projectID: project, projects: shell.projects)
    else { return nil }
    let page = pages[.pulls] ?? makePage(.pulls)
    pages[.pulls] = page
    return (page as? PullRequestsPage)?.beside(url, project: ref.projectId)
  }

  @discardableResult
  func showPullRequest(_ url: String? = nil, chat: String? = nil) -> Bool {
    guard let chat = restoringInspector?.chatID ?? chat ?? contextChat?.id else { return false }
    let saved = restoringInspector.flatMap { tabs.outputItems[$0] }
    guard let address = url ?? saved ?? mainPullRequest(chat)?.url else { return restoringInspector != nil && emptyPullRequest() }
    guard usesWorkspaceTabs, server(for: chat) is any PagesHost,
      let panel = inspector(WorkspaceSplitSurface.pullRequest.rawValue, chatID: chat) else { return false }
    if let pane = panel.dockPane { tabs.outputItems[pane] = address }
    panel.reloadAction = { [weak self, weak panel] in
      guard let self, let panel else { return }
      if let open = panel.customContent as? PullRequestView { open.load(); return }
      guard let view = pullRequestView(address, chat: chat) else {
        panel.status.stringValue = NativeStrings.text("This computer cannot read this pull request.")
        return
      }
      panel.customContent = view
      view.appeared()
    }
    panel.customContent = nil
    panel.reload()
    changed?()
    return true
  }

  private func emptyPullRequest() -> Bool {
    guard let panel = inspector(WorkspaceSplitSurface.pullRequest.rawValue) else { return false }
    panel.reloadAction = { [weak panel] in
      panel?.status.stringValue = NativeStrings.text("No pull request is linked to this chat.")
    }
    panel.reload()
    return true
  }

  func showLinkedItems(_ chat: String? = nil) {
    guard let panel = inspector(WorkspaceSplitSurface.linked.rawValue, chatID: chat), !(panel.customContent is LinkedItemsPanel)
    else { return }
    let list = LinkedItemsPanel(s, workspace: self, chat: panel.chat)
    panel.customContent = list
    panel.reloadAction = { [weak list] in list?.reload() }
    list.reload()
  }

  func refreshLinkedItems() {
    for host in Array(panes.values) + Array(parked.values) {
      ((host.content as? Inspector)?.customContent as? LinkedItemsPanel)?.reload()
    }
  }

  /// A web address, or a number in the repository of the project of this chat.
  func pullRequestAddress(_ text: String, chat: String) -> (url: String, key: PullRequestKey)? {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if let link = PullRequestQuery.pullRequestURL(text) {
      let key = PullRequestKey(host: link.host, repository: link.repository, number: link.number)
      return (key.page ?? text, key)
    }
    guard let match = text.wholeMatch(of: /#?([0-9]{1,15})/), let number = Int(match.1), number > 0,
      let project = shell.chats.first(where: { $0.id == chat })?.projectID,
      let parts = shell.projects.first(where: { $0.id == project })?.repositoryKey?.split(separator: "/", maxSplits: 1).map(String.init),
      parts.count == 2, parts[1].contains("/") else { return nil }
    let key = PullRequestKey(host: parts[0], repository: parts[1], number: number)
    return key.page.map { ($0, key) }
  }

  func askForPullRequest(_ chat: String) {
    prompt(NativeStrings.text("Link pull request"), NativeStrings.text("Paste its web address, or type its number."),
      submit: NativeStrings.text("Link")) { [weak self] in self?.linkPullRequest($0, chat: chat) }
  }

  @discardableResult
  func linkPullRequest(_ text: String, chat: String) -> Task<Void, Never>? {
    guard let (url, key) = pullRequestAddress(text, chat: chat) else {
      report(NativeStrings.text("Use the full web address of the pull request."))
      return nil
    }
    guard let address = webAddress(url), forgeTarget(address, projectID: shell.chats.first { $0.id == chat }?.projectID, projects: shell.projects) != nil
    else {
      report(said("No project on this computer can read %1$@.", key.host + "/" + key.repository))
      return nil
    }
    return changeLink(chat) { try await $0.linkPullRequest(key, url: url, chat: ComputerID.local(chat)) }
  }

  @discardableResult
  func changeLink(_ chat: String, _ change: @escaping @Sendable (any ChatExtras) async throws -> Void) -> Task<Void, Never>? {
    guard mayOperate(chat), let extras = server(for: chat) as? any ChatExtras else {
      report(waitingWords(for: chat))
      return nil
    }
    return Task { [weak self] in
      do { try await change(extras) } catch { self?.report(error.localizedDescription) }
    }
  }

  func linkMenu(_ item: SidebarPullRequest, chat: String, open: @escaping () -> Void) -> NSMenu {
    let menu = pageMenu(s)
    menu.chatAction(NativeStrings.text("Open"), run: open)
    menu.chatAction(NativeStrings.text("Open in Browser")) { openWeb(item.url) }
    menu.chatAction(NativeStrings.text("Copy link")) {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(item.url, forType: .string)
    }
    guard let key = item.key, mayOperate(chat) else { return menu }
    menu.addItem(.separator())
    let row = shell.chats.first { $0.id == chat }
    let watching = item.watch != nil
    let mayWatch = watching || row?.archivedAt == nil && row?.settledOverride != "settled" && row?.parentID == nil
    if facts(for: chat).workspaceCapabilities?.threadPullRequestWatch == true, mayWatch, item.snapshot?.state ?? "open" == "open" {
      menu.chatAction(NativeStrings.text(watching ? "Stop watching" : "Watch for changes")) { [weak self] in
        self?.changeLink(chat) { try await $0.watchPullRequest(key, chat: ComputerID.local(chat), watching: !watching) }
      }
    }
    menu.chatAction(NativeStrings.text("Unlink from chat")) { [weak self] in
      self?.changeLink(chat) { try await $0.unlinkPullRequest(key, chat: ComputerID.local(chat)) }
    }
    return menu
  }
}

/// Every pull request and issue of one chat. One opens in the same pane, with a way back.
final class LinkedItemsPanel: Surface {
  private var s: Style
  private weak var workspace: Workspace?
  let chat: String
  private let scroll = OverlayScroll(), list = Surface()
  let note: NSTextField
  private(set) var rows = [LinkedItemRow]()
  private(set) lazy var link = s.button(NativeStrings.text("Link pull request…"), "plus") { [weak self] in
    guard let self else { return }
    self.workspace?.askForPullRequest(self.chat)
  }
  private(set) lazy var back = s.button(NativeStrings.text("Linked items"), "chevron.left") { [weak self] in self?.showList() }
  private(set) var opened: (url: String, view: PullRequestView)?
  private var shown = [String]()

  init(_ style: Style, workspace: Workspace, chat: String) {
    s = style
    self.workspace = workspace
    self.chat = chat
    note = style.label(NativeStrings.text("No linked pull requests"), -2, style.muted)
    super.init(frame: .zero)
    scroll.documentView = list
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    for button in [link, back] { button.imagePosition = .imageLeading }
    subviews = [scroll, note, link, back]
    setAccessibilityLabel(NativeStrings.text("Linked items"))
    setAccessibilityRole(.group)
  }
  required init?(coder: NSCoder) { fatalError() }

  func reload() {
    guard let workspace else { return }
    let requests = workspace.linkedPullRequests(chat)
    let issues = workspace.shell.chats.first { $0.id == chat }?.sidebarIssues ?? []
    let keys = requests.map { "\($0)" } + issues.map { "\($0)" }
    link.isEnabled = workspace.mayOperate(chat)
    guard keys != shown || rows.isEmpty else { return }
    shown = keys
    build(requests, issues)
  }

  private func build(_ requests: [SidebarPullRequest], _ issues: [SidebarIssue]) {
    rows.forEach { $0.removeFromSuperview() }
    let several = Set(requests.compactMap { $0.key?.repository.lowercased() }).count > 1
    rows = issues.map { issue in
      LinkedItemRow(s, symbol: "smallcircle.filled.circle", tint: s.muted, title: issue.title, facts: issue.displayKey) { [weak self] in
        guard let self, let url = webAddress(issue.url), let workspace else { return }
        if !workspace.showForgeLink(url, chat: chat) { Outside.open(url) }
      }
    } + requests.map { item in
      let state = item.snapshot?.state ?? "open", glyph = s.pullRequestGlyph(state, draft: item.snapshot?.isDraft == true)
      let status: String? = state != "open" ? NativeStrings.text(state == "merged" ? "Merged" : "Closed")
        : item.snapshot?.mergeability == "conflicting" ? NativeStrings.text("Conflicts")
        : item.snapshot?.checksState == "failing" ? NativeStrings.text("Checks failed")
        : item.snapshot?.isDraft == true ? NativeStrings.text("Draft") : nil
      let facts = ["#\(item.number)", status, item.watch == nil ? nil : NativeStrings.text("Watching"),
        several ? item.key?.repository : item.snapshot?.headBranch].compactMap { $0 }.joined(separator: " · ")
      let row = LinkedItemRow(s, symbol: glyph.symbol, tint: glyph.color,
        title: item.snapshot?.title ?? item.key?.repository ?? item.url, facts: facts) { [weak self] in self?.open(item.url) }
      row.menu = workspace?.linkMenu(item, chat: chat) { [weak self] in self?.open(item.url) }
      return row
    }
    rows.forEach(list.addSubview)
    needsLayout = true
  }

  func open(_ url: String) {
    guard let view = workspace?.pullRequestView(url, chat: chat) else {
      if let address = webAddress(url), workspace?.showForgeLink(address, chat: chat) != true { Outside.open(address) }
      return
    }
    opened?.view.removeFromSuperview()
    opened = (url, view)
    addSubview(view)
    needsLayout = true
    view.appeared()
    window?.makeFirstResponder(back)
  }

  func showList() {
    opened?.view.removeFromSuperview()
    opened = nil
    needsLayout = true
    window?.makeFirstResponder(rows.first ?? link)
  }

  override func cancelOperation(_ sender: Any?) { if opened != nil { showList() } else { super.cancelOperation(sender) } }

  func apply(_ style: Style) {
    s = style
    note.font = s.font(-2)
    note.textColor = s.muted
    for button in [link, back] { button.contentTintColor = s.text; button.font = s.font(-2) }
    shown = []
    rows.forEach { $0.removeFromSuperview() }
    rows = []
    reload()
    guard let opened, let next = workspace?.pullRequestView(opened.url, chat: chat) else { return }
    next.adopt(opened.view)
    opened.view.removeFromSuperview()
    self.opened = (opened.url, next)
    addSubview(next)
    next.appeared()
    needsLayout = true
  }

  override func layout() {
    super.layout()
    let w = bounds.width, h = bounds.height
    let reading = opened != nil
    back.isHidden = !reading
    scroll.isHidden = reading || rows.isEmpty
    note.isHidden = reading || !rows.isEmpty
    link.isHidden = reading
    let linkWidth = ceil(link.intrinsicContentSize.width) + 14
    if let opened {
      put(back, 8, 3, min(w - 16, ceil(back.intrinsicContentSize.width) + 12), 26)
      put(opened.view, 0, 32, w, max(0, h - 32))
      return
    }
    if rows.isEmpty {
      let middle = max(8, floor(h / 2) - 32), words = min(w - 24, ceil(note.intrinsicContentSize.width) + 6)
      put(note, floor((w - words) / 2), middle, words, ceil(note.intrinsicContentSize.height))
      put(link, floor((w - linkWidth) / 2), middle + 28, linkWidth, 26)
      return
    }
    put(scroll, 6, 4, w - 12, max(0, h - 44))
    let width = scroll.contentSize.width
    for (index, row) in rows.enumerated() { row.frame = NSRect(x: 0, y: CGFloat(index) * 46, width: width, height: 44) }
    list.frame.size = NSSize(width: width, height: CGFloat(rows.count) * 46)
    put(link, 8, h - 34, min(w - 16, linkWidth), 26)
  }
}

final class LinkedItemRow: ActionButton {
  private let glyph = NSImageView(), name: NSTextField, facts: NSTextField

  init(_ s: Style, symbol: String, tint: NSColor, title: String, facts words: String, open: @escaping () -> Void) {
    name = s.label(title, -2, s.text, .medium)
    facts = s.label(words, -3, s.muted)
    super.init(frame: .zero)
    isBordered = false
    self.title = ""
    target = self
    action = #selector(ActionButton.invoke)
    run = open
    glyph.image = s.mark(symbol, size: 14)
    glyph.contentTintColor = tint
    squareCorners = s.terminal
    setInteraction(hover: s.hover, pressed: s.pressed)
    for view in [glyph, name, facts] { view.setAccessibilityElement(false) }
    subviews = [glyph, name, facts]
    setAccessibilityLabel(title + ", " + words)
    toolTip = title
  }
  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    glyph.frame = NSRect(x: 8, y: 7, width: 16, height: 16)
    name.frame = NSRect(x: 32, y: isFlipped ? 5 : 22, width: max(0, bounds.width - 42), height: 18)
    facts.frame = NSRect(x: 32, y: isFlipped ? 23 : 5, width: max(0, bounds.width - 42), height: 16)
    if !isFlipped { glyph.frame.origin.y = 21 }
  }
}
