import AppKit
import FoxKit

@MainActor
final class DeviceCatalog {
  let remote: RemoteServer
  private(set) var state: DeviceState?
  private var connectionTask: Task<Void, Never>?
  private var stateTask: Task<Void, Never>?
  private let changed: () -> Void

  init(_ remote: RemoteServer, changed: @escaping () -> Void) {
    self.remote = remote
    self.changed = changed
    connectionTask = Task { [weak self] in
      for await connection in remote.connection() {
        guard let self else { return }
        if case .ready = connection {
          if stateTask == nil { follow() }
        } else {
          stateTask?.cancel()
          stateTask = nil
          accept(nil)
        }
      }
    }
  }

  deinit {
    connectionTask?.cancel()
    stateTask?.cancel()
  }

  private func follow() {
    stateTask = Task { [weak self, remote] in
      var receivedState = false
      var emptyAttempts = 0
      repeat {
        do {
          for try await state in remote.deviceStates() {
            guard !Task.isCancelled else { return }
            receivedState = true
            self?.accept(state)
          }
        } catch {}
        guard !Task.isCancelled else { return }
        self?.accept(nil)
        if !receivedState {
          emptyAttempts += 1
          guard emptyAttempts < 3 else { return }
        }
        try? await Task.sleep(for: .seconds(max(1, emptyAttempts)))
      } while !Task.isCancelled && self != nil
    }
  }

  private func accept(_ state: DeviceState?) {
    guard self.state != nil || state != nil else { return }
    self.state = state
    changed()
  }

  func refresh() async throws {
    let snapshot = try await remote.listDevices()
    if let state, snapshot.revision >= state.revision { accept(snapshot) }
  }
}

extension Workspace {
  var deviceChat: String? {
    guard usesWorkspaceTabs else { return nil }
    return contextChat?.id
  }

  func deviceCatalog(for chat: String) -> DeviceCatalog? {
    guard let remote = server(for: chat) as? RemoteServer,
      ComputerID.computer(chat) == remote.markedComputer else { return nil }
    let key = ObjectIdentifier(remote)
    if let catalog = deviceCatalogs[key] { return catalog }
    guard facts(for: chat).connected else { return nil }
    deviceCatalogs = deviceCatalogs.filter { _, catalog in
      catalog.remote === server as? RemoteServer || computers.contains { $0.server === catalog.remote }
    }
    let catalog = DeviceCatalog(remote) { [weak self] in
      guard let self else { return }
      for pane in (Array(panes.values) + Array(parked.values)) {
        (pane.content as? DevicePanel)?.catalogChanged()
      }
      needsLayout = true
    }
    deviceCatalogs[key] = catalog
    return catalog
  }

  @discardableResult
  func addDeviceScreenshot(_ png: Data, to chat: String) -> Bool {
    let view = drafts[chat]?.visible
    guard let view, view.takesFiles else { return false }
    return view.append([Attachment(name: NativeStrings.text("Device screenshot") + ".png", bytes: png, deviceScreenshot: true)])
  }

  func showDevicePanel() {
    guard let chat = deviceChat, deviceCatalog(for: chat)?.state != nil else { return }
    let anchor = leaves.first { $0.chatID == chat && $0.dockSurface == nil }
    showPanel(.dock(.device, chat), beside: anchor)
  }
}

final class DevicePanel: Surface {
  let chatID: String
  private weak var workspace: Workspace?
  private var style: Style
  private lazy var viewer = DeviceViewer(style: style)
  private lazy var picker = style.button(NativeStrings.text("Devices"), "iphone.gen3") { [weak self] in
    self?.showsCatalog = true
    self?.needsLayout = true
  }
  private lazy var options = style.button(NativeStrings.text("Device options"), "ellipsis") { [weak self] in
    self?.showDeviceMenu()
  }
  private var detail: DeviceDetail?
  private var detailSession: DeviceSession?
  private var detailTask: Task<Void, Never>?
  private let name = MaskingLabel(labelWithString: "")
  private let activity = MaskingLabel(labelWithString: "")
  private let privacy = NSTextField(wrappingLabelWithString: NativeStrings.text("Device screen is hidden."))
  private var showsCatalog = false
  private let scroll = OverlayScroll()
  private let rows = Surface()
  private var chosen: DeviceKey?
  private var preferredSession: DeviceSession?
  private var pending: Task<Void, Never>?
  private var problem: String?
  private var dirty = true
  private var loadedCatalog: ObjectIdentifier?
  private var couldOperate = false
  private var presented = false
  private var showsPrivateDetails: Bool { workspace?.p.broadcastMode != true }
  private var canView: Bool {
    presented && window != nil && !isHiddenOrHasHiddenAncestor && showsPrivateDetails && !showsCatalog
  }

