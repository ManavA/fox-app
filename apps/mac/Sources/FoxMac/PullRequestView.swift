import AppKit
import FoxKit

struct PageCheckout: Decodable, Sendable { let branch: String; let worktreePath: String? }

/// The comments of a review that was not sent yet, with the commit they were written on.
struct KeptReview: Codable { let head: String?; let comments: [ReviewDraftComment] }

/// The unsent review of one pull request, the same in every view and window.
@MainActor final class SharedReview {
  static let changed = Notification.Name("fox.native.review-changed")
  private static let open = NSMapTable<NSString, SharedReview>.strongToWeakObjects()
  var comments = [ReviewDraftComment]()
  /// The commit the comments were written on.
  var head: String?
  var sending = false
  private var place: (cache: PageCache, name: String)?

  static func of(_ cache: PageCache?, _ name: String) -> SharedReview {
    guard let cache else { return SharedReview() }
    let key = cache.folder.appending(path: name).path as NSString
    if let known = open.object(forKey: key) { return known }
    let made = SharedReview()
    made.place = (cache, name)
    if let kept: KeptReview = cache.load(name) { (made.comments, made.head) = (kept.comments, kept.head) }
    open.setObject(made, forKey: key)
    return made
  }

  func keep(_ head: String?, from view: PullRequestView) {
    self.head = head
    place.map { $0.cache.save(KeptReview(head: head, comments: comments), as: $0.name) }
    NotificationCenter.default.post(name: Self.changed, object: self, userInfo: ["view": view])
  }
}

struct ReviewDraftComment: Codable, Equatable {
  var id = UUID()
  let path: String
  let anchor: String
  let position: JSONValue
  let start: JSONValue?
  let body: String
}

@MainActor final class PullRequestState {
  var detail: PullRequestDetail?
  var activity: PullRequestActivity?
  var viewed: [String: String]?
  var guide: PullRequestGuide?
  var artifacts: PullRequestArtifacts?
  var artifactPage = 1
  var patches = [String]()
  var diffCursor: String?
  var diffTruncated = false
  var diffLoading = false
  var commit: String?
  var problem: String?
  var problems = [String: String]()
  var tab = "Summary"
  var review = SharedReview()
  var pending: [ReviewDraftComment] { get { review.comments } set { review.comments = newValue } }
  var reviewing = false
  var verdict = "comment"
  var bots = true, resolved = false, newest = true, shown = 10
  var checksOpen: Bool?
  /// Opened logs by the name of the check. Nil while one loads.
  var logs = [String: String?]()
  var editing: String?
  var method: String?
  var reviewHead: String?
  var note: String?
  var cleaned: PullRequestCleaned?
  var linked = [(id: String, title: String)]()
  var editors = [String: PageEditor]()
  var collapsed = Set<String>()
  var seenFiles = Set<String>()
  var options = ChangesDiffOptions()
  var split = false
  var loaded: Date?
  var loading = false
  /// Comments from Changes that wait for the newest state of the pull request.
  var arriving: ArrivingComments?
}

struct ArrivingComments {
  /// What Changes compared: the base and the local commit.
  let base, head: String?
  /// Takes them out of Changes at the moment they arrive.
  let take: () -> [ReviewDraftComment]
}

final class PullRequestView: PageDetail {
  let page: PullRequestsPage
  let key: String
  let ref: [String: JSONValue]
  let host: any PagesHost
  var state = PullRequestState()
  private var entry: PullRequestEntry?
  private var s: Style { page.s }
  lazy var head = PullRequestHead(page.s)
  let reviewCard = PageColumn()
  let body = PageScroll()
  let codeBar = PageFlow()
  private(set) var diff: ChangesInlineDiff?
  private var tasks = [Task<Void, Never>]()
  var busy = false

