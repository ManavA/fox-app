import AppKit
import FoxKit
import SwiftUI

extension Conversation {
  private var team: (any TeamServer)? { server as? any TeamServer }
  var canStartTeam: Bool {
    draft.newChat == nil && online && !isMovedAway && team != nil
      && place.permissions.isSuperset(of: ["orchestration:operate"])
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
      })
    let controller = NSHostingController(rootView: picker)
    controller.view.frame.size = NSSize(width: width,
      height: min(CGFloat(160 + 74 * max(2, tasks.count)), 480, workspace.bounds.height - 12))
    showDraftFloatingMenu(controller, anchor: attach, placement: .leading)
  }

  func startGroup(_ tasks: [GroupTask], from original: String) {
    guard let team, !tasks.isEmpty else { return }
    begin(clearing: original) { try await team.startGroup(self.id, tasks: tasks) }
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
      ScrollView {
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
      HStack {
        Spacer()
        Button { start(tasks) } label: {
          Text(NativeStrings.text("Start group"))
            .foregroundStyle(Color(nsColor: style.messageActionForeground))
            .padding(.horizontal, 12).frame(height: 28)
            .background(Color(nsColor: style.messageAction), in: RoundedRectangle(cornerRadius: style.corner(6)))
        }
        .buttonStyle(.plain).disabled(tasks.isEmpty).opacity(tasks.isEmpty ? 0.64 : 1)
      }
    }
    .padding(14)
    .frame(width: width)
    .font(Font(style.soft(14)))
    .foregroundStyle(Color(nsColor: style.text))
    .background(Color(nsColor: style.panel), in: RoundedRectangle(cornerRadius: style.corner(12)))
    .overlay { RoundedRectangle(cornerRadius: style.corner(12)).strokeBorder(Color(nsColor: style.windowLine), lineWidth: 0.5) }
  }
}