  private var catalog: DeviceCatalog? { workspace?.deviceCatalog(for: chatID) }
  var remote: RemoteServer? { catalog?.remote }
  var state: DeviceState? { catalog?.state }
  var selectedSession: DeviceSession? {
    guard let state else { return nil }
    let sessions = state.sessions.filter { $0.threadId == chatID }
    let selection: DeviceSession?
    if let chosen {
      selection = sessions.first { $0.key == chosen } ?? preferredSession
    } else {
      selection = sessions.count == 1 ? sessions.first : nil
    }
    guard let selection, state.machineHosts.contains(where: { $0.id == selection.hostId }),
      state.devices.contains(where: { $0.key == selection.key && ($0.booted || $0.physical) })
    else { return nil }
    return selection
  }

  init(_ chatID: String, workspace: Workspace) {
    self.chatID = chatID
    self.workspace = workspace
    style = workspace.s
    super.init(frame: .zero)
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = rows
    addSubview(scroll)
    addSubview(viewer)
    addSubview(picker)
    addSubview(options)
    addSubview(name)
    addSubview(activity)
    addSubview(privacy)
    privacy.alignment = .center
    [viewer, name, picker, options, activity, privacy].forEach { $0.isHidden = true }
    name.lineBreakMode = .byTruncatingTail
    activity.lineBreakMode = .byTruncatingTail
    apply(style)
  }

  required init?(coder: NSCoder) { fatalError() }

  deinit { pending?.cancel(); detailTask?.cancel() }

  func catalogChanged() {
    preferredSession = nil
    if state == nil {
      viewer.clear()
      clearDetail()
    }
    dirty = true
    needsLayout = true
  }

  func apply(_ style: Style) {
    self.style = style
    name.font = style.font(0, .medium)
    name.textColor = style.text
    activity.font = style.font(-2)
    activity.textColor = style.muted
    privacy.stringValue = NativeStrings.text("Device screen is hidden.")
    privacy.font = style.font(-1)
    privacy.textColor = style.muted
    picker.contentTintColor = style.text
    options.contentTintColor = style.text
    viewer.apply(style)
    paint(style.canvas)
    dirty = true
    needsLayout = true
  }

  func showActivity() { needsLayout = true }

  func setPresented(_ visible: Bool) {
    guard presented != visible else { return }
    presented = visible
    if !visible {
      viewer.clear()
      clearDetail()
    }
    dirty = true
    needsLayout = true
  }

  private func clearDetail() {
    detailTask?.cancel()
    detailTask = nil
    detailSession = nil
    detail = nil
  }

  static func lastActivity(_ items: [ChatMessage], for session: DeviceSession,
    sessions: [DeviceSession]) -> ChatMessage? {
    let siblings = sessions.filter { $0.threadId == session.threadId }
    return items.last { item in
      guard case .fox(let tool, _)? = item.stepLine, tool.hasPrefix("device_"),
        case .tool(let input, _, _)? = item.detail,
        let input, let json = (try? JSONSerialization.jsonObject(with: Data(input.utf8))) as? [String: Any]
      else { return false }
      let args = json["args"] as? [String: Any] ?? json
      let host = args["hostId"] as? String
      if let host, host != session.hostId { return false }
      guard let device = args["deviceId"] as? String else {
        return tool == "device_screenshot" && siblings.count == 1
      }
      let key = DeviceKey(hostId: session.hostId, deviceId: device)
      return session.matches(key) && (host != nil || siblings.filter {
        $0.matches(DeviceKey(hostId: $0.hostId, deviceId: device))
      }.count <= 1)
    }
  }

