import AppKit
import FoxKit
import SwiftUI

extension Conversation {
  private var team: (any TeamServer)? { server as? any TeamServer }
  var canStartTeam: Bool {
    online && !isMovedAway && team != nil && place.permissions.isSuperset(of: ["orchestration:operate"])
      && (draft.newChat == nil || (canLaunchDraft && currentModel != nil && !isSignedOut
        && draftManagedPermissionDenial(draftPermissionIndex) == nil))
  }
  private var offersRace: Bool { draft.newChat == nil ? canStartTeam : canConfigureDraftRace }

  func addTeamItems(to menu: NSMenu) {
    guard offersRace || canStartTeam else { return }
    menu.addItem(.separator())
    let free = !draft.sending && !draft.pendingLaunch
    if canStartTeam {
      menu.chatAction(NativeStrings.text("Start a group…"), enabled: free) { [weak self] in self?.showGroup() }
    }
    menu.chatAction(NativeStrings.text("Race…"), enabled: free && !working) { [weak self] in self?.showDraftRace() }
  }

  func teamCommands(_ section: String) -> [Command] {
    var items = [Command]()
    if canStartTeam {
      items.append(Command(section, NativeStrings.text("Start a group…"), icon: "person.3",
        searchTerms: "group team swarm workers agents") { [weak self] in self?.showGroup() })
    }
    if offersRace, !working {
      items.append(Command(section, NativeStrings.text("Race…"), icon: "flag.checkered",
        searchTerms: "race compare agents models") { [weak self] in self?.showDraftRace() })
    }
    return items
  }

