import AppKit
import FoxKit

final class TerminalChatDetails: NSScrollView {
  private let rows = Surface()
  private weak var workspace: Workspace?
  private var chat: Chat?
  private var request: Task<Void, Never>?
  private var schedules = [NativeSchedule]()
  private var scheduleError: String?
  private var usage: ComposerContextUsage?
  private var load: TerminalMachineLoad?
  private var contentHeight: CGFloat = 0
  private struct RenderState: Equatable {
    let project: Project?
    let filesAvailable, canOperate: Bool
    let relatives: [Chat]
    let steps: [PlanStep]
    let schedules: [String]
    let scheduleError: String?
    let context: ComposerContextUsage?
    let load: TerminalMachineLoad?
    let width: CGFloat
    let canvas, text, muted: NSColor
    let font: NSFont
  }
  private var rendered: RenderState?

  init() {
    super.init(frame: .zero)
    documentView = rows
    drawsBackground = false
    hasVerticalScroller = true
    scrollerStyle = .overlay
  }
  required init?(coder: NSCoder) { fatalError() }
  isolated deinit { request?.cancel() }

  func close() {
    request?.cancel()
    request = nil
    chat = nil
    rendered = nil
  }

  func show(_ chat: Chat, in workspace: Workspace, width: CGFloat) -> CGFloat {
    if self.chat?.id != chat.id {
      close()
      self.chat = chat
      self.workspace = workspace
      schedules = []
      usage = nil
      load = nil
      scheduleError = nil
      refresh()
    }
    render(workspace, chat: chat, width: width)
    return contentHeight
  }

  private func refresh() {
    guard let workspace, let chat, workspace.connected, let remote = workspace.server as? RemoteServer else { return }
    request?.cancel()
    request = Task { [weak self] in
      async let usage = try? remote.composerContextUsage(chat.id)
      async let load = try? remote.terminalMachineLoad()
      let tasks: Result<[NativeSchedule], Error>
      do { tasks = .success(try await remote.schedules().filter { $0.threadId == chat.id }) }
      catch { tasks = .failure(error) }
      let values = await (usage, load)
      guard let self, !Task.isCancelled, self.chat?.id == chat.id else { return }
      switch tasks {
      case .success(let items): self.schedules = items; scheduleError = nil
      case .failure(let error): scheduleError = error.localizedDescription
      }
      self.usage = values.0
      self.load = values.1
      self.workspace?.needsLayout = true
    }
  }

  private func render(_ workspace: Workspace, chat: Chat, width: CGFloat) {
    let style = workspace.s
    let state = RenderState(project: workspace.shell.projects.first { $0.id == chat.projectID },
      filesAvailable: workspace.workspaceSplitSurfaces.contains(.files),
      canOperate: workspace.allowsWorkspaceOperation("orchestration:operate"),
      relatives: workspace.shell.chats.filter { $0.parentID == chat.id || $0.id == chat.parentID },
      steps: workspace.workspacePlan?.planSteps ?? [],
      schedules: schedules.map { "\($0.id) \($0.enabled) \($0.title)" },
      scheduleError: scheduleError, context: usage ?? workspace.primary?.contextUsage,
      load: workspace.connected ? load : nil, width: width,
      canvas: style.canvas, text: style.text, muted: style.muted, font: style.font(-3))
    guard state != rendered else { return }
    rendered = state
    rows.paint(style.canvas)
    var content = [NSView]()
    func label(_ text: String, heading: Bool = false) {
      content.append(style.label(text, -3, heading ? style.text : style.muted, heading ? .medium : .regular))
    }
    func action(_ title: String, symbol: String? = nil, enabled: Bool = true, _ run: @escaping () -> Void) {
      let button = style.button(title, symbol, run)
      if symbol != nil { button.imagePosition = .imageLeading }
      button.alignment = .left
      button.isEnabled = enabled
      button.setInteraction(hover: style.hover, pressed: style.pressed)
      content.append(button)
    }
    if let project = state.project {
      action(project.name, symbol: "folder", enabled: state.filesAvailable) { [weak workspace] in
        workspace?.inspectFiles()
      }
    }
    if !schedules.isEmpty || scheduleError != nil {
      label("Automations", heading: true)
      if let scheduleError { label(scheduleError) }
      for schedule in schedules {
        action(schedule.title + (schedule.enabled ? "" : " · paused"),
          enabled: state.canOperate) { [weak self] in
          self?.automationMenu(schedule)
        }
      }
    }
    if !state.relatives.isEmpty {
      label("Lineage", heading: true)
      for relative in state.relatives {
        action(relative.title, symbol: "bubble.left") { [weak workspace] in workspace?.open(relative.id) }
      }
    }
    if !state.steps.isEmpty {
      label("Tasks", heading: true)
      for step in state.steps {
        let status = switch step.status {
        case "completed": "Completed"
        case "running", "inProgress", "in_progress": "Running"
        default: "Pending"
        }
        label("\(step.text) · \(status)")
      }
    }
    if let context = state.context {
      label("Context window", heading: true)
      let used = context.usedTokens.formatted()
      label(context.maxTokens.map { "\(used) of \($0.formatted()) tokens" } ?? "\(used) tokens used")
    }
    if let load = state.load {
      label("CPU   " + (load.cpuUtilization.map { "\(Int(($0 * 100).rounded()))%" } ?? "Unavailable"))
      label("Memory   " + ByteCountFormatter.string(fromByteCount: load.availableMemoryBytes, countStyle: .memory) + " available")
      if let space = load.diskFreeBytes {
        label("Disk   " + ByteCountFormatter.string(fromByteCount: space, countStyle: .file) + " free")
      }
    }
    rows.subviews = []
    for (index, row) in content.enumerated() {
      rows.put(row, 12, CGFloat(index) * 24 + 4, width - 24, 24)
    }
    contentHeight = CGFloat(content.count) * 24 + (content.isEmpty ? 0 : 8)
    rows.frame = NSRect(x: 0, y: 0, width: width, height: contentHeight)
  }

  private func automationMenu(_ schedule: NativeSchedule) {
    guard let workspace, let remote = workspace.server as? RemoteServer,
      workspace.allowsWorkspaceOperation("orchestration:operate")
    else { return }
    let menu = NSMenu()
    menu.chatAction("Run now") { [weak self] in
      Task {
        do {
          try await remote.runSchedule(schedule.id)
          self?.refresh()
        } catch { self?.workspace?.report(error.localizedDescription) }
      }
    }
    menu.chatAction(schedule.enabled ? "Pause" : "Resume") { [weak self] in
      Task {
        do {
          try await remote.enableSchedule(schedule.id, enabled: !schedule.enabled)
          self?.refresh()
        } catch { self?.workspace?.report(error.localizedDescription) }
      }
    }
    #if !FOX_STORE
      menu.chatAction("Manage scheduled tasks") { [weak workspace] in workspace?.owner?.openSettings(.scheduling) }
    #endif
    menu.popUp(positioning: nil, at: convert(window?.mouseLocationOutsideOfEventStream ?? .zero, from: nil), in: self)
  }
}