  private func layoutViewer(_ session: DeviceSession, state: DeviceState, remote: RemoteServer) {
    chosen = session.key
    let title = state.devices.first { $0.key == session.key }?.name
    name.stringValue = title ?? NativeStrings.text("Device")
    name.toolTip = title
    if canView { readDetail(session, on: remote) }
    let items = workspace?.drafts[chatID]?.visible?.transcript.items ?? []
    let latest = Self.lastActivity(items, for: session, sessions: state.sessions)
    let description = problem ?? latest?.stepWords ?? detail?.foregroundApp?.name ?? ""
    activity.stringValue = description
    activity.toolTip = description
    activity.isHidden = description.isEmpty
    options.isEnabled = pending == nil
    let width = bounds.width
    let bottom: CGFloat = description.isEmpty ? 0 : 24
    put(name, 12, 6, max(0, width - 84), 25)
    put(picker, max(0, width - 65), 4, 26, 28)
    put(options, max(0, width - 38), 4, 26, 28)
    put(activity, 12, max(0, bounds.height - bottom), max(0, width - 24), bottom)
    put(viewer, 10, 36, max(0, width - 20), max(0, bounds.height - 36 - bottom))
    if presented {
      viewer.show(session, hubPath: state.hubBasePath, remote: remote, canControl: workspace?.mayOperate(chatID) == true)
    }
  }

  override func layout() {
    super.layout()
    privacy.isHidden = showsPrivateDetails
    if !showsPrivateDetails {
      viewer.clear()
      clearDetail()
      [scroll, viewer, name, picker, options, activity].forEach { $0.isHidden = true }
      put(privacy, 12, max(0, (bounds.height - 44) / 2), max(0, bounds.width - 24), 44)
      return
    }
    if !showsCatalog, let session = selectedSession, let state, let remote {
      scroll.isHidden = true
      [viewer, name, picker, options].forEach { $0.isHidden = false }
      layoutViewer(session, state: state, remote: remote)
      return
    }
    if !viewer.isHidden {
      viewer.clear()
      clearDetail()
    }
    [viewer, name, picker, options, activity].forEach { $0.isHidden = true }
    scroll.isHidden = false
    let canOperate = workspace?.mayOperate(chatID) == true
    if scroll.frame.size != bounds.size || couldOperate != canOperate { dirty = true }
    couldOperate = canOperate
    put(scroll, 0, 0, bounds.width, bounds.height)
    guard dirty else { return }
    dirty = false
    render()
  }

  private func readDetail(_ session: DeviceSession, on remote: RemoteServer, retry: Bool = false) {
    guard session != detailSession || retry && detail == nil else { return }
    if session != detailSession { detail = nil }
    detailSession = session
    detailTask?.cancel()
    detailTask = Task { [weak self] in
      let current = try? await remote.deviceDetail(session.key)
      guard let self, !Task.isCancelled, detailSession == session else { return }
      detail = current
      needsLayout = true
    }
  }

  private func showDeviceMenu() {
    guard window?.isVisible == true, let menu = deviceMenu(), let session = selectedSession, let remote else { return }
    readDetail(session, on: remote, retry: true)
    menu.popUp(positioning: nil, at: NSPoint(x: 0, y: options.bounds.height), in: options)
  }

  private func isViewing(_ session: DeviceSession, on remote: RemoteServer) -> Bool {
    canView && selectedSession == session && self.remote === remote
  }

