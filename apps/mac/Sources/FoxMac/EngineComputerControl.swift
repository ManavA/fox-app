#if !FOX_STORE
  import AppKit
  import Carbon.HIToolbox
  import Darwin
  import SwiftUI

  struct ComputerControlCommand: Decodable {
    let type: String
    let title, app: String?
    let ask, superAgent, paused: Bool?
  }

  /// One press of the person on the setup page. It counts once, and only while the page holds it.
  @MainActor final class ControlYes {
    private var used = false

    func use() -> Bool {
      defer { used = true }
      return !used
    }
  }

  @MainActor final class EngineComputerControl {
    struct Ports {
      let permissions: () async -> Bool
      let ask: (_ superAgent: Bool) async -> Bool
      let openPermissions: () -> Void
      let show: (_ title: String, _ superAgent: Bool) -> Bool
      let update: (_ name: String?, _ paused: Bool) -> Void
      let hide: () -> Void
      let send: (_ event: [String: Any]) -> Void
    }

    private let ports: Ports
    private var allowed = false
    private var superAgent = false
    private var visible = false
    private var paused = false
    private var app: String?
    private var approval: Task<Void, Never>?
    private var superApproval: Task<Void, Never>?
    private weak var pageYes: ControlYes?

    init(_ ports: Ports) { self.ports = ports }

    func allowFromPage(_ yes: ControlYes) { pageYes = yes }

    func handle(_ command: ComputerControlCommand) {
      switch command.type {
      case "checkApproval", "checkSuperAgent":
        check(superAgent: command.type == "checkSuperAgent", ask: command.ask == true)
      case "forgetApproval":
        approval?.cancel()
        approval = nil
        allowed = false
        stop()
      case "forgetSuperAgent":
        superApproval?.cancel()
        superApproval = nil
        superAgent = false
        stop()
      case "helpWithPermission":
        ports.openPermissions()
      case "showIndicator":
        guard allowed || superAgent, command.superAgent != true || superAgent,
          ports.show(String((command.title ?? "Agent").prefix(120)), command.superAgent == true)
        else {
          stop()
          return
        }
        visible = true
        app = nil
        paused = false
        ports.send(["type": "indicatorShown"])
      case "nameApp":
        app = command.app.map { String($0.prefix(60)) }
        if visible { ports.update(app, paused) }
      case "setPaused":
        paused = command.paused == true
        if visible { ports.update(app, paused) }
      case "hideIndicator":
        hide()
      default: break
      }
    }

    private func check(superAgent: Bool, ask: Bool) {
      if !ask {
        answer(superAgent: superAgent, ask: false, approved: superAgent ? self.superAgent : allowed)
        return
      }
      if !superAgent, let yes = pageYes, yes.use() {
        pageYes = nil
        approval?.cancel()
        approval = nil
        allowed = true
        answer(superAgent: false, ask: true, approved: true)
        return
      }
      guard (superAgent ? superApproval : approval) == nil else { return }
      let task = Task { [weak self] in
        guard let self else { return }
        let permitted = await ports.permissions()
        guard !Task.isCancelled else { return }
        if !permitted { ports.openPermissions() }
        let approved = permitted ? await ports.ask(superAgent) : false
        guard !Task.isCancelled else { return }
        if superAgent {
          superApproval = nil
          self.superAgent = approved
        } else {
          approval = nil
          allowed = approved
        }
        answer(superAgent: superAgent, ask: true, approved: approved)
      }
      if superAgent { superApproval = task } else { approval = task }
    }

    private func answer(superAgent: Bool, ask: Bool, approved: Bool) {
      ports.send([
        "type": superAgent ? "superAgent" : "approval",
        superAgent ? "on" : "approved": approved, "asked": ask, "untilQuit": true,
      ])
    }

    func stop() {
      ports.send(["type": "stop"])
      hide()
    }

    private func hide() {
      visible = false
      ports.hide()
    }

    func close() {
      approval?.cancel()
      superApproval?.cancel()
      approval = nil
      superApproval = nil
      allowed = false
      superAgent = false
      stop()
    }
  }

  @MainActor final class EngineComputerChannel {
    private let handle: FileHandle
    let childOutput: FileHandle
    private var read: Task<Void, Never>?
    private var frames: AsyncStream<Data>.Continuation?
    private var session: EngineComputerControl?
    var window: (() -> NSWindow?)?
    var openPermissions: (() -> Void)?
    private let helper: URL
    private let indicator = EngineControlIndicator()
    private var approvalSheet: NSWindow?

    init?(helper: URL) {
      var descriptors = [Int32](repeating: -1, count: 2)
      guard socketpair(AF_UNIX, SOCK_STREAM, 0, &descriptors) == 0 else { return nil }
      var noSignal: Int32 = 1
      guard setsockopt(descriptors[0], SOL_SOCKET, SO_NOSIGPIPE, &noSignal, 4) == 0,
        fcntl(descriptors[0], F_SETFD, FD_CLOEXEC) == 0,
        fcntl(descriptors[1], F_SETFD, FD_CLOEXEC) == 0
      else {
        Darwin.close(descriptors[0])
        Darwin.close(descriptors[1])
        return nil
      }
      handle = FileHandle(fileDescriptor: descriptors[0], closeOnDealloc: true)
      childOutput = FileHandle(fileDescriptor: descriptors[1], closeOnDealloc: true)
      self.helper = helper
    }

    func allowFromPage(_ yes: ControlYes) { session?.allowFromPage(yes) }

    func configure(_ process: Process) {
      guard let executable = process.executableURL else { return }
      // exec keeps Node's PID. Two aliases of the duplex socket carry independent message streams.
      process.executableURL = URL(filePath: "/bin/sh")
      process.arguments =
        [
          "-c", #"exec "$@" 8>&1 9>&1 1>&2"#, "fox-server", executable.path,
        ] + (process.arguments ?? [])
      process.standardOutput = childOutput
    }

    func start() {
      try? childOutput.close()
      let session = EngineComputerControl(
        .init(
          permissions: { [helper] in await EnginePermissions.check(helper)?.allowsControl == true },
          ask: { [weak self] in await self?.ask($0) == true },
          openPermissions: { [weak self] in self?.openPermissions?() },
          show: { [weak self] title, superAgent in
            guard let self, window?()?.isVisible == true else { return false }
            return indicator.show(title: title, superAgent: superAgent) { [weak self] in
              self?.session?.stop()
            }
          },
          update: { [weak self] app, paused in self?.indicator.update(app: app, paused: paused) },
          hide: { [weak self] in self?.indicator.hide() },
          send: { [weak self] in self?.send($0) }))
      self.session = session
      let pipe = AsyncStream<Data>.makeStream()
      frames = pipe.continuation
      handle.readabilityHandler = { file in
        let bytes = file.availableData
        if bytes.isEmpty {
          file.readabilityHandler = nil
          pipe.continuation.finish()
        } else {
          pipe.continuation.yield(bytes)
        }
      }
      read = Task { [weak self] in
        var pending = Data()
        for await bytes in pipe.stream {
          guard !Task.isCancelled else { return }
          pending.append(bytes)
          while let newline = pending.firstIndex(of: 10) {
            let line = pending.prefix(upTo: newline)
            if line.count <= 16_384,
              let command = try? JSONDecoder().decode(ComputerControlCommand.self, from: line)
            {
              session.handle(command)
            }
            pending.removeSubrange(...newline)
          }
          if pending.count > 16_384 { break }
        }
        self?.close()
      }
    }

    private func ask(_ superAgent: Bool) async -> Bool {
      guard let main = window?(), main.isVisible else { return false }
      let window = NSApp.keyWindow ?? main
      guard window.isVisible, window.attachedSheet == nil, window.sheetParent == nil else {
        return false
      }
      let prompt = Self.approvalPrompt(superAgent: superAgent)
      approvalSheet = prompt.window
      return await withCheckedContinuation { reply in
        prompt.beginSheetModal(for: window) { [weak self] result in
          self?.approvalSheet = nil
          reply.resume(returning: result == .alertSecondButtonReturn)
        }
      }
    }

    static func approvalPrompt(superAgent: Bool) -> NSAlert {
      let prompt = NSAlert()
      prompt.messageText =
        superAgent ? "Allow Super Agent mode?" : "Allow agents to control this Mac?"
      prompt.informativeText =
        superAgent
        ? "This gives agents broader control of apps on this Mac until you quit Fox."
        : "Agents can see and operate apps on this Mac until you quit Fox. Fox shows a Stop button while an agent has control."
      prompt.alertStyle = .warning
      prompt.addButton(withTitle: "Don’t Allow")
      prompt.addButton(withTitle: "Allow Until Quit").keyEquivalent = ""
      return prompt
    }

    private func send(_ event: [String: Any]) {
      guard let data = try? JSONSerialization.data(withJSONObject: event) else { return }
      try? handle.write(contentsOf: data + Data([10]))
    }

    func close() {
      read?.cancel()
      read = nil
      handle.readabilityHandler = nil
      frames?.finish()
      frames = nil
      let active = session
      session = nil
      active?.close()
      if let sheet = approvalSheet { sheet.sheetParent?.endSheet(sheet) }
      try? handle.close()
    }
  }

  @MainActor final class EngineControlIndicator {
    private var panel: NSPanel?
    private var registration: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private var sleepObserver: (any NSObjectProtocol)?
    private var view: ComputerControlIndicator?
    private static var onStop: (() -> Void)?

    func show(title: String, superAgent: Bool, onStop: @escaping () -> Void) -> Bool {
      hide()
      guard let screen = NSScreen.main else { return false }
      Self.onStop = onStop
      guard registerStop() else {
        hide()
        return false
      }
      let size = NSSize(width: 450, height: superAgent ? 120 : 98)
      let frame = screen.visibleFrame
      let panel = NSPanel(
        contentRect: NSRect(
          x: frame.midX - size.width / 2, y: frame.maxY - size.height - 8,
          width: size.width, height: size.height),
        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
      panel.isFloatingPanel = true
      panel.hidesOnDeactivate = false
      panel.level = .screenSaver
      panel.collectionBehavior = [
        .canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle,
      ]
      panel.isOpaque = false
      panel.backgroundColor = .clear
      panel.hasShadow = true
      panel.setAccessibilityLabel("Fox computer control")
      let view = ComputerControlIndicator(title: title, superAgent: superAgent, stop: onStop)
      self.view = view
      panel.contentView = NSHostingView(rootView: view)
      self.panel = panel
      sleepObserver = NSWorkspace.shared.notificationCenter.addObserver(
        forName: NSWorkspace.sessionDidResignActiveNotification, object: nil, queue: .main
      ) { _ in Task { @MainActor in EngineControlIndicator.onStop?() } }
      panel.orderFrontRegardless()
      return panel.isVisible
    }

    func update(app: String?, paused: Bool) {
      guard var view else { return }
      view.app = app
      view.paused = paused
      self.view = view
      (panel?.contentView as? NSHostingView<ComputerControlIndicator>)?.rootView = view
    }

    func hide() {
      Self.onStop = nil
      if let registration { UnregisterEventHotKey(registration) }
      if let handler { RemoveEventHandler(handler) }
      if let sleepObserver { NSWorkspace.shared.notificationCenter.removeObserver(sleepObserver) }
      registration = nil
      handler = nil
      sleepObserver = nil
      panel?.orderOut(nil)
      panel = nil
      view = nil
    }

    private func registerStop() -> Bool {
      var type = EventTypeSpec(
        eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
      let target = GetApplicationEventTarget()
      return InstallEventHandler(
        target,
        { _, event, _ in
          var id = EventHotKeyID()
          guard
            GetEventParameter(
              event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
              nil, MemoryLayout<EventHotKeyID>.size, nil, &id) == noErr, id.signature == 0x464f_5843
          else { return OSStatus(eventNotHandledErr) }
          Task { @MainActor in EngineControlIndicator.onStop?() }
          return noErr
        }, 1, &type, nil, &handler) == noErr
        && RegisterEventHotKey(
          UInt32(kVK_Escape), UInt32(controlKey | shiftKey),
          EventHotKeyID(signature: 0x464f_5843, id: 1), target, 0, &registration) == noErr
    }
  }

  struct ComputerControlIndicator: View {
    let title: String
    let superAgent: Bool
    var app: String?
    var paused = false
    let stop: () -> Void

    var body: some View {
      HStack(spacing: 12) {
        Image(systemName: paused ? "pause.circle.fill" : "hand.raised.circle.fill")
          .font(.title2).foregroundStyle(.orange).accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 4) {
          Text(
            paused
              ? "Paused while you use the pointer"
              : app.map { "Agent controls \($0)" } ?? "Agent controls this Mac"
          )
          .font(.headline).lineLimit(1)
          Text(verbatim: title).font(.callout).lineLimit(1)
          if superAgent { Text("Super Agent mode is on").font(.callout).foregroundStyle(.orange) }
          Text("Stop with Control–Shift–Esc").font(.caption).foregroundStyle(.secondary)
        }
        Spacer(minLength: 4)
        Button(action: stop) {
          Text("Stop").fontWeight(.semibold).foregroundStyle(.white)
            .padding(.horizontal, 18).padding(.vertical, 8)
            .background(Color(red: 0.70, green: 0.13, blue: 0.12), in: Capsule())
        }.buttonStyle(.plain)
      }
      .padding(13)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
      .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(.orange.opacity(0.5)) }
    }
  }
#endif