  /// Each line of the message is the task of one worker.
  static func groupTasks(_ text: String) -> [String] {
    let lines = text.split(whereSeparator: \.isNewline).map { line in
      line.trimmingCharacters(in: .whitespaces).replacing(/^(?:[-*•]|\d+[.)])\s+/, with: "")
    }.filter { !$0.isEmpty }
    return lines.count > GroupPicker.maximum ? [text.trimmingCharacters(in: .whitespacesAndNewlines)] : lines
  }

  func showGroup() {
    guard canStartTeam, !draft.sending, let workspace else { return }
    let options = catalog.filter { $0.acceptsMessages && $0.status == "ready" }.flatMap { provider in
      provider.models.map { GroupPicker.Agent(id: FoxModel.pickerKey(provider.instanceId, $0.slug),
        title: provider.title + " · " + $0.name, provider: provider.driver, model: $0.slug) }
    }
    let own = options.first { $0.id == draft.selection?.pickerKey } ?? options.first
    guard let own else { report?(NativeStrings.text("No agent is ready.")); return }
    let tasks = Self.groupTasks(draft.text)
    let original = draft.text
    let width = min(460, workspace.bounds.width - 12)
    let picker = GroupPicker(style: s, agents: options, width: width,
      rows: (tasks + Array(repeating: "", count: max(0, 2 - tasks.count))).map { .init(text: $0, agent: own.id) },
      dismiss: { [weak self] in self?.closeDraftFloatingMenu() },
      start: { [weak self] tasks in
        self?.closeDraftFloatingMenu()
        self?.startGroup(tasks, from: original)
      }, resized: { [weak self] in self?.fitTeamPanel() })
    showTeamPanel(picker, width: width)
  }

  /// A panel as tall as its rows. Longer lists scroll.
  func showTeamPanel(_ panel: some View, width: CGFloat, anchor: NSView? = nil,
    placement: DraftFloatingMenu.Placement = .leading) {
    guard let workspace else { return }
    let controller = NSHostingController(rootView: panel)
    controller.sizingOptions = []
    let most = min(620, workspace.bounds.height - 12)
    controller.view.frame.size = NSSize(width: width,
      height: min(most, controller.wanted(width)))
    showDraftFloatingMenu(controller, anchor: anchor ?? attach, placement: placement)
  }

  func fitTeamPanel() {
    Task { [weak self] in self?.draftFloatingMenu?.fit() }
  }

  static func leadMessage(_ tasks: [GroupTask]) -> String {
    NativeStrings.text("Lead this group. Each task below has its own worker in its own folder copy. Wait for the workers, then sum up their results.")
      + "\n\n" + tasks.enumerated().map { "\($0.offset + 1). " + $0.element.task }.joined(separator: "\n")
  }

  func startGroup(_ tasks: [GroupTask], from original: String) {
    guard team != nil, !tasks.isEmpty else { return }
    let group = HeldGroup(tasks: tasks, original: original)
    draft.group = group
    guard draft.newChat != nil else { launchGroup(group); return }
    draft.newChat?.raceAgents = nil
    draft.newChat?.selectedModels = nil
    replaceComposerPrompt(Self.leadMessage(tasks))
    submit()
    if !draft.sending, draft.heldAttachmentSend == nil { returnGroup() }
  }

  /// The first message was refused, so the person gets the own text back.
  func returnGroup() {
    guard let group = draft.group, group.reason == nil, !draft.pendingLaunch else { return }
    draft.group = nil
    replaceComposerPrompt(group.original)
  }

  /// A group needs a run of its lead. In a new chat that run starts a moment after the first message.
  func launchGroup(_ group: HeldGroup, fresh: Bool = false) {
    guard let team else { return }
    draft.group = nil
    if !fresh { draft.sending = true }
    refresh()
    Task {
      do {
        for _ in 0..<100 where fresh {
          let lead = workspace?.shell.chats.first { $0.id == id }
          if lead?.activeRunID != nil || lead?.resultID != nil { break }
          try await Task.sleep(for: .milliseconds(100))
        }
        try await team.startGroup(id, tasks: group.tasks)
        if !fresh, draft.text == group.original { draft.visible?.replaceComposerPrompt(""); draft.text = "" }
        report?("")
      } catch {
        draft.group = HeldGroup(tasks: group.tasks, original: fresh ? "" : group.original, reason: error.localizedDescription)
      }
      if !fresh { draft.sending = false }
      (draft.visible ?? self).refresh()
    }
  }

  func startRace(_ task: String, agents: [DraftRaceAgent]) {
    guard let team, !working, (2...4).contains(agents.count) else { return }
    let files = draft.files
    begin(clearing: draft.text) {
      var uploaded = [FoxKit.Attachment]()
      for file in files { uploaded.append(try await team.upload(name: file.name, mime: file.mime, data: file.data)) }
      try await team.race(self.id, task: task.trimmingCharacters(in: .whitespacesAndNewlines), agents: agents,
        attachments: uploaded)
      if self.draft.files == files { self.clearFiles() }
    }
  }

  private func begin(clearing original: String, _ work: @escaping @MainActor () async throws -> Void) {
    draft.sending = true
    refresh()
    Task {
      do {
        try await work()
        if draft.text == original { editor.setPrompt("", style: s); draft.text = "" }
        report?("")
      } catch { report?(error.localizedDescription) }
      draft.sending = false
      refresh()
    }
  }
}

@MainActor protocol TeamPanelSize { func wanted(_ width: CGFloat) -> CGFloat }
extension NSHostingController: TeamPanelSize {
  func wanted(_ width: CGFloat) -> CGFloat { ceil(sizeThatFits(in: NSSize(width: width, height: 4000)).height) }
}

/// A group that waits for the first message of its chat, or could not start.
struct HeldGroup {
  let tasks: [GroupTask]
  let original: String
  var reason: String?
}

struct TeamButton: View {
  let style: Style
  let title: String
  var primary = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Text(title)
        .foregroundStyle(Color(nsColor: primary ? style.messageActionForeground : style.text))
        .padding(.horizontal, 15).frame(height: 28)
        .background(Color(nsColor: primary ? style.messageAction : style.hover),
          in: RoundedRectangle(cornerRadius: style.corner(14)))
    }
    .buttonStyle(.plain)
  }
}