  func deviceMenu() -> NSMenu? {
    guard canView, let session = selectedSession, let state, let remote else { return nil }
    let menu = NSMenu()
    menu.appearance = appearance
    let canAttach = workspace?.drafts[chatID]?.visible?.takesFiles == true
    menu.chatAction("Add screenshot to chat", enabled: canAttach) { [weak self] in
      guard let self, isViewing(session, on: remote) else { return }
      run { [weak self] in
        guard let self, isViewing(session, on: remote) else { return }
        do {
          let png = try await remote.deviceScreenshot(hubPath: state.hubBasePath,
            platform: session.platform.rawValue, host: session.hostId, device: session.deviceId)
          guard !Task.isCancelled, isViewing(session, on: remote) else { return }
          if workspace?.addDeviceScreenshot(png, to: chatID) != true {
            problem = NativeStrings.text("Could not add the screenshot.")
          }
        } catch {
          if isViewing(session, on: remote) { problem = NativeStrings.text("Could not take a screenshot.") }
        }
      }
    }
    menu.addItem(.separator())
    let canEdit = workspace?.mayOperate(chatID) == true
    let appearance = NSMenu(title: NativeStrings.text("Appearance"))
    for value in DeviceAppearance.allCases {
      appearance.chatAction(value == .light ? "Light" : "Dark", enabled: canEdit) { [weak self] in
        self?.change(.appearance(value), for: session, on: remote)
      }
      appearance.items.last?.state = detail?.settings.appearance == value ? .on : .off
    }
    let sizes = NSMenu(title: NativeStrings.text("Text size"))
    for (value, title) in [(DeviceTextSize.small, "Small"), (.standard, "Default"), (.large, "Large"), (.extraLarge, "Extra large")] {
      sizes.chatAction(title, enabled: canEdit) { [weak self] in
        self?.change(.textSize(value), for: session, on: remote)
      }
      sizes.items.last?.state = detail?.settings.textSize == value ? .on : .off
    }
    for submenu in [appearance, sizes] {
      let item = NSMenuItem(title: submenu.title, action: nil, keyEquivalent: "")
      item.submenu = submenu
      menu.addItem(item)
    }
    return menu
  }

  private func change(_ setting: DeviceSettingChange, for session: DeviceSession, on remote: RemoteServer) {
    run { [weak self] in
      guard let self, isViewing(session, on: remote), workspace?.mayOperate(chatID) == true else { return }
      let changed = try await remote.changeDevice(session.key, setting)
      guard !Task.isCancelled, isViewing(session, on: remote) else { return }
      detailTask?.cancel()
      detail = changed
    }
  }

  private func render() {
    rows.subviews = []
    let inset: CGFloat = 12
    let width = max(0, bounds.width - inset * 2)
    var y: CGFloat = 8
    func label(_ words: String, size: CGFloat = -1, muted: Bool = false) {
      let field = style.label(words, size, muted ? style.muted : style.text)
      field.lineBreakMode = .byTruncatingTail
      field.toolTip = words
      rows.put(field, inset, y, width, 22)
      y += 23
    }
    func note(_ words: String) {
      let field = MaskingLabel(wrappingLabelWithString: words)
      field.font = style.font(-1)
      field.textColor = style.muted
      field.lineBreakMode = .byWordWrapping
      let height = max(22, ceil(field.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height))
      rows.put(field, inset, y, width, height)
      y += height + 4
    }
    defer { rows.frame = NSRect(x: 0, y: 0, width: bounds.width, height: max(y + 8, bounds.height)) }
    guard let catalog, let state = catalog.state else {
      loadedCatalog = nil
      label(NativeStrings.text("Devices unavailable"), muted: true)
      return
    }
    if loadedCatalog != ObjectIdentifier(catalog), pending == nil {
      loadedCatalog = ObjectIdentifier(catalog)
      run { try await catalog.refresh() }
    }
    let refresh = style.button(NativeStrings.text("Refresh devices"), "arrow.clockwise") { [weak self, weak catalog] in
      guard let catalog else { return }
      self?.run { try await catalog.refresh() }
    }
    refresh.isEnabled = pending == nil
    rows.put(refresh, bounds.width - inset - 26, y, 26, 25)
    y += 26
    if let problem { note(problem) }
    for platform in DevicePlatform.allCases {
      label(platform == .ios ? "iOS" : "Android", size: 1)
      let hosts = state.machineHosts.filter { $0.platforms.contains { $0.platform == platform } }
      if hosts.isEmpty { label(NativeStrings.text("No device hosts"), muted: true) }
      for host in hosts {
        label(NativeStrings.text(host.label), size: -2, muted: true)
        let availability = host.platforms.first { $0.platform == platform }
        let devices = state.devices(on: host.id, platform: platform)
        if devices.isEmpty {
          let hostStatus = state.hostStatuses[host.id]
          note(hostStatus?.detail ?? availability?.reason ?? NativeStrings.text("No devices found"))
        }
        for device in devices {
          let session = state.session(for: device.key, in: chatID)
          renderRow(device, session, at: y, inset: inset, width: width, remote: catalog.remote)
          y += 31
        }
      }
      y += 8
    }
  }

