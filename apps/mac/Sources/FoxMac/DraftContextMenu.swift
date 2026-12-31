import AppKit
import FoxKit

struct DraftPermissionTarget: Equatable {
  let session, instance, path: String?
}

@MainActor
func draftMenuSurface(_ style: Style, width: CGFloat, height: CGFloat) -> Surface {
  let surface = Surface(frame: NSRect(x: 0, y: 0, width: width, height: height))
  surface.appearance = style.appearance
  surface.paintChrome(style.menuSurface, radius: style.corner(9), edge: style.windowLine.withAlphaComponent(0.65))
  return surface
}

@MainActor
private final class DraftMenuSwitch: ActionButton {
  private let track = Surface()
  private let thumb = Surface()
  private let style: Style
  var value: Bool? { didSet { update() } }
  override var isEnabled: Bool { didSet { update() } }

  init(_ label: String, style: Style, action: @escaping () -> Void) {
    self.style = style
    super.init(frame: .zero)
    isBordered = false
    setAccessibilityLabel(label)
    setAccessibilityRole(.checkBox)
    run = action
    target = self
    self.action = #selector(invoke)
    addSubview(track)
    track.addSubview(thumb)
    update()
  }

  required init?(coder: NSCoder) { fatalError() }
  override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }

  override func layout() {
    super.layout()
    put(track, bounds.midX - 11, bounds.midY - 7, 22, 14)
    track.put(thumb, value == true ? 9 : value == false ? 2 : 5.5, 2, 10, 10)
  }

  private func update() {
    let on = value == true
    let fill = on ? style.messageAction : style.panel.mixed(toward: style.text, amount: 0.20)
    track.paint(fill, style.corner(7))
    thumb.paint(on ? style.messageActionForeground : style.panel, style.corner(5))
    setAccessibilityValue(value.map { $0 ? 1 : 0 } ?? -1)
    alphaValue = isEnabled ? 1 : 0.6
    needsLayout = true
  }
}

final class DraftBranchPicker: NSViewController, NSSearchFieldDelegate {
  private let style: Style
  private var refs: [Branch]
  private var current: String?
  private let selected: String?
  private var state: DraftBranches
  private let choose: (Branch?) -> Void
  private let retry: () -> Void
  private let query = NSSearchField()
  private let scroll = OverlayScroll()
  private let rows = Surface()
  private let startFromRemote: ((Bool) -> Void)?
  private var startsFromRemote: Bool?
  private var remoteToggle: DraftMenuSwitch?
  private let remoteFooter = Surface()
  private let create: ((String) -> Void)?
  private let checkout: ((String) -> Void)?
  var resize: ((NSSize) -> Void)?
  private var actions: [ActionButton] = []
  private var active = 0

  init(_ style: Style, current: String?, selected: String?, state: DraftBranches,
    choose: @escaping (Branch?) -> Void, retry: @escaping () -> Void,
    startFromRemote: (Bool?, (Bool) -> Void)? = nil,
    create: ((String) -> Void)? = nil, checkout: ((String) -> Void)? = nil
  ) {
    self.style = style
    self.current = current
    self.selected = selected
    self.state = state
    refs = Self.visibleRefs(state, current: current)
    self.choose = choose
    self.retry = retry
    self.startsFromRemote = startFromRemote?.0
    self.startFromRemote = startFromRemote?.1
    self.create = create
    self.checkout = checkout
    super.init(nibName: nil, bundle: nil)
  }

  private static func visibleRefs(_ state: DraftBranches, current: String?) -> [Branch] {
    let result = state.loaded
    let local = Set(result.filter { $0.isRemote != true }.map(\.name))
    return result.filter {
      !$0.current && $0.name != current
        && !($0.isRemote == true && $0.remoteName == "origin" && $0.name.hasPrefix("origin/")
          && local.contains(String($0.name.dropFirst("origin/".count))))
    }
  }