struct TeamTaskField: View {
  let style: Style
  let label: String
  @SwiftUI.Binding var text: String

  var body: some View {
    TextField(label, text: $text, axis: .vertical)
      .textFieldStyle(.plain)
      .lineLimit(1...4)
      .padding(.horizontal, 10).padding(.vertical, 7)
      .background(Color(nsColor: style.softFill), in: RoundedRectangle(cornerRadius: style.corner(8)))
      .accessibilityLabel(label)
  }
}

struct GroupPicker: View {
  static let maximum = 8
  struct Agent: Identifiable {
    let id, title, provider, model: String
  }
  struct Row: Identifiable {
    let id = UUID()
    var text: String
    var agent: String
  }
  let style: Style
  let agents: [Agent]
  let width: CGFloat
  @State var rows: [Row]
  let dismiss: () -> Void
  let start: ([GroupTask]) -> Void
  var resized: () -> Void = {}

  static func tasks(_ rows: [Row], agents: [Agent]) -> [GroupTask] {
    rows.compactMap { row in
      let text = row.text.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !text.isEmpty else { return nil }
      let agent = agents.first { $0.id == row.agent }
      return GroupTask(task: text, provider: agent?.provider, model: agent?.model)
    }
  }

  var body: some View {
    let tasks = Self.tasks(rows, agents: agents)
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text(NativeStrings.text("Start a group")).font(Font(style.soft(17, .semibold)))
        Spacer()
        Button(action: dismiss) { Image(systemName: "xmark") }
          .buttonStyle(.plain).accessibilityLabel(NativeStrings.text("Close"))
      }
      Text(NativeStrings.text("Each agent works on its own task in its own folder copy."))
        .foregroundStyle(Color(nsColor: style.muted)).fixedSize(horizontal: false, vertical: true)
      ViewThatFits(in: .vertical) {
        list
        ScrollView { list }
      }
      HStack {
        Spacer()
        TeamButton(style: style, title: NativeStrings.text("Start group"), primary: true) { start(tasks) }
          .disabled(tasks.isEmpty).opacity(tasks.isEmpty ? 0.64 : 1)
      }
    }
    .padding(14)
    .frame(width: width)
    .font(Font(style.soft(14)))
    .foregroundStyle(Color(nsColor: style.text))
    .background(Color(nsColor: style.panel), in: RoundedRectangle(cornerRadius: style.corner(12)))
    .overlay { RoundedRectangle(cornerRadius: style.corner(12)).strokeBorder(Color(nsColor: style.windowLine), lineWidth: 0.5) }
    .onChange(of: rows.count) { resized() }
  }

  private var list: some View {
    VStack(alignment: .leading, spacing: 10) {
      ForEach($rows) { $row in
        VStack(alignment: .leading, spacing: 2) {
          TeamTaskField(style: style, label: NativeStrings.text("Task"), text: $row.text)
          HStack {
            Menu(agents.first { $0.id == row.agent }?.title ?? "") {
              ForEach(agents) { agent in Button(agent.title) { row.agent = agent.id } }
            }
            .menuStyle(.borderlessButton).fixedSize()
            .accessibilityLabel(NativeStrings.text("Agent"))
            Spacer()
            if rows.count > 1 {
              Button { rows.removeAll { $0.id == row.id } } label: { Image(systemName: "minus.circle") }
                .buttonStyle(.plain).foregroundStyle(Color(nsColor: style.muted))
                .accessibilityLabel(NativeStrings.text("Remove task"))
            }
          }
          .padding(.horizontal, 6)
        }
      }
      if rows.count < Self.maximum {
        Button { rows.append(.init(text: "", agent: rows.last?.agent ?? agents.first?.id ?? "")) } label: {
          Label(NativeStrings.text("Add task"), systemImage: "plus")
        }
        .buttonStyle(.plain).foregroundStyle(Color(nsColor: style.softAccentInk))
      }
    }
  }
}