  private func renderRow(_ device: DeviceSummary, _ session: DeviceSession?, at y: CGFloat,
    inset: CGFloat, width: CGFloat, remote: RemoteServer) {
    let active = session != nil && selectedSession == session
    let field = style.label(device.name, -1, style.text, active ? .semibold : .regular)
    field.lineBreakMode = .byTruncatingTail
    field.toolTip = [device.name, device.version].filter { !$0.isEmpty }.joined(separator: " · ")
    let canStop = (device.booted || session != nil) && !device.physical
    let position = inset + width - 30
    var trailing = position
    if canStop {
      let key = session?.key ?? device.key
      let stop = style.button(NativeStrings.text("Stop device"), "stop.fill") { [weak self] in
        self?.run { [weak self] in
          guard let self, canStopDevice(key, on: remote) else { return }
          try await remote.shutDownDevice(key, platform: device.platform)
        }
      }
      stop.isEnabled = pending == nil && canStopDevice(key, on: remote)
      rows.put(stop, trailing, y, 28, 27)
      trailing -= 30
    }
    if let session {
      let close = style.button(NativeStrings.text("Close device session"), "xmark") { [weak self] in
        guard let self else { return }
        run { [weak self, chatID] in
          guard let self, canChangeDevices(on: remote),
            state?.session(for: session.key, in: chatID) == session else { return }
          try await remote.closeDevice(in: chatID, key: session.key)
          if chosen == session.key { chosen = nil }
        }
      }
      close.isEnabled = pending == nil && couldOperate
      rows.put(close, trailing, y, 28, 27)
      trailing -= 30
    }
    let boot = !device.booted && !device.physical && session == nil
    let title = NativeStrings.text(boot ? "Start" : "Open")
    let open = style.button(title) { [weak self] in
      guard let self, self.remote === remote, showsPrivateDetails else { return }
      if let session {
        guard state?.session(for: device.key, in: chatID) == session else { return }
        chosen = session.key
        showsCatalog = false
        catalogChanged()
      } else {
        run { [weak self, chatID] in
          guard let self, canChangeDevices(on: remote) else { return }
          let opened = try await remote.openDevice(in: chatID, key: device.key,
            platform: device.platform, intent: boot ? .start : .open)
          guard !Task.isCancelled, self.remote === remote, opened.threadId == chatID else { return }
          chosen = opened.key
          showsCatalog = false
          preferredSession = opened
        }
      }
    }
    open.isEnabled = pending == nil && (session != nil || couldOperate && (device.booted || boot))
    let openWidth = max(48, ceil(open.intrinsicContentSize.width) + 8)
    let openX = trailing + 28 - openWidth
    rows.put(open, openX, y, openWidth, 27)
    rows.put(field, inset, y + 3, max(0, openX - inset - 4), 22)
  }

  private func canChangeDevices(on remote: RemoteServer) -> Bool {
    presented && window != nil && !isHiddenOrHasHiddenAncestor && showsPrivateDetails && self.remote === remote
      && workspace?.mayOperate(chatID) == true
  }

  private func canStopDevice(_ key: DeviceKey, on remote: RemoteServer) -> Bool {
    canChangeDevices(on: remote) && state?.sessions.contains {
      $0.threadId != chatID && $0.matches(key)
    } == false
  }

  private func run(_ operation: @escaping @MainActor () async throws -> Void) {
    guard pending == nil else { return }
    problem = nil
    pending = Task { [weak self] in
      do { try await operation() }
      catch { self?.problem = error.localizedDescription }
      self?.pending = nil
      self?.dirty = true
      self?.needsLayout = true
    }
    dirty = true
    needsLayout = true
  }
}
