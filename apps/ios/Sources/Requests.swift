import SwiftUI

struct RequestCard: View {
  @Environment(Workspace.self) var app
  @Environment(\.dynamicTypeSize) var size
  @Environment(\.colorScheme) var scheme
  @AppStorage("theme") var theme = Theme.automatic
  let chat: String
  let row: ChatMessage
  @State private var selections = [String: [String]]()
  @State private var text = [String: String]()
  @State private var sending = false
  @State private var completed = false
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if row.waitingForReply, let id = row.requestID, !completed {
        switch row.detail {
        case .approval(let prompt, let command, let choices, nil):
          Label(
            command != nil
              ? "The agent wants to run a command"
              : row.requestKind == "file-change"
                ? "The agent wants to edit files"
                : row.requestKind == "file-read"
                  ? "The agent wants to read files" : "The agent needs permission",
            systemImage: "hand.raised"
          ).font(.headline)
          if prompt != command { Text(prompt) }
          if let reason = row.reason { Text(reason) }
          if let folder = row.directory { Text(folder).font(.caption) }
          if let command { Snippet(code: command, language: "Shell") }
          let actions = choices.filter { $0.decision != .acceptAlways }
          ForEach(actions, id: \.decision) { choice in
            if let warning = choice.warning { Text("\(choice.label) · \(warning)").bold() }
            if let scope = choice.scope { Text("\(choice.label) · \(scope)") }
          }
          let layout =
            size.isAccessibilitySize ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout())
          layout {
            ForEach(actions.filter { $0.decision != .acceptForSession }, id: \.decision) { choice in
              let allow = choice.decision == .accept
              Button {
                reply(.approve(chat, requestID: id, decision: choice.decision))
              } label: {
                Text(allow ? "Allow once" : choice.decision == .decline ? "Decline" : "Cancel")
                  .font(.body.weight(.medium)).multilineTextAlignment(.center)
                  .padding(.horizontal, 4).frame(maxWidth: .infinity, minHeight: 46)
                  .foregroundStyle(
                    allow ? (scheme == .dark ? Color.black : Color.white) : Color.primary
                  )
                  .background(allow ? theme.accent : Color.clear)
                  .clipShape(RoundedRectangle(cornerRadius: theme == .terminal ? 0 : 12))
                  .overlay(
                    RoundedRectangle(cornerRadius: theme == .terminal ? 0 : 12)
                      .stroke(allow ? Color.clear : Color.secondary.opacity(0.55)))
              }.buttonStyle(.plain)
            }
            if actions.contains(where: { $0.decision == .acceptForSession }) {
              Menu("More options", systemImage: "ellipsis.circle") {
                Button("Allow for this chat") {
                  reply(.approve(chat, requestID: id, decision: .acceptForSession))
                }
              }.labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
            }
          }
        case .questions(let questions):
          ForEach(questions) { q in
            Text(q.text).font(.headline)
            ForEach(q.choices, id: \.value) { choice in
              let checked = selections[q.id]?.contains(choice.value) == true
              Button {
                text[q.id] = ""
                if checked {
                  selections[q.id]?.removeAll { $0 == choice.value }
                } else if q.multiple {
                  selections[q.id, default: []].append(choice.value)
                } else {
                  selections[q.id] = [choice.value]
                }
              } label: {
                VStack(alignment: .leading) {
                  Label(choice.label, systemImage: checked ? "checkmark.circle.fill" : "circle")
                  if let info = choice.description {
                    Text(info).font(.footnote).foregroundStyle(.secondary)
                  }
                }
              }
            }
            if q.allowsText {
              TextField(
                "Your answer", text: Binding(get: { text[q.id] ?? "" }, set: { text[q.id] = $0 }),
                axis: .vertical
              ).textFieldStyle(.roundedBorder)
                .onChange(of: text[q.id]) {
                  if text[q.id]?.isEmpty == false { selections[q.id] = [] }
                }
            }
          }
          Button("Send answer") {
            if let answers = answers(questions) {
              reply(.respond(chat, requestID: id, answers: answers))
            }
          }.buttonStyle(.borderedProminent).disabled(answers(questions) == nil)
        default: Text(row.text)
        }
      } else {
        Text(row.text)
        if case .approval(_, _, _, let decision?) = row.detail {
          Label(
            [.accept, .acceptAlways, .acceptForSession].contains(decision)
              ? "Approved" : "Declined", systemImage: "checkmark.circle")
        } else {
          Text(completed ? "Sent" : row.state.rawValue.capitalized).foregroundStyle(.secondary)
        }
      }
    }.controlSize(.large).padding().frame(maxWidth: .infinity, alignment: .leading)
      .background(.tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
      .disabled(!app.ready || sending).sensoryFeedback(.success, trigger: completed)
  }
  func answers(_ questions: [Question]) -> [String: QuestionAnswer]? {
    var result = [String: QuestionAnswer]()
    for q in questions {
      let picks = selections[q.id] ?? []
      let typed = (text[q.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if !typed.isEmpty {
        result[q.id] = .text(typed)
      } else if picks.count < (q.minSelections ?? (q.required == false ? 0 : 1)) {
        return nil
      } else if !picks.isEmpty {
        result[q.id] = q.multiple ? .choices(picks) : .text(picks[0])
      }
    }
    return result
  }
  func reply(_ command: FoxCommand) {
    sending = true
    Task {
      completed = await app.send(command)
      sending = false
    }
  }
}