  init(_ page: PullRequestsPage, _ key: String, _ ref: [String: JSONValue], _ entry: PullRequestEntry?, _ host: any PagesHost) {
    self.page = page
    self.key = key
    self.ref = ref
    self.entry = entry
    self.host = host
    super.init(frame: .zero)
    paint(page.s.canvas)
    body.maximum = 860
    body.column.padding = 14
    reviewCard.padding = 12
    reviewCard.inset = 12
    reviewCard.isHidden = true
    [body, codeBar, head, reviewCard].forEach(addSubview)
    clipsToBounds = true
    body.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(self, selector: #selector(placeHead), name: NSView.boundsDidChangeNotification,
      object: body.contentView)
    if let saved: PullRequestDetail = page.cache?.load(cacheName) { state.detail = saved }
    if let saved: PullRequestActivity = page.cache?.load(cacheName + "-talk") { state.activity = saved }
    state.review = .of(page.workspace?.pageDrafts ?? page.cache, cacheName + "-review")
    if !state.pending.isEmpty {
      state.reviewing = true
      if state.detail?.headSha != state.review.head { state.reviewHead = state.review.head }
    }
    NotificationCenter.default.addObserver(self, selector: #selector(reviewChanged), name: SharedReview.changed, object: nil)
    rebuild()
  }
  required init?(coder: NSCoder) { fatalError() }

  private var cacheName: String { "pull-" + (key.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? key) }

  func keepReview() { state.review.keep(state.reviewHead ?? state.detail?.headSha, from: self) }

  /// Another view of this pull request changed or sent the review.
  @objc private func reviewChanged(_ note: Notification) {
    guard note.object as? SharedReview === state.review, note.userInfo?["view"] as? PullRequestView !== self, successor == nil else { return }
    let words = state.editors["review"]?.text.string ?? drafts["review"] ?? ""
    state.reviewing = !state.pending.isEmpty || state.reviewing && !words.isEmpty
    let other = state.review.head != state.detail?.headSha
    if !state.pending.isEmpty { state.reviewHead = other ? state.review.head : nil }
    else if state.reviewHead != nil {
      state.reviewHead = nil
      clearDiff()
    }
    diff?.needsLayout = true
    rebuild()
    if other || state.pending.isEmpty, superview != nil { load() }
  }

  override func adopt(_ old: PageDetail) {
    guard let old = old as? PullRequestView else { return }
    drafts = old.drafts
    for (name, editor) in old.state.editors { drafts[name] = editor.text.string }
    state = old.state
    state.editors = [:]
    old.successor = self
    old.tasks.forEach { $0.cancel() }
    state.diffLoading = false
    if state.detail == nil || state.loading { state.loaded = nil }
    showDiff()
    rebuild()
    if state.tab == "Code" { loadDiff() }
  }
  struct PanelDraft {
    var words: [String: String]
    var editing: String?
    var reviewing: Bool
    var verdict, tab: String
  }

  var savePanelDraft: ((PanelDraft?) -> Void)?

  func rememberPanelDraft() {
    guard successor == nil, let savePanelDraft else { return }
    let words = drafts.merging(state.editors.mapValues { $0.text.string }) { _, current in current }
    guard words.values.contains(where: { !$0.isEmpty }) || state.editing != nil || state.reviewing else {
      savePanelDraft(nil)
      return
    }
    savePanelDraft(PanelDraft(words: words, editing: state.editing, reviewing: state.reviewing,
      verdict: state.verdict, tab: state.tab))
  }

  func restorePanelDraft(_ saved: PanelDraft) {
    drafts = saved.words
    state.editing = saved.editing
    state.reviewing = saved.reviewing
    state.verdict = saved.verdict
    state.tab = saved.tab
  }

  override func viewWillMove(toWindow next: NSWindow?) {
    if next == nil, window != nil { rememberPanelDraft() }
    super.viewWillMove(toWindow: next)
  }

  private var drafts = [String: String]()
  private var commentDrafts: PageCache? { page.workspace?.pageDrafts ?? page.cache }
  private var commentDraftName: String { cacheName + "-comment" }
  /// The view that took this place after a change of the theme.
  private weak var successor: PullRequestView?
  private var latest: PullRequestView { successor?.latest ?? self }

  override func appeared() {
    if state.loaded.map({ Date.now.timeIntervalSince($0) > 30 }) ?? true { load() }
  }

  func run(_ work: @escaping @MainActor (PullRequestView) async -> Void) {
    tasks.append(Task { [weak self] in if let self { await work(self) } })
  }

  func load() {
    state.loaded = .now
    state.loading = true
    run { view in
      do {
        let next: PullRequestDetail = try await view.host.page("pullRequests.detail", view.ref)
        guard !Task.isCancelled else { return }
        view.state.problem = nil
        if let old = view.state.detail?.headSha, let new = next.headSha, old != new {
          if view.state.reviewing || !view.state.pending.isEmpty { view.state.reviewHead = view.state.reviewHead ?? old } else { view.clearDiff() }
        }
        if view.state.reviewHead == next.headSha { view.state.reviewHead = nil }
        view.state.detail = next
        view.receive(next)
        view.page.cache?.save(next, as: view.cacheName)
      } catch {
        guard !Task.isCancelled else { return }
        view.state.problem = pageMessage(error)
        if view.state.arriving != nil {
          view.state.arriving = nil
          view.page.workspace?.report(NativeStrings.text("The pull request could not be loaded. Your comments are still in Changes."))
        }
      }
      view.state.loading = false
      view.rebuild()
      if view.state.tab == "Code" { view.loadDiff() }
      if view.state.detail?.capabilities.artifacts == true, view.state.artifacts == nil { view.loadArtifacts() }
    }
    run { view in
      do {
        let next: PullRequestActivity = try await view.host.page("pullRequests.activity", view.ref)
        guard !Task.isCancelled else { return }
        view.state.activity = next
        view.state.problems["activity"] = nil
        view.page.cache?.save(next, as: view.cacheName + "-talk")
      } catch {
        guard !Task.isCancelled else { return }
        view.state.problems["activity"] = pageMessage(error)
      }
      view.rebuild()
    }
    run { view in
      struct Linked: Decodable, Sendable { struct One: Decodable, Sendable { let id, title: String }; let threads: [One] }
      if let answer: Linked = try? await view.host.page("pullRequests.linkedThreads", view.ref) {
        view.state.linked = answer.threads.map { ($0.id, $0.title) }
      }
    }
  }

  private func clearDiff() {
    state.patches = []
    state.diffCursor = nil
    state.diffTruncated = false
    state.collapsed = []
    state.seenFiles = []
    state.viewed = nil
    diff?.removeFromSuperview()
    diff = nil
  }

  func send(_ method: String, _ extra: [String: JSONValue], failure: String = "The host refused it. Check that you have write access to this repository.",
    then done: @escaping @MainActor (PullRequestView) -> Void)
  {
    guard !busy else { return }
    busy = true
    state.note = nil
    run { view in
      do {
        try await view.host.write(method, view.ref.merging(extra) { $1 })
        view.busy = false
        done(view)
        view.rebuild()
        view.load()
      } catch {
        view.busy = false
        let reason = pageMessage(error)
        view.state.note = reason.isEmpty ? failure : reason
        view.rebuild()
      }
    }
  }

  func act(_ action: String, _ extra: [String: JSONValue] = [:]) {
    var input = extra
    input["action"] = .string(action)
    send("pullRequests.runAction", input) { view in
      switch action {
      case "merge": view.state.detail?.state = "merged"
      case "close": view.state.detail?.state = "closed"
      case "reopen": view.state.detail?.state = "open"
      case "ready": view.state.detail?.isDraft = false
      case "draft": view.state.detail?.isDraft = true
      case "enable-auto-merge": view.state.detail?.autoMergeEnabled = true
      case "disable-auto-merge": view.state.detail?.autoMergeEnabled = false
      default: break
      }
      if let now = view.state.detail {
        view.page.updated(view.key) { $0.state = now.state; $0.isDraft = now.isDraft }
      }
    }
  }

  private var method: String? {
    guard let detail = state.detail else { return nil }
    return state.method.flatMap { detail.allowedMethods.contains($0) ? $0 : nil } ?? detail.autoMergeMethod ?? detail.allowedMethods.first
  }
  private func merge(auto: Bool = false) {
    var input = [String: JSONValue]()
    input["mergeMethod"] = method.map(JSONValue.string)
    input["expectedHeadSha"] = (state.reviewHead ?? state.detail?.headSha).map(JSONValue.string)
    act(auto ? "enable-auto-merge" : "merge", input)
  }

  func editor(_ name: String, _ placeholder: String, value: String = "", action: String, lines: CGFloat = 4, cancel: Bool = false,
    allowsEmpty: Bool = false, _ perform: @escaping (String) async throws -> Void) -> PageEditor
  {
    if let held = state.editors[name] { return held }
    let stored: String? = name == "comment" ? commentDrafts?.load(commentDraftName) : nil
    let made = PageEditor(s, placeholder, value: stored ?? drafts[name] ?? value, action: action, cancel: !cancel ? nil : { [weak self] in
      self?.state.editing = nil
      self?.state.editors[name] = nil
      self?.drafts[name] = nil
      self?.rebuild()
    }, allowsEmpty: allowsEmpty, perform: perform)
    made.lines = lines
    if name == "comment" {
      made.changed = { [weak self] words in
        guard let self else { return }
        commentDrafts?.save(words, as: commentDraftName)
      }
    }
    state.editors[name] = made
    return made
  }
  private func finished(_ name: String) {
    state.editing = nil
    state.editors[name] = nil
    drafts[name] = nil
    rebuild()
    load()
  }

  func rebuild() {
    let focus = (window?.firstResponder as? NSTextView).flatMap { $0.isDescendant(of: self) && !$0.isFieldEditor ? $0 : nil }
    let place = body.contentView.bounds.origin
    head.clear()
    reviewCard.clear()
    reviewCard.isHidden = !state.reviewing
    body.column.clear()
    buildHead()
    codeBar.isHidden = state.tab != "Code"
    body.isHidden = state.tab == "Code" && diff != nil
    diff?.isHidden = state.tab != "Code"
    if state.detail != nil {
      switch state.tab {
      case "Guide": buildGuide()
      case "Timeline": buildTimeline()
      case "Code": buildCode()
      case "Artifacts": buildArtifacts()
      default: buildSummary()
      }
    }
    head.needsLayout = true
    body.needsLayout = true
    needsLayout = true
    layoutSubtreeIfNeeded()
    body.contentView.scroll(to: place)
    body.reflectScrolledClipView(body.contentView)
    if let focus, focus.window != nil { window?.makeFirstResponder(focus) }
  }

  func choose(_ tab: String) {
    state.tab = tab
    rebuild()
    body.contentView.scroll(to: NSPoint(x: 0, y: -body.contentInsets.top))
    switch tab {
    case "Code": loadDiff()
    case "Guide" where state.guide == nil: loadGuide()
    case "Artifacts" where state.artifacts == nil: loadArtifacts()
    default: break
    }
  }

  private func text(_ value: String, _ delta: CGFloat = -1, _ color: NSColor? = nil, _ weight: NSFont.Weight = .regular, selectable: Bool = false) -> PageNote {
    .make(value, s.font(delta, weight), color ?? s.text, selectable: selectable)
  }

  private func buildHead() {
    let detail = state.detail
    let number: Int = detail?.number ?? { if case .number(let value)? = ref["number"] { Int(value) } else { 0 } }()
    let repository = detail?.repository ?? entry?.repository ?? ""
    head.title.stringValue = detail?.title ?? entry?.title ?? NativeStrings.text("Pull request")
    head.title.toolTip = head.title.stringValue
    head.facts.stringValue = "\(repository) #\(number)"
    if state.editing == "title", let detail {
      head.extra.add(editor("title", "Title", value: detail.title, action: "Save", lines: 2, cancel: true) { [weak self] value in
        guard let self else { return }
        try await host.write("pullRequests.update", ref.merging(["title": .string(PageText.field(value))]) { $1 })
        state.detail?.title = PageText.field(value)
        page.updated(key) { $0.title = PageText.field(value) }
        finished("title")
      })
    }
    guard let detail else {
      if let problem = state.problem {
        head.extra.add(text(problem, -1, s.red))
        head.extra.add(PageFlow([PageControl(s, "Retry", symbol: "arrow.clockwise") { [weak self] in self?.load() }]), gap: 8)
      } else { head.facts.stringValue = NativeStrings.text("Loading pull request…") }
      return
    }
    let glyph = s.pullRequestGlyph(detail.state, draft: detail.isDraft)
    let line = NSMutableAttributedString()
    func fact(_ words: String, _ color: NSColor? = nil) {
      line.append(NSAttributedString(string: words, attributes: [.font: s.font(-2), .foregroundColor: color ?? s.muted]))
    }
    fact("● ", glyph.color)
    fact(NativeStrings.text(detail.state == "open" && detail.isDraft ? "Draft" : detail.state.capitalized), s.text)
    fact("  #\(detail.number)  \(detail.baseBranch) ← \(detail.headBranch)  ")
    fact(detail.changedFiles == 1 ? NativeStrings.text("1 file")
      : NativeStrings.text("%@ files").replacingOccurrences(of: "%@", with: detail.changedFiles.formatted()))
    fact("  +\(detail.additions.formatted())", s.green)
    fact(" −\(detail.deletions.formatted())", s.red)
    fact("  \(detail.author?.login ?? "ghost") · \(PageText.ago(detail.updatedAt))")
    let cut = NSMutableParagraphStyle()
    cut.lineBreakMode = .byTruncatingTail
    line.addAttribute(.paragraphStyle, value: cut, range: NSRange(location: 0, length: line.length))
    head.facts.attributedStringValue = line
    head.facts.toolTip = "\(repository) #\(number), \(line.string)"
    head.tools.items = actions(detail)
    if let note = state.note { head.extra.add(text(note, -2, s.red, selectable: true), gap: 6) }
    if let cleaned = state.cleaned {
      let color = cleaned.whole ? s.green : s.amber
      if cleaned.undo.isEmpty {
        head.extra.add(text(cleaned.text, -2, color), gap: 6)
      } else {
        let undo = PageControl(s, NativeStrings.text("Undo"), look: .quiet) { [weak self] in self?.undoCleanUp() }
        undo.isEnabled = !busy
        head.extra.add(PageFlow([s.label(cleaned.text, -2, color), undo]), gap: 6)
      }
      if let files = cleaned.localFiles {
        head.extra.add(text(files.words, -2, s.muted, selectable: true), gap: 4)
        let delete = PageControl(s, NativeStrings.text("Delete the folder copy too"), look: .danger) { [weak self] in
          self?.cleanUp(deleting: files)
        }
        delete.isEnabled = !busy
        head.extra.add(PageFlow([delete]), gap: 4)
        head.extra.add(text(NativeStrings.text("Deletes these files for good. Undo does not bring them back."), -2, s.muted), gap: 4)
      }
    }
    if let problem = state.problem { head.extra.add(text(problem + " Showing the last answer.", -2, s.amber), gap: 6) }
    if let old = state.reviewHead {
      head.extra.add(PageFlow([s.label("New commits were pushed. A merge or review still applies to \(old.prefix(7)).", -2, s.amber),
        PageControl(s, "Load new commits") { [weak self] in
          guard let self else { return }
          state.reviewHead = nil
          keepReview()
          clearDiff()
          rebuild()
          if state.tab == "Code" { loadDiff() }
        }]), gap: 6)
    }
    var tabs = detail.capabilities.diff ? ["Summary", "Code", "Timeline"] : ["Summary", "Timeline"]
    if guidesOn(detail) || state.guide?.guide != nil || state.tab == "Guide" { tabs.append("Guide") }
    if state.artifacts?.items.isEmpty == false || state.tab == "Artifacts" { tabs.append("Artifacts") }
    head.tabs.items = tabs.map { name in
      let tab = PageControl(s, name == "Code" && !state.pending.isEmpty ? "Code (\(state.pending.count))" : name, look: .quiet) { [weak self] in self?.choose(name) }
      tab.on = state.tab == name
      return tab
    }
    if state.tab == "Code", canReview(detail) {
      let caption = state.pending.isEmpty ? NativeStrings.text("Review")
        : NativeStrings.text("Submit review (%@)").replacingOccurrences(of: "%@", with: String(state.pending.count))
      let review = PageControl(s, caption) { [weak self] in self?.toggleReview() }
      review.on = state.reviewing
      head.review.items = [review]
    }
    if state.reviewing { buildReview(detail) }
  }

  private func guidesOn(_ detail: PullRequestDetail) -> Bool {
    page.workspace?.facts(for: detail.projectId).projectDefaults["reviewGuidesEnabled"] == .bool(true)
  }

  private func canReview(_ detail: PullRequestDetail) -> Bool {
    detail.state == "open" && !detail.capabilities.review.verdicts.isEmpty && !detail.viewerPermissions.verdicts.isEmpty
  }

  func toggleReview() {
    state.reviewing.toggle()
    rebuild()
    if state.reviewing, let text = state.editors["review"]?.text { window?.makeFirstResponder(text) }
  }

  override func cancelOperation(_ sender: Any?) { if state.reviewing { toggleReview() } }

  private func actions(_ detail: PullRequestDetail) -> [PageControl] {
    var row = [PageControl]()
    func asking(_ title: String, _ question: String, _ run: @escaping () -> Void) -> PageControl {
      let button = PageControl(s, title, look: .primary) {}
      button.run = { [weak button] in button?.ask(question, then: run) }
      return button
    }
    switch main(detail) {
    case .none: break
    case .review:
      row.append(PageControl(s, NativeStrings.text("Submit review (%@)").replacingOccurrences(of: "%@", with: String(state.pending.count)),
        look: .primary) { [weak self] in
          guard let self else { return }
          if state.tab != "Code" { choose("Code") }
          if !state.reviewing { toggleReview() }
        })
    case .conflicts:
      row.append(PageControl(s, NativeStrings.text("Resolve conflicts"), symbol: "exclamationmark.triangle", look: .primary) { [weak self] in
        self?.work(PullRequestHandoff.conflicts(detail), worktree: true)
      })
    case .checks:
      row.append(PageControl(s, NativeStrings.text("Fix checks"), look: .primary) { [weak self] in
        self?.work(PullRequestHandoff.fix(detail, checks: detail.checks.filter(\.failed)), worktree: true)
      })
    case .cleanUp:
      let button = PageControl(s, NativeStrings.text("Clean up"), look: .primary) { [weak self] in self?.cleanUp() }
      button.toolTip = NativeStrings.text("Deletes the merged branch and its folder copy, and settles the chat.")
      row.append(button)
    case .ready: row.append(PageControl(s, NativeStrings.text("Ready for review"), look: .primary) { [weak self] in self?.act("ready") })
    case .autoMerge: row.append(asking("Enable auto-merge", "Confirm auto-merge?") { [weak self] in self?.merge(auto: true) })
    case .merge(let blocked):
      let button = asking(PullRequestDetail.methodName(method ?? "merge"), "Confirm merge?") { [weak self] in self?.merge() }
      button.isEnabled = blocked == nil
      button.toolTip = blocked
      row.append(button)
    }
    let more = PageControl.icon(s, "More actions", "ellipsis") {}
    more.run = { [weak self, weak more] in if let self, let more { more.drop(moreMenu(detail)) } }
    row.append(more)
    row.forEach { $0.isEnabled = $0.isEnabled && !busy }
    return row
  }

  enum Main: Equatable { case review, conflicts, checks, ready, autoMerge, merge(blocked: String?), cleanUp, none }

  /// The one step the state of the request asks for. The others stay in the menu.
  func main(_ detail: PullRequestDetail) -> Main {
    if !state.pending.isEmpty, canReview(detail) { return .review }
    if detail.state == "merged", state.cleaned == nil, !chatsToSettle(detail).isEmpty { return .cleanUp }
    switch detail.primary {
    case .conflicts: return .conflicts
    case .ready: return .ready
    case .badge where detail.state == "open": return detail.checksState == "failing" ? .checks : .none
    case .autoMerge: return detail.checksState == "failing" ? .checks : .autoMerge
    case .merge(let blocked): return detail.checksState == "failing" ? .checks : .merge(blocked: blocked)
    case .badge, .none: return .none
    }
  }

  func checkoutMenu(_ detail: PullRequestDetail) -> NSMenu {
    let menu = pageMenu(s)
    menu.chatAction("In a folder copy") { [weak self] in self?.work("", worktree: true) }
    menu.items.last?.toolTip = "Its own folder and chat. Nothing you have open moves."
    menu.items.last?.subtitle("Its own folder and chat. Nothing you have open moves.")
    menu.chatAction("In this repository") { [weak self] in self?.work("", worktree: false) }
    menu.items.last?.toolTip = "Switches the branch you are working in."
    menu.items.last?.subtitle("Switches the branch you are working in.")
    return menu
  }

  func moreMenu(_ detail: PullRequestDetail) -> NSMenu {
    let menu = pageMenu(s)
    func ask(_ action: String, _ title: String, _ message: String, danger: Bool = false) {
      guard detail.allows(action) else { return }
      menu.chatAction(title) { [weak self] in
        guard let self, let window else { return }
        GeneralDialog.confirmation(s, title: title + "?", message: message, action: title, destructive: danger) { [weak self] in
          self?.act(action)
        }.present(on: window)
      }
    }
    for chat in state.linked.prefix(5) {
      menu.chatAction("Open chat: " + chat.title) { [weak self] in self?.page.workspace?.open(chat.id) }
    }
    if !state.linked.isEmpty { menu.addItem(.separator()) }
    menu.chatAction("Refresh") { [weak self] in
      guard let self else { return }
      run { view in
        try? await view.host.write("pullRequests.invalidate", ["reference": .object(view.ref)])
        view.load()
      }
    }
    let out = NSMenuItem(title: NativeStrings.text("Check out"), action: nil, keyEquivalent: "")
    out.submenu = checkoutMenu(detail)
    menu.addItem(out)
    if let command = detail.checkoutCommand {
      menu.chatAction(NativeStrings.text("Copy checkout command")) { SourceList.copy(command) }
      menu.items.last?.toolTip = command
    }
    menu.chatAction(NativeStrings.text("Copy branch name")) { SourceList.copy(detail.headBranch) }
    menu.addItem(.separator())
    menu.chatAction("Ask a question") { [weak self] in self?.chat(PullRequestHandoff.ask(detail)) }
    menu.chatAction("Explain this PR") { [weak self] in self?.chat(PullRequestHandoff.explain(detail)) }
    if let activity = state.activity {
      menu.chatAction("Fix findings in a chat") { [weak self] in self?.work(PullRequestHandoff.fix(detail, activity), worktree: true) }
    }
    if guidesOn(detail) { menu.chatAction(state.guide?.guide == nil ? "Write guide" : "Rewrite guide") { [weak self] in self?.choose("Guide"); self?.writeGuide() } }
    if let allowed = detail.maintainerCanModify, detail.capabilities.edit?.maintainerEdits == true {
      menu.chatAction("Allow edits from maintainers") { [weak self] in
        self?.send("pullRequests.update", ["maintainerCanModify": .bool(!allowed)]) { $0.state.detail?.maintainerCanModify = !allowed }
      }
      menu.items.last?.state = allowed ? .on : .off
    }
    menu.addItem(.separator())
    if detail.capabilities.edit?.changeRequest == true, detail.state == "open" {
      menu.chatAction("Edit title") { [weak self] in self?.state.editing = "title"; self?.rebuild() }
    }
    if detail.state == "open" {
      if detail.isDraft, detail.allows("ready") { menu.chatAction("Ready for review") { [weak self] in self?.act("ready") } }
      if !detail.isDraft, detail.allows("draft") { menu.chatAction("Convert to draft") { [weak self] in self?.act("draft") } }
      if case .badge(let word) = detail.primary, word.hasPrefix("Auto") {
        menu.chatAction(NativeStrings.text("Disable auto-merge")) { [weak self] in self?.act("disable-auto-merge") }
      }
      if case .autoMerge = detail.primary, main(detail) != .autoMerge {
        menu.chatAction(NativeStrings.text("Enable auto-merge")) { [weak self] in
          guard let self, let window else { return }
          GeneralDialog.confirmation(s, title: "Enable auto-merge?", message: "The pull request merges by itself when all checks pass.",
            action: "Enable auto-merge") { [weak self] in self?.merge(auto: true) }.present(on: window)
        }
      }
      if case .merge(nil) = detail.primary, main(detail) == .checks || main(detail) == .review {
        menu.chatAction("Merge now") { [weak self] in
          guard let self, let window else { return }
          GeneralDialog.confirmation(s, title: "Merge now?",
            message: detail.checksState == "failing" ? "Checks have not all passed." : "Your review is not sent yet.", action: "Merge now") { [weak self] in
            self?.merge()
          }.present(on: window)
        }
      }
      if case .autoMerge = detail.primary, detail.allows("merge") {
        menu.chatAction("Merge now") { [weak self] in
          guard let self, let window else { return }
          GeneralDialog.confirmation(s, title: "Merge now?", message: "Checks have not all passed.", action: "Merge now") { [weak self] in
            self?.merge()
          }.present(on: window)
        }
      }
      if (detail.behindBy ?? 0) > 0 { ask("update-branch", "Update branch", "\(detail.baseBranch) is merged into \(detail.headBranch).") }
      if (detail.workflowApprovalsRequired ?? 0) > 0 { ask("approve-workflows", "Approve workflows", "The waiting workflows run with the code of this pull request.") }
      if detail.allowedMethods.count > 1 {
        menu.choices("Merge method", detail.allowedMethods.map { (PullRequestDetail.methodName($0), $0) }, chosen: method) { [weak self] in
          self?.state.method = $0
          self?.rebuild()
        }
      }
    }
    menu.addItem(.separator())
    menu.chatAction("Open on \(detail.provider == "gitlab" ? "GitLab" : "GitHub")") { openWeb(detail.url) }
    menu.chatAction("Copy link") { SourceList.copy(detail.url) }
    menu.chatAction("Copy PR number") { SourceList.copy("\(detail.number)") }
    menu.addItem(.separator())
    if detail.state == "open" { ask("close", "Close", "The pull request closes without merging. You can reopen it.", danger: true) }
    if detail.state == "closed", detail.allows("reopen") { menu.chatAction("Reopen") { [weak self] in self?.act("reopen") } }
    if detail.state == "merged" { ask("revert", "Revert changes", "The host opens a new pull request that undoes this one.", danger: true) }
    if detail.state != "open" { ask("delete-branch", "Delete branch", "\(detail.headBranch) is removed from the host.", danger: true) }
    return menu
  }

  private func projectID() -> String? { if case .string(let id)? = ref["projectId"] { id } else { nil } }
  func chat(_ words: String) {
    if let id = projectID() { page.workspace?.startPageChat(words, project: id) }
  }

  func work(_ words: String, worktree: Bool) {
    guard let detail = state.detail, let project = projectID(), !busy else { return }
    busy = true
    state.note = nil
    rebuild()
    run { view in
      do {
        let made: PageCheckout = try await view.host.page("git.preparePullRequestThread",
          ["reference": .string(detail.url), "cwd": .string(detail.workspaceRoot), "mode": .string(worktree ? "worktree" : "local")])
        view.busy = false
        view.rebuild()
        view.page.workspace?.startPageChat(words, project: project, branch: made.branch, folder: made.worktreePath)
      } catch {
        view.busy = false
        view.state.note = "Could not check out the pull request. " + pageMessage(error)
        view.rebuild()
      }
    }
  }

  private func buildReview(_ detail: PullRequestDetail) {
    var rows = [PageControl]()
    let names = [("comment", "Comment"), ("approve", "Approve"), ("request-changes", "Request changes")]
      .filter { detail.capabilities.review.verdicts.contains($0.0) && detail.viewerPermissions.verdicts.contains($0.0) }
    if !names.contains(where: { $0.0 == state.verdict }) { state.verdict = names.first?.0 ?? "comment" }
    reviewCard.paint(s.panel, s.corner(Measures.cardRadius), s.line)
    for (value, title) in names {
      let choice = PageControl(s, NativeStrings.text(title), symbol: state.verdict == value ? "largecircle.fill.circle" : "circle", look: .quiet) { [weak self] in
        guard let self else { return }
        drafts["review"] = state.editors["review"]?.text.string
        state.editors["review"] = nil
        state.verdict = value
        rebuild()
      }
      choice.setAccessibilityRole(.radioButton)
      choice.on = state.verdict == value
      rows.append(choice)
    }
    let needs = state.verdict == "request-changes", bare = state.verdict == "comment" && state.pending.isEmpty
    let prompt = needs ? "Summarize your review (required to request changes)"
      : bare ? "Summarize your review or add line comments" : "Summarize your review (optional)"
    if state.editors["review"].map({ $0.accepts != !(needs || bare) }) == true {
      drafts["review"] = state.editors["review"]?.text.string
      state.editors["review"] = nil
    }
    let editor = editor("review", prompt, action: "Submit review", lines: 3, allowsEmpty: !(needs || bare)) { [weak self] value in
      try await self?.submitReview(value)
    }
    editor.question = reviewQuestion
    editor.changed = { [weak self] in self?.drafts["review"] = $0 }
    editor.removeFromSuperview()
    reviewCard.add(editor)
    for (index, row) in rows.enumerated() { reviewCard.add(PageFlow([row]), gap: index == 0 ? 8 : 0) }
    if !state.pending.isEmpty {
      reviewCard.add(text(state.pending.count == 1 ? NativeStrings.text("1 line comment goes with it")
        : NativeStrings.text("%@ line comments go with it").replacingOccurrences(of: "%@", with: String(state.pending.count)), -2, s.muted), gap: 6)
    }
  }

  func submitReview(_ words: String) async throws {
    guard !state.review.sending else { throw FoxClientError.rejected("This review is already being sent.") }
    let review = state.review
    review.sending = true
    defer { review.sending = false }
    let sent = state.pending
    var input: [String: JSONValue] = ["verdict": .string(state.verdict), "body": .string(words.trimmingCharacters(in: .whitespacesAndNewlines))]
    input["expectedHeadSha"] = (state.reviewHead ?? state.detail?.headSha).map(JSONValue.string)
    input["comments"] = .array(sent.map { one in
      var fields: [String: JSONValue] = ["path": .string(one.path), "position": one.position, "body": .string(one.body)]
      fields["startPosition"] = one.start
      return .object(fields)
    })
    do { try await host.write("pullRequests.submitReview", ref.merging(input) { $1 }) }
    catch {
      let reason = "The review could not be submitted. \(pageMessage(error)) Your draft is still here to try again."
      if latest !== self { page.workspace?.report(reason) }
      throw FoxClientError.rejected(reason)
    }
    let view = latest
    state.pending.removeAll(where: sent.contains)
    state.reviewing = !state.pending.isEmpty
    keepReview()
    if state.pending.isEmpty, state.reviewHead != nil {
      state.reviewHead = nil
      view.clearDiff()
    }
    page.workspace?.report("Review submitted")
    view.finished("review")
  }

  private func section(_ title: String, _ controls: [NSView] = []) {
    body.column.add(PageFlow([s.label(title, 0, s.text, .semibold)] + controls, gap: 10), gap: 18)
  }

  private func buildSummary() {
    guard let detail = state.detail else { return }
    let column = body.column
    var people: [NSView] = [s.label("Reviewers", -2, s.muted)]
    people += detail.reviewers.isEmpty ? [s.label("None", -2, s.muted)] : detail.reviewers.map { PageChip(s, $0.login) }
    if detail.capabilities.reviewers.request, detail.viewerPermissions.requestReviewers, detail.state == "open" {
      let add = PageControl.icon(s, "Request a review", "plus") {}
      add.run = { [weak self, weak add] in if let self, let add { pickReviewer(add) } }
      people.append(add)
    }
    column.add(PageFlow(people))
    var labels: [NSView] = [s.label("Labels", -2, s.muted)]
    labels += detail.labels.isEmpty ? [s.label("None", -2, s.muted)] : detail.labels.map { PageChip(s, $0.name, dot: PageChip.color($0.color) ?? s.muted) }
    if detail.capabilities.labels == true, detail.viewerPermissions.labels != false {
      let change = PageControl.icon(s, "Change labels", "pencil") {}
      change.run = { [weak self, weak change] in if let self, let change { pickLabel(change) } }
      labels.append(change)
    }
    column.add(PageFlow(labels), gap: 6)

    let canEdit = detail.capabilities.edit?.changeRequest == true && state.editing != "body"
    section("Description", canEdit ? [PageControl.icon(s, "Edit description", "pencil") { [weak self] in self?.state.editing = "body"; self?.rebuild() }] : [])
    if state.editing == "body" {
      column.add(editor("body", "Description", value: detail.body, action: "Save", lines: 12, cancel: true, allowsEmpty: true) { [weak self] value in
        guard let self else { return }
        try await host.write("pullRequests.update", ref.merging(["body": .string(value)]) { $1 })
        state.detail?.body = value
        finished("body")
      }, gap: 8)
    } else if PageText.readable(detail.body) != nil {
      column.add(PageMarkdown.make(detail.body, s), gap: 8)
      for address in pagePictures(detail.body) { column.add(PagePicture(s, address), gap: 8) }
    } else { column.add(text("No description provided.", -1, s.muted), gap: 8) }
    addReactions(state.activity?.reactions ?? [], subject: nil)

    let open = state.checksOpen ?? detail.checks.contains(where: \.failed)
    let fold = PageControl.icon(s, open ? "Hide checks" : "Show checks", open ? "chevron.down" : "chevron.right") { [weak self] in
      self?.state.checksOpen = !open
      self?.rebuild()
    }
    section("Checks", detail.checks.isEmpty ? [] : [s.label(PullRequestCheck.summary(detail.checks), -2, s.muted), fold])
    if detail.checks.isEmpty { column.add(text("No checks reported.", -1, s.muted), gap: 6) }
    if open {
      for check in detail.checks {
        let tint = check.failed ? s.red : check.status == "success" ? s.green : ["pending", "action-required"].contains(check.status) ? s.amber : s.muted
        let mark = NSImageView(image: s.symbol(check.failed ? "xmark.circle.fill" : check.status == "success" ? "checkmark.circle.fill" : "circle.dashed", size: 12) ?? NSImage())
        mark.contentTintColor = tint
        let row: [NSView] = [mark, check.failed
          ? PageControl(s, check.name, look: .quiet) { [weak self] in self?.toggleLog(check) } : s.label(check.name, -1, s.text),
          s.label(check.description ?? check.word, -2, s.muted)]
        var actions = [NSView]()
        if let url = check.url { actions.append(PageControl.icon(s, "Open \(check.name)", "arrow.up.right") { openWeb(url) }) }
        if check.failed { actions.append(PageControl(s, NativeStrings.text("Fix"), look: .quiet) { [weak self] in self?.work(PullRequestHandoff.fix(detail, check: check), worktree: true) }) }
        column.add(PullRequestCheckRow(row, actions: actions), gap: 4)
        if let log = state.logs[check.name] {
          if let log {
            let card = PageColumn()
            card.inset = 12
            card.padding = 8
            card.paint(s.panel, s.corner(Measures.controlRadius))
            card.add(PageNote.make(log, s.font(-3, mono: true), s.text, selectable: true))
            column.add(card, gap: 4)
          } else { column.add(text("Loading log…", -2, s.muted), gap: 4) }
        }
      }
    }
    buildComments(detail)
  }

  func toggleLog(_ check: PullRequestCheck) {
    let name = check.name
    if state.logs.removeValue(forKey: name) != nil { return rebuild() }
    state.logs.updateValue(nil, forKey: name)
    rebuild()
    Task { [weak self, host, ref] in
      let words: String
      do {
        let answer: PullRequestCheckLog = try await host.page("pullRequests.checkLog", ref.merging(["check": .string(name)]) { $1 })
        let lines = (answer.log ?? "").trimmingCharacters(in: .newlines).components(separatedBy: "\n").suffix(40).joined(separator: "\n")
        words = lines.isEmpty ? answer.detail ?? NativeStrings.text("This check has no log.") : lines
      } catch { words = error.localizedDescription }
      guard let self, state.logs.keys.contains(name) else { return }
      state.logs.updateValue(words, forKey: name)
      rebuild()
    }
  }

  private func buildComments(_ detail: PullRequestDetail) {
    let column = body.column
    guard let activity = state.activity else {
      section("Comments")
      column.add(text(state.problems["activity"] ?? "Loading comments…", -1, state.problems["activity"] == nil ? s.muted : s.red), gap: 6)
      return
    }
    let filter = PageControl(s, "Filter", symbol: "line.3.horizontal.decrease", look: .quiet) {}
    filter.run = { [weak self, weak filter] in
      guard let self, let filter else { return }
      let menu = pageMenu(s)
      menu.chatAction("Bot comments") { [weak self] in self?.state.bots.toggle(); self?.rebuild() }
      menu.items.last?.state = state.bots ? .on : .off
      menu.chatAction("Resolved or dismissed") { [weak self] in self?.state.resolved.toggle(); self?.rebuild() }
      menu.items.last?.state = state.resolved ? .on : .off
      filter.drop(menu)
    }
    let order = PageControl(s, state.newest ? "Newest first" : "Oldest first", look: .quiet) { [weak self] in self?.state.newest.toggle(); self?.rebuild() }
    section("Comments (\(activity.commentCount))", [filter, order])
    if detail.capabilities.comment, detail.viewerPermissions.comment {
      column.add(editor("comment", "Leave a comment", action: "Comment", lines: 3) { [weak self] value in
        guard let self else { return }
        try await host.write("pullRequests.comment", ref.merging(["body": .string(value)]) { $1 })
        load()
      }, gap: 8)
    }
    let items = activity.conversation(bots: state.bots, resolved: state.resolved, newestFirst: state.newest)
    if items.isEmpty { column.add(text(activity.commentCount == 0 ? "No comments yet." : "No comments under this filter.", -1, s.muted), gap: 10) }
    items.prefix(state.shown).forEach { add($0, detail) }
    if items.count > state.shown {
      column.add(PageFlow([PageControl(s, "Show \(min(10, items.count - state.shown)) more") { [weak self] in self?.state.shown += 10; self?.rebuild() }]), gap: 12)
    }
    if activity.commentsTruncated {
      column.add(PageFlow([PageControl(s, "Read the rest on the host", symbol: "arrow.up.right", look: .quiet) { openWeb(detail.url) }]), gap: 8)
    }
  }

  func card(_ comment: PullRequestActivity.Comment, _ detail: PullRequestDetail, tools: [NSView] = []) -> PageColumn {
    let box = PageColumn()
    var line: [NSView] = [s.label(comment.author?.login ?? "ghost", -1, s.text, .medium)]
    if comment.author?.isBot == true { line.append(PageChip(s, "Bot", ink: s.muted)) }
    if let verdict = comment.verdict {
      line.append(PageChip(s, verdict, dot: verdict == "Approved" ? s.green : verdict == "Changes requested" ? s.red : s.muted))
    }
    line.append(s.label(PageText.ago(comment.createdAt) + (comment.editedAt == nil ? "" : " · edited"), -2, s.muted))
    let more = PageControl.icon(s, "Comment actions", "ellipsis") {}
    more.run = { [weak self, weak more] in
      guard let self, let more else { return }
      let menu = pageMenu(s)
      if comment.canEdit == true, detail.capabilities.edit?.comment == true {
        menu.chatAction("Edit") { [weak self] in self?.state.editing = comment.id; self?.rebuild() }
      }
      menu.chatAction("Fix in a chat") { [weak self] in self?.work(PullRequestHandoff.fix(detail, comment: comment), worktree: true) }
      if let url = comment.url {
        menu.chatAction("Copy link") { SourceList.copy(url) }
        menu.chatAction("Open on the web") { openWeb(url) }
      }
      menu.chatAction("Copy text") { SourceList.copy(comment.body) }
      more.drop(menu)
    }
    box.add(PageFlow(line + tools + [more], gap: 8))
    if state.editing == comment.id {
      box.add(editor(comment.id, "Edit comment", value: comment.body, action: "Save", cancel: true) { [weak self] value in
        guard let self else { return }
        try await host.write("pullRequests.updateComment", ref.merging(["commentId": .string(comment.id),
          "kind": .string(comment.kind ?? "issue-comment"), "body": .string(value)]) { $1 })
        finished(comment.id)
      }, gap: 6)
    } else if PageText.readable(comment.body) != nil {
      box.add(PageMarkdown.make(comment.body, s), gap: 6)
      for address in pagePictures(comment.body) { box.add(PagePicture(s, address), gap: 8) }
    }
    if let row = reactions(comment.reactions ?? [], subject: comment.id) { box.add(row, gap: 6) }
    return box
  }

  private func addReactions(_ list: [PageReaction], subject: String?) {
    if let row = reactions(list, subject: subject) { body.column.add(row, gap: 8) }
  }
  private func reactions(_ list: [PageReaction], subject: String?) -> PageFlow? {
    guard state.detail?.capabilities.reactions == true else { return nil }
    return reactionRow(s, list) { [weak self] content, reacted in
      var input: [String: JSONValue] = ["content": .string(content), "reacted": .bool(reacted)]
      input["subjectId"] = subject.map(JSONValue.string)
      self?.send("pullRequests.setReaction", input) { view in
        guard var activity = view.state.activity else { return }
        if let subject {
          for index in activity.comments.indices where activity.comments[index].id == subject {
            activity.comments[index].reactions = PageReaction.toggled(activity.comments[index].reactions ?? [], content)
          }
          for thread in activity.reviewThreads.indices {
            for index in activity.reviewThreads[thread].comments.indices where activity.reviewThreads[thread].comments[index].id == subject {
              let old = activity.reviewThreads[thread].comments[index].reactions ?? []
              activity.reviewThreads[thread].comments[index].reactions = PageReaction.toggled(old, content)
            }
          }
        } else { activity.reactions = PageReaction.toggled(activity.reactions ?? [], content) }
        view.state.activity = activity
      }
    }
  }

  private func framed(_ column: PageColumn) -> PageColumn {
    column.paint(s.panel, s.corner(Measures.controlRadius), s.windowLine)
    column.inset = 12
    column.padding = 10
    return column
  }

  private func add(_ item: PullRequestActivity.Item, _ detail: PullRequestDetail) {
    switch item {
    case .comment(let one): body.column.add(framed(card(one, detail)), gap: 10)
    case .thread(let one): body.column.add(threadCard(one, detail), gap: 10)
    case .commit(let one):
      let copy = PageControl(s, String(one.oid.prefix(7)), look: .quiet) { SourceList.copy(one.oid) }
      copy.toolTip = "Copy commit"
      body.column.add(PageFlow([s.label("Commit", -2, s.muted), copy, s.label(one.messageHeadline, -1, s.text),
        s.label(PageText.ago(one.committedDate), -2, s.muted)], gap: 8), gap: 8)
    case .event(let words, let date): body.column.add(PageFlow([s.label(words, -1, s.text), s.label(PageText.ago(date), -2, s.muted)], gap: 8), gap: 8)
    }
  }

  func threadCard(_ thread: PullRequestActivity.Thread, _ detail: PullRequestDetail) -> PageColumn {
    let box = framed(PageColumn())
    var line = [NSView]()
    if let path = thread.path {
      let place = PageControl(s, path + (thread.line.map { ":\($0)" } ?? ""), symbol: "doc.text", look: .quiet) { [weak self] in
        self?.choose("Code")
        self?.diff?.revealPath = path
      }
      line.append(place)
    }
    if thread.isResolved { line.append(PageChip(s, "Resolved", dot: s.green)) }
    if thread.isOutdated { line.append(PageChip(s, "Outdated", ink: s.muted)) }
    if !line.isEmpty { box.add(PageFlow(line)) }
    for comment in thread.comments { box.add(card(comment, detail), gap: 10) }
    if let cursor = thread.nextCommentsCursor {
      box.add(PageFlow([PageControl(s, "Load more replies") { [weak self] in self?.loadReplies(thread.id, cursor) }]), gap: 8)
    }
    let name = "reply-" + thread.id
    if state.editing == name {
      box.add(editor(name, "Reply", action: "Reply", lines: 3, cancel: true) { [weak self] value in
        guard let self else { return }
        try await host.write("pullRequests.replyToThread", ref.merging(["threadId": .string(thread.id), "body": .string(value)]) { $1 })
        finished(name)
      }, gap: 8)
    } else {
      var tools = [PageControl]()
      if detail.capabilities.review.reply, detail.viewerPermissions.comment {
        tools.append(PageControl(s, "Reply") { [weak self] in
          self?.state.editing = name
          self?.rebuild()
          self?.window?.makeFirstResponder(self?.state.editors[name]?.text)
        })
      }
      if detail.capabilities.review.resolve, detail.viewerPermissions.resolve, thread.canResolve != false {
        tools.append(PageControl(s, thread.isResolved ? "Unresolve" : "Resolve") { [weak self] in
          self?.send("pullRequests.setThreadResolution", ["threadId": .string(thread.id), "resolved": .bool(!thread.isResolved)]) { view in
            guard let index = view.state.activity?.reviewThreads.firstIndex(where: { $0.id == thread.id }) else { return }
            view.state.activity?.reviewThreads[index].isResolved = !thread.isResolved
          }
        })
      }
      tools.append(PageControl(s, "Fix in a chat", look: .quiet) { [weak self] in
        self?.work(PullRequestHandoff.fix(detail, thread: thread), worktree: true)
      })
      box.add(PageFlow(tools), gap: 8)
    }
    return box
  }

  private struct Replies: Decodable, Sendable { let comments: [PullRequestActivity.Comment]; let nextCursor: String? }
  private func loadReplies(_ id: String, _ cursor: String) {
    run { view in
      do {
        let more: Replies = try await view.host.page("pullRequests.threadComments", view.ref.merging(["threadId": .string(id), "cursor": .string(cursor)]) { $1 })
        guard let index = view.state.activity?.reviewThreads.firstIndex(where: { $0.id == id }) else { return }
        view.state.activity?.reviewThreads[index].comments += more.comments
        view.state.activity?.reviewThreads[index].nextCommentsCursor = more.nextCursor
      } catch { view.state.note = pageMessage(error) }
      view.rebuild()
    }
  }

  private func buildTimeline() {
    guard let detail = state.detail else { return }
    guard let activity = state.activity else {
      body.column.add(text(state.problems["activity"] ?? "Loading timeline…", -1, s.muted))
      return
    }
    body.column.add(PageFlow([PageControl(s, state.newest ? "Newest first" : "Oldest first", look: .quiet) { [weak self] in
      self?.state.newest.toggle()
      self?.rebuild()
    }]))
    let items = activity.timeline(detail, newestFirst: state.newest)
    items.prefix(max(40, state.shown * 4)).forEach { add($0, detail) }
    if items.count > max(40, state.shown * 4) {
      body.column.add(PageFlow([PageControl(s, "Show more") { [weak self] in self?.state.shown += 10; self?.rebuild() }]), gap: 12)
    }
  }

  private func pickReviewer(_ anchor: NSView) {
    PagePicker(s, prompt: "Search people with access", empty: "No people to ask.", missing: "Nobody matches.") { [host, ref] query in
      let answer: PageCandidates = try await host.page("pullRequests.reviewerCandidates", ref.merging(query.isEmpty ? [:] : ["query": .string(query)]) { $1 })
      return answer.candidates.map { .init(id: ($0.id ?? "") + "\n" + ($0.kind ?? "user"), title: $0.login ?? $0.name ?? "",
        detail: $0.isRequested == true ? "Already asked" : $0.name, on: $0.isRequested == true) }
    } choose: { [weak self] row in
      let parts = row.id.components(separatedBy: "\n")
      self?.send("pullRequests.requestReviewers", ["reviewers": .array([.object(["id": .string(parts[0]), "kind": .string(parts.last ?? "user")])]),
        "requested": .bool(!row.on)]) { view in
        if row.on { view.state.detail?.reviewers.removeAll { $0.login == row.title } } else { view.state.detail?.reviewers.append(PagePerson(row.title)) }
      }
    }.show(from: anchor)
  }

  private func pickLabel(_ anchor: NSView) {
    PagePicker(s, prompt: "Search labels", empty: "This repository has no labels.", missing: "No labels match.") { [host, ref] query in
      let answer: PageCandidates = try await host.page("pullRequests.labelCandidates", ref)
      return answer.candidates.filter { query.isEmpty || PageText.fold($0.name ?? "").contains(PageText.fold(query)) }.map {
        .init(id: $0.name ?? "", title: $0.name ?? "", detail: $0.description?.isEmpty == false ? $0.description : nil,
          color: PageChip.color($0.color) ?? .gray, on: $0.isApplied == true)
      }
    } choose: { [weak self] row in
      self?.send("pullRequests.setLabels", ["labels": .array([.string(row.id)]), "applied": .bool(!row.on)]) { view in
        if row.on { view.state.detail?.labels.removeAll { $0.name == row.id } }
        else { view.state.detail?.labels.append(PageLabel(name: row.id, color: row.color?.hexText)) }
        if let labels = view.state.detail?.labels { view.page.updated(view.key) { $0.labels = labels } }
      }
    }.show(from: anchor)
  }

  private func loadGuide() {
    run { view in
      do {
        view.state.guide = try await view.host.page("pullRequests.reviewGuide", view.ref)
        view.state.problems["guide"] = nil
      } catch { view.state.problems["guide"] = pageMessage(error) }
      view.rebuild()
      if view.state.guide?.run?._tag == "running" {
        try? await Task.sleep(for: .seconds(4))
        if !Task.isCancelled, view.window != nil { view.loadGuide() }
      }
    }
  }
  func writeGuide() {
    send("pullRequests.generateReviewGuide", [:]) { $0.loadGuide() }
  }

  private func buildGuide() {
    let column = body.column
    guard let guide = state.guide else {
      column.add(text(state.problems["guide"] ?? "Loading guide…", -1, state.problems["guide"] == nil ? s.muted : s.red))
      return
    }
    if guide.run?._tag == "running" {
      column.add(PageEmpty(s, symbol: "hourglass", "Writing a review guide",
        "An agent is reading the change. A large one takes a few minutes. You can leave; you will be told when it is ready."), gap: 30)
      return
    }
    if guide.run?._tag == "failed" {
      column.add(PageEmpty(s, symbol: "exclamationmark.triangle", "Could not write a review guide", guide.run?.detail ?? "",
        [PageControl(s, "Try again") { [weak self] in self?.writeGuide() }]), gap: 30)
      return
    }
    guard let written = guide.guide else {
      column.add(PageEmpty(s, symbol: "map", "No review guide yet",
        "A guide is a tour of the change: stops through the code in reading order, with the calls only a maintainer can make.",
        [PageControl(s, "Write guide", look: .primary) { [weak self] in self?.writeGuide() }]), gap: 30)
      return
    }
    if let now = guide.currentHeadSha, now != written.headSha {
      column.add(PageFlow([s.label("Written before the latest push.", -2, s.amber), PageControl(s, "Rewrite") { [weak self] in self?.writeGuide() }], gap: 10))
    }
    for (index, stop) in written.stops.enumerated() {
      let box = framed(PageColumn())
      box.add(text("\(index + 1). \(stop.title)", 0, nil, .semibold))
      box.add(PageMarkdown.make(stop.summary, s), gap: 6)
      if let attention = stop.attention { box.add(text(attention.note, -1, s.amber), gap: 6) }
      for excerpt in stop.excerpts {
        box.add(PageFlow([PageControl(s, "\(excerpt.path):\(excerpt.start)–\(excerpt.end)", symbol: "doc.text", look: .quiet) { [weak self] in self?.reveal(excerpt.path) },
          s.label(excerpt.caption, -2, s.muted)], gap: 8), gap: 6)
      }
      for file in stop.files {
        box.add(PageFlow([PageControl(s, file.path, symbol: "doc.text", look: .quiet) { [weak self] in self?.reveal(file.path) }]
          + (file.note.map { [s.label($0, -2, s.muted)] } ?? []), gap: 8), gap: 4)
      }
      for note in stop.notes {
        box.add(text("\(note.title) (\(note.path):\(note.line))", -1, nil, .medium), gap: 8)
        box.add(PageMarkdown.make(note.body, s), gap: 3)
      }
      for question in stop.questions { box.add(text("Decide: " + question, -1), gap: 6) }
      column.add(box, gap: 12)
    }
  }
  private func reveal(_ path: String) {
    choose("Code")
    diff?.revealPath = path
  }

  private func loadArtifacts() {
    if state.tab == "Artifacts" {
      state.artifacts = nil
      rebuild()
    }
    run { view in
      var input: [String: JSONValue] = ["page": .number(Double(view.state.artifactPage))]
      input["headSha"] = view.state.detail?.headSha.map(JSONValue.string)
      do {
        view.state.artifacts = try await view.host.page("pullRequests.artifacts", view.ref.merging(input) { $1 })
        view.state.problems["artifacts"] = nil
      } catch { view.state.problems["artifacts"] = pageMessage(error) }
      if view.state.tab == "Artifacts" || view.state.artifacts?.items.isEmpty == false { view.rebuild() }
    }
  }
  private func buildArtifacts() {
    let column = body.column
    guard let artifacts = state.artifacts else {
      if let problem = state.problems["artifacts"] {
        column.add(PageEmpty(s, symbol: "exclamationmark.triangle", "Could not load artifacts", problem,
          [PageControl(s, "Retry") { [weak self] in self?.loadArtifacts() }]), gap: 30)
      } else { column.add(text("Loading artifacts…", -1, s.muted)) }
      return
    }
    if artifacts.items.isEmpty { column.add(PageEmpty(s, symbol: "photo.on.rectangle", "No artifacts for this revision", ""), gap: 30) }
    for item in artifacts.items {
      let box = framed(PageColumn())
      box.add(PageFlow([s.label(item.name, -1, s.text, .medium), s.label(item.author ?? "", -2, s.muted)], gap: 8))
      if let words = item.markdown {
        box.add(PageMarkdown.make(words, s), gap: 6)
        for address in pagePictures(words) { box.add(PagePicture(s, address), gap: 8) }
      }
      column.add(box, gap: 10)
    }
    if state.artifactPage > 1 || artifacts.hasNextPage {
      let before = PageControl(s, "Previous") { [weak self] in self?.state.artifactPage -= 1; self?.loadArtifacts() }
      before.isEnabled = state.artifactPage > 1
      let after = PageControl(s, "Next") { [weak self] in self?.state.artifactPage += 1; self?.loadArtifacts() }
      after.isEnabled = artifacts.hasNextPage
      column.add(PageFlow([before, after]), gap: 12)
    }
  }

  static let fileLimit = 400, openLimit = 1_500, hardLimit = 5_000

  func loadDiff(more: Bool = false) {
    guard !state.diffLoading, state.patches.isEmpty || more, state.detail != nil else { return }
    state.diffLoading = true
    state.problems["diff"] = nil
    rebuild()
    run { view in
      var input = [String: JSONValue]()
      if more { input["cursor"] = view.state.diffCursor.map(JSONValue.string) }
      input["commit"] = view.state.commit.map(JSONValue.string)
      do {
        let answer: PullRequestDiffPage = try await view.host.page("pullRequests.diff", view.ref.merging(input) { $1 })
        guard !Task.isCancelled else { return }
        view.state.patches.append(answer.patch)
        view.state.diffCursor = answer.nextCursor
        view.state.diffTruncated = view.state.diffTruncated || answer.truncated && answer.nextCursor == nil
      } catch {
        guard !Task.isCancelled else { return }
        view.state.problems["diff"] = pageMessage(error)
      }
      view.state.diffLoading = false
      view.showDiff()
      if view.state.viewed == nil, view.state.detail?.capabilities.viewedFiles != nil,
        let seen: PullRequestViewed = try? await view.host.page("pullRequests.filesViewed", view.ref)
      {
        view.state.viewed = Dictionary(seen.files.map { ($0.path, $0.state) }) { _, new in new }
        view.state.collapsed.formUnion(seen.files.filter { $0.state == "viewed" }.map(\.path))
        view.diff?.collapsed = view.state.collapsed
        view.diff?.needsLayout = true
      }
      view.rebuild()
    }
  }

  private func showDiff() {
    guard !state.patches.isEmpty else { return }
    let view = diff ?? ChangesInlineDiff(s)
    if diff == nil {
      addSubview(view, positioned: .below, relativeTo: codeBar)
      diff = view
    }
    view.setPatch(state.patches.joined(separator: "\n"))
    var total = 0
    for file in view.files where state.seenFiles.insert(file.path).inserted {
      let size = file.added + file.removed
      total += size
      if size > Self.fileLimit || total > Self.openLimit { state.collapsed.insert(file.path) }
    }
    for file in view.files where (view.patches[file.path]?.utf8.count ?? 0) > Self.hardLimit * 200 || file.added + file.removed > Self.hardLimit {
      view.patches[file.path] = "Diff too large to display."
    }
    for file in view.files where view.patches[file.path]?.contains("@@ ") == false && view.patches[file.path] != "Diff too large to display." {
      view.patches[file.path] = "No text diff for this file."
    }
    view.collapsed = state.collapsed
    view.options = state.options
    view.split = state.split
    view.showTests = { [weak self] in self?.option { $0.hideTests = false } }
    view.accessory = { [weak self] path in self?.fileTools(path) }
    view.notes = { [weak self] path in self?.inline(path) ?? [] }
    if state.detail?.capabilities.review.inlineComment == true, state.detail?.state == "open" {
      view.lineComment = { [weak self] path, old, lines, words in self?.remark(path, old, lines, words) ?? false }
      view.agentComment = { [weak self] path, old, lines, words in
        guard let self, let detail = state.detail else { return false }
        let excerpt = lines.map { "> " + String($0.kind) + $0.text }.joined(separator: "\n")
        work(PullRequestHandoff.context(detail) + "\n\(path):\((old ? lines.first?.old : lines.first?.new) ?? 0)\n\(excerpt)\n\n\(words)", worktree: true)
        return true
      }
    }
  }
  private func option(_ edit: (inout ChangesDiffOptions) -> Void) {
    edit(&state.options)
    diff?.options = state.options
    diff?.needsLayout = true
    rebuild()
  }

  private func fileTools(_ path: String) -> PageFlow? {
    guard let status = state.detail?.capabilities.viewedFiles != nil ? state.viewed?[path] ?? "unviewed" : nil else { return nil }
    let mark = PageControl(s, status == "dismissed" ? "Changed" : "Viewed", symbol: status == "viewed" ? "checkmark.square.fill" : "square", look: .quiet) {
      [weak self] in self?.setViewed(path, status != "viewed")
    }
    mark.setAccessibilityLabel("Viewed \(path)")
    mark.setAccessibilityRole(.checkBox)
    mark.on = status == "viewed"
    return PageFlow([mark])
  }

  func setViewed(_ path: String, _ value: Bool) {
    let before = state.viewed?[path]
    func apply(_ word: String?) {
      state.viewed = state.viewed ?? [:]
      state.viewed?[path] = word
      if word == "viewed" { state.collapsed.insert(path) } else { state.collapsed.remove(path) }
      diff?.collapsed = state.collapsed
      diff?.needsLayout = true
    }
    apply(value ? "viewed" : "unviewed")
    run { view in
      do {
        try await view.host.write("pullRequests.setFilesViewed", view.ref.merging(["files": .array([.object(["path": .string(path), "viewed": .bool(value)])])]) { $1 })
      } catch {
        apply(before)
        view.state.note = pageMessage(error)
        view.rebuild()
      }
    }
  }

  static func position(_ line: ChangesInlineDiff.Line, old: Bool) -> JSONValue {
    let before = JSONValue.number(Double(line.old ?? 0)), after = JSONValue.number(Double(line.new ?? 0))
    switch line.kind {
    case "+": return .object(["kind": .string("added"), "newLine": after])
    case "-": return .object(["kind": .string("deleted"), "oldLine": before])
    default: return .object(["kind": .string("context"), "oldLine": before, "newLine": after, "side": .string(old ? "left" : "right")])
    }
  }

  func remark(_ path: String, _ old: Bool, _ lines: [ChangesInlineDiff.Line], _ words: String) -> Bool {
    guard let comment = ReviewDraftComment(path, old: old, lines, words) else { return false }
    state.pending.append(comment)
    keepReview()
    diff?.needsLayout = true
    rebuild()
    return true
  }

  private func inline(_ path: String) -> [(anchor: String, view: any Fitted)] {
    guard let detail = state.detail else { return [] }
    let threads = (state.activity?.reviewThreads ?? []).filter { $0.path == path && $0.line != nil && (state.resolved || !$0.isResolved) && !$0.isOutdated }
      .map { thread in ((thread.side == "left" ? "-" : "+") + "\(thread.line ?? 0)", threadCard(thread, detail) as any Fitted) }
    let mine = state.pending.filter { $0.path == path }.map { one in
      let box = framed(PageColumn())
      box.add(text(one.body, -1))
      box.add(PageFlow([s.label("Pending. Sent when you submit the review", -2, s.amber),
        PageControl(s, "Discard this comment", look: .quiet) { [weak self] in
          self?.state.pending.removeAll { $0.id == one.id }
          self?.keepReview()
          self?.diff?.needsLayout = true
          self?.rebuild()
        }], gap: 8), gap: 6)
      return (one.anchor, box as any Fitted)
    }
    return threads + mine
  }

  private func buildCode() {
    guard let detail = state.detail else { return }
    if let diff {
      state.collapsed = diff.collapsed
      let folded = diff.visibleFiles.allSatisfy { diff.collapsed.contains($0.path) }
      let scope = PageControl(s, state.commit.map { "Commit " + $0.prefix(7) } ?? "All commits", look: .quiet) {}
      scope.disclosure = true
      scope.run = { [weak self, weak scope] in
        guard let self, let scope else { return }
        let menu = pageMenu(s)
        for (title, oid) in [("All commits", String?.none)] + (state.activity?.commits ?? []).reversed().map({ ($0.messageHeadline, $0.oid) }) {
          menu.chatAction(title) { [weak self] in
            guard let self else { return }
            clearDiff()
            state.commit = oid
            loadDiff()
          }
          menu.items.last?.state = state.commit == oid ? .on : .off
        }
        scope.drop(menu)
      }
      let fold = PageControl.icon(s, folded ? "Expand all files" : "Collapse all files", folded ? "chevron.down.2" : "chevron.up.2") { [weak self] in
        self?.diff?.setCollapsed(!folded)
        self?.rebuild()
      }
      let tree = PageControl.icon(s, state.options.showFileTree ? "Hide file tree" : "Show file tree", "sidebar.right") { [weak self] in self?.option { $0.showFileTree.toggle() } }
      tree.on = state.options.showFileTree
      let layout = PageControl(s, state.split ? "Split" : "Stacked", look: .quiet) { [weak self] in
        guard let self else { return }
        state.split.toggle()
        diff.split = state.split
        rebuild()
      }
      let more = PageControl.icon(s, "Diff options", "slider.horizontal.3") {}
      more.run = { [weak self, weak more] in
        guard let self, let more else { return }
        let menu = pageMenu(s)
        menu.chatAction("Hide test files") { [weak self] in self?.option { $0.hideTests.toggle() } }
        menu.items.last?.state = state.options.hideTests ? .on : .off
        menu.chatAction("Hide whitespace changes") { [weak self] in self?.option { $0.hideWhitespace = $0.hideWhitespace != true } }
        menu.items.last?.state = state.options.hideWhitespace == true ? .on : .off
        menu.chatAction("Wrap lines") { [weak self] in guard let self else { return }; option { $0.wrap = !($0.wrap ?? s.wordWrap) } }
        menu.items.last?.state = state.options.wrap ?? s.wordWrap ? .on : .off
        menu.chatAction("Show resolved comments") { [weak self] in self?.state.resolved.toggle(); self?.diff?.needsLayout = true }
        menu.items.last?.state = state.resolved ? .on : .off
        more.drop(menu)
      }
      var row: [NSView] = [scope, layout, fold, tree, more]
      if let seen = state.viewed {
        row.append(s.label("\(seen.values.filter { $0 == "viewed" }.count) of \(detail.changedFiles) viewed", -2, s.muted))
      }
      if state.diffCursor != nil {
        row.append(PageControl(s, state.diffLoading ? "Loading…" : "Load more files") { [weak self] in self?.loadDiff(more: true) })
      }
      if state.diffTruncated { row.append(s.label("Some of this diff was not shown", -2, s.amber)) }
      codeBar.items = row
      return
    }
    codeBar.items = []
    if let problem = state.problems["diff"] {
      body.column.add(PageEmpty(s, symbol: "exclamationmark.triangle", "Couldn't load this diff.", problem,
        [PageControl(s, "Retry") { [weak self] in self?.loadDiff() }]), gap: 30)
    } else { body.column.add(text("Loading diff…", -1, s.muted)) }
  }

  override func layout() {
    super.layout()
    let tall = head.height(for: bounds.width)
    if body.contentInsets.top != tall {
      let atTop = body.contentView.bounds.minY <= -body.contentInsets.top + 0.5
      body.contentInsets.top = tall
      if atTop { body.contentView.scroll(to: NSPoint(x: 0, y: -tall)) }
    }
    placeHead()
    var top = tall
    if !codeBar.isHidden, !codeBar.items.isEmpty {
      let bar = codeBar.height(for: bounds.width - 32)
      put(codeBar, 16, top + 6, bounds.width - 32, bar)
      top += bar + 12
    }
    if !reviewCard.isHidden {
      let wide = min(320, bounds.width - 24)
      put(reviewCard, bounds.width - wide - 20, tall + 2, wide, min(reviewCard.height(for: wide), bounds.height - tall - 12))
    }
    if let diff { put(diff, 0, top, bounds.width, bounds.height - top) }
    put(body, 0, 0, bounds.width, bounds.height)
  }

  /// The title leaves with the page, the tabs stay.
  @objc private func placeHead() {
    let gone = body.isHidden || state.detail == nil ? 0 : min(max(0, body.contentView.bounds.minY + body.contentInsets.top), head.lead(bounds.width))
    put(head, 0, -gone, bounds.width, head.height(for: bounds.width))
  }
}

@MainActor func reactionRow(_ s: Style, _ list: [PageReaction], _ change: @escaping (String, Bool) -> Void) -> PageFlow {
  let glyphs = Dictionary(uniqueKeysWithValues: PageReaction.all)
  var row: [NSView] = list.filter { $0.count > 0 }.map { one in
    let button = PageControl(s, "\(glyphs[one.content] ?? "?") \(one.count)") { change(one.content, !one.viewerHasReacted) }
    button.on = one.viewerHasReacted
    button.setAccessibilityLabel("\(one.content), \(one.count)")
    button.toolTip = one.actors.joined(separator: ", ")
    return button
  }
  let add = PageControl.icon(s, "Add reaction", "face.smiling") {}
  add.run = { [weak add] in
    let menu = pageMenu(s)
    for (content, glyph) in PageReaction.all {
      let mine = list.first { $0.content == content }?.viewerHasReacted == true
      menu.chatAction(glyph + "  " + content.replacingOccurrences(of: "-", with: " ").capitalized) { change(content, !mine) }
      menu.items.last?.state = mine ? .on : .off
    }
    add?.drop(menu)
  }
  row.append(add)
  return PageFlow(row)
}

func pagePictures(_ markdown: String) -> [URL] {
  guard let pattern = try? NSRegularExpression(pattern: #"!\[[^\]]*\]\((https://[^)\s]+)|<img[^>]+src="(https://[^"]+)""#) else { return [] }
  return pattern.matches(in: markdown, range: NSRange(markdown.startIndex..., in: markdown)).compactMap { match in
    (1...2).lazy.compactMap { Range(match.range(at: $0), in: markdown) }.first.flatMap { URL(string: String(markdown[$0])) }
  }
}

final class PagePicture: Surface, Fitted {
  private let picture = NSImageView()
  private let note: NSTextField
  private static let held = NSCache<NSURL, NSImage>()

  init(_ s: Style, _ address: URL) {
    note = s.label("Loading picture…", -2, s.muted)
    super.init(frame: .zero)
    picture.imageScaling = .scaleProportionallyDown
    picture.imageAlignment = .alignLeft
    addSubview(picture)
    addSubview(note)
    if let image = Self.held.object(forKey: address as NSURL) { show(image); return }
    Task { [weak self] in
      let image = (try? await URLSession.shared.data(from: address).0).flatMap(NSImage.init(data:))
      if let image { Self.held.setObject(image, forKey: address as NSURL); self?.show(image) }
      else { self?.note.stringValue = "The picture could not be loaded." }
    }
  }
  required init?(coder: NSCoder) { fatalError() }
  private func show(_ image: NSImage) {
    picture.image = image
    note.isHidden = true
    (superview as? PageColumn)?.changed()
  }
  func height(for width: CGFloat) -> CGFloat {
    guard let size = picture.image?.size, size.width > 0 else { return 20 }
    return min(480, size.height * min(1, width / size.width))
  }
  override func layout() {
    super.layout()
    put(picture, 0, 0, bounds.width, bounds.height)
    put(note, 0, 0, bounds.width, 20)
  }
}

extension NSMenuItem {
  func subtitle(_ words: String) { if #available(macOS 14.4, *) { subtitle = words } }
}
extension NSColor {
  var hexText: String? {
    usingColorSpace(.sRGB).map { String(format: "%02x%02x%02x", Int($0.redComponent * 255), Int($0.greenComponent * 255), Int($0.blueComponent * 255)) }
  }
}