  func update(current: String?, state: DraftBranches) {
    self.current = current
    self.state = state
    refs = Self.visibleRefs(state, current: current)
    render(query.stringValue)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func loadView() {
    let count: Int
    switch state {
    case .loading: count = 1
    case .failed: count = 2
    case .ready, .loadingMore: count = max(1, refs.count + (current == nil ? 0 : 1))
    }
    let listHeight = CGFloat(18 + min(7, count) * 28)
    let footerHeight: CGFloat = startFromRemote == nil ? 0 : 35
    let surface = draftMenuSurface(style, width: 320, height: 50 + listHeight + footerHeight)
    view = surface
    query.placeholderString = "Search refs..."
    query.font = style.font(-1)
    query.isBezeled = false
    (query.cell as? NSSearchFieldCell)?.searchButtonCell = nil
    query.drawsBackground = false
    query.focusRingType = .none
    query.delegate = self
    let icon = NSImageView()
    icon.image = style.symbol("magnifyingglass", size: 13)
    icon.contentTintColor = style.muted
    surface.put(icon, 12, 13, 14, 16)
    surface.put(query, 31, 10, 275, 23)
    let line = Surface()
    line.paint(style.accent.withAlphaComponent(0.65))
    surface.put(line, 12, 41, 296, Measures.hairline(in: surface.window))
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = rows
    surface.put(scroll, 8, 50, 304, listHeight)
    if let change = startFromRemote {
      let y = 50 + listHeight
      let rule = Surface()
      rule.paint(style.windowLine)
      remoteFooter.put(rule, 9, 0, 302, 0.5)
      let icon = NSImageView()
      icon.image = style.symbol("arrow.clockwise", size: 12)
      icon.contentTintColor = style.muted
      remoteFooter.put(icon, 12, 10, 14, 14)
      let label = style.label("Start from remote", -2, style.muted, .medium)
      remoteFooter.put(label, 31, 7, 234, 22)
      let toggle = DraftMenuSwitch("Start folder copy from remote", style: style) { [weak self] in
        guard let self else { return }
        let next = startsFromRemote != true
        updateStartFromRemote(next)
        change(next)
      }
      remoteToggle = toggle
      toggle.toolTip = "Uses the latest commit of the base branch’s tracked remote branch, even if its name differs. Otherwise uses the same-named branch on origin. Uses your local branch if that remote branch is missing."
      updateStartFromRemote(startsFromRemote)
      remoteFooter.put(toggle, 275, 4, 32, 27)
      surface.put(remoteFooter, 0, y, 320, 35)
    }
    render("", sizing: false)
  }

  func updateStartFromRemote(_ value: Bool?) {
    startsFromRemote = value
    remoteToggle?.value = value
  }

  func focusSearch() { view.window?.makeFirstResponder(query) }

  func controlTextDidChange(_ notification: Notification) { render(query.stringValue) }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
    guard !actions.isEmpty, !textView.hasMarkedText() else { return false }
    switch command {
    case #selector(NSResponder.moveDown(_:)), #selector(NSResponder.moveUp(_:)):
      active = (active + actions.count + (command == #selector(NSResponder.moveDown(_:)) ? 1 : -1)) % actions.count
      highlight()
    case #selector(NSResponder.insertNewline(_:)):
      chooseHighlighted()
    default:
      return false
    }
    return true
  }

  func chooseHighlighted() {
    if actions.indices.contains(active) { actions[active].invoke() }
  }

  static func pullRequestReference(_ input: String) -> String? {
    var reference = input
    for prefix in ["gh pr checkout ", "glab mr checkout ", "tea pr checkout "] where input.hasPrefix(prefix) {
      reference = String(input.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
      if let first = reference.first, first == "\"" || first == "'", reference.last == first {
        reference = String(reference.dropFirst().dropLast())
      }
      break
    }
    let rawNumber = reference.hasPrefix("#") ? String(reference.dropFirst()) : reference
    if let number = Int(rawNumber), number > 0, rawNumber.allSatisfy({ $0.isASCII && $0.isNumber }) {
      return rawNumber
    }
    guard let parts = URLComponents(string: reference), ["https", "http"].contains(parts.scheme ?? ""),
      parts.host?.isEmpty == false, parts.user == nil, parts.password == nil else { return nil }
    let path = parts.path.split(separator: "/")
    guard path.count >= 4, let marker = path.dropLast().last,
      ["pull", "pulls", "pull-requests", "merge_requests"].contains(marker),
      let number = path.last.flatMap({ Int($0) }), number > 0 else { return nil }
    return reference
  }

  func search(_ value: String) {
    _ = view
    query.stringValue = value
    render(value)
  }

  var visibleTitles: [String] { actions.compactMap { $0.accessibilityLabel() } }

  private func highlight() {
    for (index, action) in actions.enumerated() {
      action.paint(index == active ? style.panel.mixed(toward: style.text, amount: 0.08) : .clear, style.corner(4))
      if index == active { action.scrollToVisible(action.bounds) }
    }
  }

  private func render(_ input: String, sizing: Bool = true) {
    rows.subviews = []
    actions = []
    active = 0
    var y: CGFloat = 6
    let term = input.trimmingCharacters(in: .whitespacesAndNewlines)
    func matches(_ title: String) -> Bool { term.isEmpty || title.localizedStandardContains(term) }
    func add(_ title: String, badge: String? = nil, selected: Bool = false, run: @escaping () -> Void) {
      let row = SidebarAction(title, nil, style, run)
      row.leadingLabelX = 8
      row.trailingInset = badge == nil ? 8 : 92
      row.label.font = style.font(-1)
      rows.put(row, 0, y, 304, 28)
      if let badge {
        let label = style.label(badge, -4, style.muted)
        label.alignment = .right
        row.put(label, 211, 6, 85, 16)
      }
      row.interaction = { [weak self, weak row] hover, pressed in
        guard let self, let row else { return }
        row.paint(pressed ? style.pressed : hover || actions[active] === row ? style.hover : .clear, style.corner(4))
      }
      if selected { active = actions.count }
      actions.append(row)
      y += 28
    }
    func status(_ message: String) {
      rows.put(style.label(message, -1, style.muted), 8, y, 288, 28)
      y += 28
    }
    switch state {
    case .loading: status("Loading refs...")
    case .failed(let error):
      status("Couldn’t load branches")
      rows.subviews.last?.toolTip = error
      add("Try again", run: retry)
    case .ready, .loadingMore:
      let request = checkout == nil ? nil : Self.pullRequestReference(term)
      if let request, let checkout { add("Checkout pull request") { checkout(request) } }
      if let current, matches(current) {
        add(current, badge: "current", selected: selected == nil) { [choose] in choose(nil) }
      }
      for ref in refs where matches(ref.name) {
        add(ref.name, badge: ref.worktreePath == nil ? nil : "worktree", selected: selected == ref.name) {
          [choose] in choose(ref)
        }
      }
      if let create, !term.isEmpty, request == nil {
        let name = term.replacingOccurrences(of: #"[ \t\r\n\f\v]+"#, with: "-", options: .regularExpression)
        if name != current && !refs.contains(where: { $0.name == name }) {
          add("Create new ref \"\(name)\"") { create(name) }
        }
      }
      if case .loadingMore = state { status("Loading more refs…") }
      else if actions.isEmpty { status("No refs found.") }
    }
    rows.frame.size = NSSize(width: 304, height: y)
    if sizing {
      let listHeight = min(214, max(28, 15 + y))
      let footerHeight: CGFloat = startFromRemote == nil ? 0 : 35
      view.setFrameSize(NSSize(width: 320, height: 50 + listHeight + footerHeight))
      view.put(scroll, 8, 50, 304, listHeight)
      if footerHeight > 0 { view.put(remoteFooter, 0, 50 + listHeight, 320, footerHeight) }
      resize?(view.frame.size)
    }
    highlight()
  }
}

extension Conversation {
  func showDraftContext(_ controller: NSViewController, anchor: NSView, edge: NSRectEdge) {
    if draft.newChat != nil {
      showDraftFloatingMenu(controller, anchor: anchor, placement: edge == .minY ? .trailing : .workspace)
      return
    }
    let popover = NSPopover()
    popover.animates = Motion.enabled
    popover.appearance = appearance
    popover.behavior = .transient
    popover.contentViewController = controller
    popover.contentSize = controller.view.frame.size
    draftContextPopover = popover
    popover.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: edge)
  }

  func showDraftFloatingMenu(_ controller: NSViewController, anchor: NSView,
    placement: DraftFloatingMenu.Placement
  ) {
    guard let workspace else { return }
    closeDraftFloatingMenu()
    let menu = DraftFloatingMenu(controller, anchor: anchor, placement: placement, style: s)
    menu.dismiss = { [weak self] in self?.closeDraftFloatingMenu() }
    draftFloatingMenu = menu
    if anchor === heroProject {
      needsLayout = true
    } else if anchor is ActionButton, !(anchor is SoftButton) {
      anchor.paint(s.panel.mixed(toward: s.text, amount: 0.08), s.corner(6))
    }
    workspace.put(menu, 0, 0, workspace.bounds.width, workspace.bounds.height)
    menu.layoutSubtreeIfNeeded()
    Motion.fadeIn(menu)
    Motion.scaleUp(controller.view)
    if let picker = controller as? DraftBranchPicker {
      picker.resize = { [weak menu] _ in
        menu?.needsLayout = true
      }
      picker.focusSearch()
    }
    (controller as? DraftProjectPicker)?.focusSearch()
  }

  func closeDraftFloatingMenu(restoreFocus: Bool = true) {
    guard let draftFloatingMenu else { return }
    draftFloatingMenu.anchor?.paint(.clear)
    Motion.leave(draftFloatingMenu)
    needsLayout = true
    self.draftFloatingMenu = nil
    if restoreFocus { window?.makeFirstResponder(editor) }
  }

  func makeDraftBranchPicker() -> DraftBranchPicker {
    let startFromRemote: (Bool?, (Bool) -> Void)?
    if let choices = draft.newChat, choices.preparesNewWorktree {
      startFromRemote = (choices.startFromOrigin, { [weak self] in self?.setDraftStartFromRemote($0) })
    } else {
      startFromRemote = nil
    }
    let canWrite = place.permissions.contains("source-control:write") && online
      && draft.newChat != nil && server is RemoteServer
    let create: ((String) -> Void)? = canWrite && startFromRemote == nil ? { [weak self] in self?.createDraftRef($0) } : nil
    let checkout: ((String) -> Void)? = canWrite ? { [weak self] in self?.resolveDraftPullRequest($0) } : nil
    return DraftBranchPicker(s, current: draftBranchName, selected: draft.newChat?.branch, state: draftBranches,
      choose: { [weak self] ref in
        self?.closeDraftFloatingMenu()
        self?.draftContextPopover?.close()
        self?.chooseDraftRef(ref)
      }, retry: { [weak self] in
        self?.closeDraftFloatingMenu()
        self?.draftContextPopover?.close()
        self?.updateDraftBranch(force: true)
      }, startFromRemote: startFromRemote, create: create, checkout: checkout)
  }

  func setDraftStartFromRemote(_ enabled: Bool) {
    guard draft.newChat?.preparesNewWorktree == true else { return }
    draft.worktreeManuallyChosen = true
    draft.newChat?.startFromOrigin = enabled
    refresh()
  }

  @discardableResult
  func chooseDraftRef(_ ref: Branch?, switchRef: ((String, String) async throws -> Void)? = nil) -> Task<Void, Never>? {
    guard !switchingDraftBranch, let choices = draft.newChat else { return nil }
    if choices.selectedModels != nil || (choices.worktree && choices.worktreePath == nil) {
      draft.newChat?.branch = ref?.name
      refresh()
      return nil
    }
    if (ref == nil || ref?.current == true) && choices.worktreePath != nil {
      selectCurrentDraftCheckout()
      return nil
    }
    let change = switchRef ?? (server as? RemoteServer).map { remote in
      { name, path in try await remote.switchChangeBranch(name, in: path) }
    }
    guard let ref, !ref.current, ref.worktreePath == nil, let change,
      let path = draftProject?.path ?? choices.folder else {
      selectDraftBranch(ref)
      return nil
    }
    let worktree = ref.isDefault == true ? nil : choices.worktreePath
    return runDraftRefChange {
      try await change(ref.name, worktree ?? path)
      let localName = ref.isRemote == true
        ? Self.localBranchName(ref.name, remote: ref.remoteName) : ref.name
      return (localName, worktree)
    }
  }

  private static func localBranchName(_ name: String, remote: String?) -> String {
    if let remote, name.hasPrefix(remote + "/") {
      return String(name.dropFirst(remote.count + 1))
    }
    let pieces = name.split(separator: "/", maxSplits: 1)
    return pieces.count == 2 ? String(pieces[1]) : name
  }

  private func createDraftRef(_ name: String) {
    closeDraftFloatingMenu()
    guard let remote = server as? RemoteServer, let path = draft.newChat?.worktreePath ?? draftProject?.path ?? draft.newChat?.folder
      else { return }
    let worktree = draft.newChat?.worktreePath
    runDraftRefChange {
      let branch = try await remote.createDraftRef(name, cwd: path)
      return (branch, worktree)
    }
  }

  private func resolveDraftPullRequest(_ reference: String) {
    closeDraftFloatingMenu()
    guard let remote = server as? RemoteServer, let path = draftProject?.path ?? draft.newChat?.folder,
      let choices = draft.newChat else { return }
    showDraftFailure(.link("Resolving pull request...", "", nil))
    Task { [self] in
      do {
        let result = try await remote.resolveDraftPullRequest(reference, cwd: path)
        guard draft.newChat?.projectID == choices.projectID else { return }
        showDraftFailure(nil)
        let controller = NSViewController()
        let surface = draftMenuSurface(s, width: 420, height: 153)
        controller.view = surface
        surface.put(s.label("Checkout pull request", 2, s.text, .semibold), 14, 10, 392, 28)
        surface.put(s.label("#\(result.number) \(result.title)", -1), 14, 45, 392, 22)
        surface.put(s.label("\(result.headBranch) → \(result.baseBranch) · \(result.state.capitalized)", -2, s.muted),
          14, 72, 392, 21)
        let cancel = s.button("Cancel") { [weak self] in self?.closeDraftFloatingMenu() }
        surface.put(cancel, 154, 109, 74, 29)
        for (index, worktree) in [false, true].enumerated() {
          let choice = s.button(worktree ? "Folder copy" : "Local") { [weak self] in
            guard let self else { return }
            closeDraftFloatingMenu()
            runDraftRefChange {
              let result = try await remote.prepareDraftCheckout(reference, cwd: path, worktree: worktree)
              return (result.branch, result.worktreePath)
            }
          }
          choice.paint(s.hover, s.corner(6), s.windowLine)
          choice.isEnabled = !worktree || place.permissions.contains("orchestration:operate")
          surface.put(choice, 233 + CGFloat(index * 87), 109, 83, 29)
        }
        showDraftFloatingMenu(controller, anchor: branch, placement: .trailing)
      } catch {
        guard draft.newChat?.projectID == choices.projectID else { return }
        showDraftFailure(.link("Could not resolve the pull request", error.localizedDescription, "Try again")) { [weak self] in
          self?.resolveDraftPullRequest(reference)
        }
      }
    }
  }

  @discardableResult
  private func runDraftRefChange(_ change: @escaping () async throws -> (branch: String, worktree: String?)) -> Task<Void, Never>? {
    guard !switchingDraftBranch, let project = draft.newChat?.projectID else { return nil }
    switchingDraftBranch = true
    showDraftFailure(.link("Checking out...", "", nil))
    return Task { [self] in
      defer {
        switchingDraftBranch = false
        refresh()
      }
      do {
        let result = try await change()
        guard draft.newChat?.projectID == project else { return }
        draft.worktreeManuallyChosen = true
        draft.newChat?.branch = result.worktree == nil ? nil : result.branch
        draft.newChat?.worktreePath = result.worktree
        draft.newChat?.worktree = result.worktree != nil
        draft.newChat?.startFromOrigin = nil
        showDraftFailure(nil)
        updateDraftBranch(force: true)
      } catch {
        guard draft.newChat?.projectID == project else { return }
        showDraftFailure(.notice(error.localizedDescription)) { [weak self] in self?.runDraftRefChange(change) }
      }
    }
  }

  func selectCurrentDraftCheckout() {
    draft.worktreeManuallyChosen = true
    draft.newChat?.pick(nil)
    refresh()
  }

  func showDraftWorkspaceMenu() {
    let menu = makeDraftWorkspaceMenu()
    let controller = NSViewController()
    controller.view = menu
    showDraftContext(controller, anchor: checkout, edge: .maxY)
  }

  func makeDraftWorkspaceMenu() -> Surface {
    let menu = draftCheckoutMenu()
    let choices = menu.items.compactMap { $0 as? ChatMenuItem }
    let width: CGFloat = choices.count > 2 ? 260 : 158
    let surface = draftMenuSurface(s, width: width, height: CGFloat(36 + choices.count * 28))
    surface.put(s.label("Workspace", -3, s.muted), 12, 7, width - 24, 22)
    for (index, choice) in choices.enumerated() {
      let row = SidebarAction(choice.title, index == 0 ? "folder" : "folder.badge.plus", s) { [weak self] in
        self?.closeDraftFloatingMenu()
        self?.draftContextPopover?.close()
        choice.invokeChatAction()
      }
      row.label.font = s.font(-1)
      row.leadingLabelX = 26
      row.trailingInset = 6
      let active = choice.state == .on
      row.setAccessibilityValue(active ? 1 : 0)
      row.interaction = { [weak row, s] hovered, pressed in
        row?.paint(pressed ? s.pressed : hovered || active ? s.panel.mixed(toward: s.text, amount: 0.08) : .clear, s.corner(4))
      }
      row.refreshInteraction()
      surface.put(row, 4, CGFloat(31 + 28 * index), width - 8, 28)
    }
    return surface
  }

  func showDraftPermissions() {
    let controller = NSViewController()
    controller.view = makeDraftPermissions()
    showDraftContext(controller, anchor: permission, edge: .minY)
    if let list = controller.view.subviews.compactMap({ $0 as? PermissionList }).first {
      list.window?.makeFirstResponder(list)
    }
  }

  func makeDraftPermissions() -> Surface {
    let modes = availableDraftPermissions
    let width: CGFloat = s.monospaced ? 408 : 320
    let list = PermissionList(frame: NSRect(x: 6, y: 32, width: width - 12, height: CGFloat(modes.count) * 44))
    let bottom = list.frame.maxY + 6
    let surface = draftMenuSurface(s, width: width, height: bottom + 72)
    surface.put(s.label("Permissions", -3, s.muted), 14, 9, 280, 18)
    surface.put(list, 6, 32, width - 12, list.frame.height)
    for index in modes {
      let denial = draftPermissionDenial(index)
      let row = PermissionRow(NewChatChoices.permissionNames[index],
        detail: denial ?? NewChatChoices.permissionLines[index], symbol: NewChatChoices.permissionSymbols[index],
        selected: index == draftPermissionIndex, style: s) { [weak self] in
          guard let self else { return }
          closeDraftFloatingMenu()
          draftContextPopover?.close()
          selectDraftPermission(index)
        }
      row.isEnabled = denial == nil
      row.toolTip = denial ?? NewChatChoices.permissionDescriptions[index]
      list.rows.append(row)
    }
    list.start(at: modes.firstIndex(of: draftPermissionIndex) ?? 0)
    let rule = Surface()
    rule.paint(s.line)
    surface.put(rule, 12, bottom, width - 24, 1)
    surface.put(s.label("Super agent mode", -1, s.muted), 14, bottom + 8, 238, 20)
    let help = TranscriptLabel(wrappingLabelWithString: superAgent.hint ?? SuperAgentState.summary)
    help.font = s.font(-3)
    help.textColor = s.muted
    surface.put(help, 14, bottom + 29, width - 74, 36)
    let toggle = DraftMenuSwitch("Super agent mode", style: s) { [weak self] in
      #if !FOX_STORE
        guard let self else { return }
        closeDraftFloatingMenu()
        draftContextPopover?.close()
        toggleComposerSuperAgent()
      #endif
    }
    toggle.value = superAgent.on
    toggle.isEnabled = superAgent.usable && !superAgent.asking
    surface.put(toggle, width - 39, bottom + 26, 25, 20)
    #if !FOX_STORE
      if workspace?.owner?.root.localSetup != nil, ComputerID.computer(id) == nil, online, let remote = server as? RemoteServer {
        Task { [weak self, weak toggle, weak help] in
          guard let mode = try? await remote.generalHostConfiguration().superAgent, let self else { return }
          superAgent = SuperAgentState(on: mode.on, available: mode.availability == "ready",
            managed: mode.availability == "managed", asking: superAgent.asking, untilQuit: mode.untilQuit == true)
          toggle?.value = superAgent.on
          toggle?.isEnabled = superAgent.usable && !superAgent.asking
          help?.stringValue = superAgent.hint ?? SuperAgentState.summary
        }
      }
    #endif
    return surface
  }

  var availableDraftPermissions: [Int] {
    let all = Array(NewChatChoices.permissions.indices)
    guard let choices = draft.newChat else { return all }
    let groups = choices.selectedModels?.map { model in
      catalog.first { $0.instanceId == model.instanceId }?.supportedRuntimeModes ?? []
    } ?? [provider?.supportedRuntimeModes ?? []]
    guard !groups.contains(where: \.isEmpty) else { return all }
    let available = all.filter { index in groups.contains { $0.contains(NewChatChoices.permissions[index]) } }
    return available.isEmpty ? all : available
  }

  func draftManagedPermissionDenial(_ index: Int) -> String? {
    guard let policy = draftPermissionPolicy, let mode = policy.limits?.maxRuntimeMode,
      let ceiling = NewChatChoices.permissions.firstIndex(of: mode), index > ceiling else { return nil }
    return "\(policy.organization) limits chats to \(NewChatChoices.permissionNames[ceiling])."
  }

  func draftPermissionDenial(_ index: Int) -> String? {
    if let managed = draftManagedPermissionDenial(index) { return managed }
    let reason = draftPermissionLimits.first { $0.mode == NewChatChoices.permissions[index] }?.reason
    switch reason {
    case "managed-settings": return "Your organization's Claude settings turn auto mode off."
    case "user-settings": return "Your Claude settings turn auto mode off."
    case "project-settings": return "This project's Claude settings turn auto mode off."
    case "settings": return "Claude's settings turn auto mode off."
    default: return nil
    }
  }

  func updateDraftPermissionLimits() {
    guard let remote = server as? RemoteServer, online, draft.newChat != nil else {
      draftPermissionTask?.cancel()
      draftPermissionTarget = nil
      return
    }
    let instances = Set(draft.newChat?.selectedModels?.map(\.instanceId) ?? [draft.selection?.instanceId].compactMap { $0 })
    let target = DraftPermissionTarget(session: place.serverInfo?.sessionID,
      instance: instances.count == 1 ? instances.first : nil, path: draft.newChat?.worktreePath ?? draftProject?.path ?? draft.newChat?.folder)
    guard draftPermissionTarget != target else { return }
    draftPermissionTask?.cancel()
    draftPermissionTarget = target
    draftPermissionLimits = []
    draftPermissionTask = Task { [weak self] in
      async let policy = try? remote.draftPermissionPolicy()
      let limits: [DraftPermissionLimit]
      if let instance = target.instance, let path = target.path {
        limits = (try? await remote.draftPermissionLimits(instance, cwd: path)) ?? []
      } else {
        limits = []
      }
      let resolved = await policy
      guard let self, !Task.isCancelled, draftPermissionTarget == target else { return }
      draftPermissionPolicy = resolved
      draftPermissionLimits = limits
      refresh()
    }
  }

  func selectDraftPermission(_ index: Int) {
    guard availableDraftPermissions.contains(index), permission.isEnabled, draftPermissionDenial(index) == nil else { return }
    let mode = NewChatChoices.permissions[index]
    if draft.newChat != nil {
      draft.newChat?.permission = mode
      refresh()
      return
    }
    #if !FOX_STORE
      guard let remote = server as? RemoteServer else { return }
      changeChat {
        try await remote.configureChat(self.id, permissions: mode)
        self.existingCheckout = try await remote.composerCheckout(self.id)
        self.refresh()
      }
    #endif
  }
}

final class DraftFloatingMenu: Surface {
  enum Placement {
    case project, workspace, leading, trailing
  }

  let controller: NSViewController
  private(set) weak var anchor: NSView?
  private let placement: Placement
  private let style: Style
  private var escapeMonitor: Any?
  var dismiss: (() -> Void)?

  init(_ controller: NSViewController, anchor: NSView, placement: Placement, style: Style) {
    self.controller = controller
    self.anchor = anchor
    self.placement = placement
    self.style = style
    super.init(frame: .zero)
    appearance = style.appearance
    autoresizingMask = [.width, .height]
    addSubview(controller.view)
    setAccessibilityElement(false)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if let escapeMonitor {
      NSEvent.removeMonitor(escapeMonitor)
      self.escapeMonitor = nil
    }
    guard let window else { return }
    escapeMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self, weak window] event in
      guard let self, event.window === window else { return event }
      guard (window?.firstResponder as? NSTextView)?.hasMarkedText() != true else { return event }
      if event.keyCode == 53 {
        if let form = controller as? DraftNewProject { form.goBack() } else { dismiss?() }
        return nil
      }
      if (controller as? DraftProjectPicker)?.handleProjectShortcut(event) == true { return nil }
      return event
    }
  }

  /// Follows a panel whose rows changed.
  func fit() {
    guard let panel = controller as? any TeamPanelSize else { return }
    let size = controller.view.frame.size
    controller.view.setFrameSize(NSSize(width: size.width, height: min(620, bounds.height - 12, panel.wanted(size.width))))
    needsLayout = true
  }

  func updateStartFromRemote(_ value: Bool) {
    (controller as? DraftBranchPicker)?.updateStartFromRemote(value)
  }

  func updateBranchPicker(current: String?, state: DraftBranches) {
    (controller as? DraftBranchPicker)?.update(current: current, state: state)
  }

  override func layout() {
    super.layout()
    guard let anchor else { return }
    let view = controller.view
    let frame = anchor.convert(anchor.bounds, to: self)
    let x: CGFloat
    let y: CGFloat
    switch placement {
    case .project:
      x = frame.midX - 145
      y = frame.maxY + 2
    case .workspace:
      x = frame.minX + 2
      y = frame.maxY + 6
    case .leading:
      x = frame.minX - 2
      y = frame.minY - view.frame.height - 4
    case .trailing:
      x = frame.maxX - view.frame.width - (view.frame.width > 500 ? 6 : 2)
      y = frame.minY - view.frame.height - (view.frame.width > 500 ? 6 : 4)
    }
    let left = min(max(6, x), max(6, bounds.width - view.frame.width - 6))
    let top = min(max(6, y), max(6, bounds.height - view.frame.height - 6))
    view.setFrameOrigin(NSPoint(x: left, y: top))
    needsDisplay = true
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    let frame = controller.view.frame
    guard !frame.isEmpty else { return }
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowOffset = NSSize(width: 0, height: 15)
    shadow.shadowBlurRadius = 32
    shadow.shadowColor = .black.withAlphaComponent(style.dark ? 0.50 : 0.23)
    shadow.set()
    style.panel.setFill()
    NSBezierPath(roundedRect: frame.insetBy(dx: 1, dy: 1), xRadius: 11, yRadius: 11).fill()
    NSGraphicsContext.restoreGraphicsState()
  }

  override func mouseDown(with event: NSEvent) {
    if !controller.view.frame.contains(convert(event.locationInWindow, from: nil)) { dismiss?() }
  }
}
