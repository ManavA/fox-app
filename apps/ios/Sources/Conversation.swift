import SwiftUI

struct Conversation: View {
  @Environment(Workspace.self) var app
  let chat: Chat
  let theme: Theme
  @State private var timeline: ChatViewState
  @State private var limit = 90
  @State private var inspector = false
  @State private var terminal = false
  @State private var follow = true
  init(chat: Chat, theme: Theme) {
    self.chat = chat
    self.theme = theme
    _timeline = State(initialValue: ChatViewState(chat.id))
  }
  struct Grouped: Identifiable {
    let id: String
    let tool: Bool
    var rows: [MessageViewState]
  }
  var groups: [Grouped] {
    var result = [Grouped]()
    let window = timeline.rows.suffix(limit)
    let pending = chat.needsYou ? timeline.rows.last(where: { $0.message.waitingForReply }) : nil
    for row in window where row.id != pending?.id {
      let tool = row.message.role == .tool || row.message.role == .diff
      if tool && result.last?.tool == true {
        result[result.count - 1].rows.append(row)
      } else {
        result.append(.init(id: row.id, tool: tool, rows: [row]))
      }
    }
    if let pending { result.append(.init(id: pending.id, tool: false, rows: [pending])) }
    return result
  }
  var body: some View {
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 18) {
          if timeline.rows.count > limit { Button("Show earlier messages") { limit += 100 } }
          ForEach(groups) { group in
            if group.tool {
              DisclosureGroup {
                ForEach(group.rows) { row in WorkRow(chat: chat.id, row: row.message) }
              } label: {
                Label(
                  group.rows.count > 1
                    ? "\(group.rows.count) actions" : group.rows[0].message.actionLabel,
                  systemImage: "chevron.left.forwardslash.chevron.right"
                )
                .font(.subheadline).foregroundStyle(.secondary)
              }
            } else if let row = group.rows.first {
              Message(chat: chat.id, row: row.message, theme: theme, timeline: timeline)
            }
          }
          if let error = timeline.error { Text(error.localizedDescription) }
          Color.clear.frame(height: 1).id("bottom").onAppear { follow = true }.onDisappear {
            follow = false
          }
        }.frame(maxWidth: 740, alignment: .leading).padding()
      }
      .defaultScrollAnchor(.bottom)
      .scrollDismissesKeyboard(.interactively)
      .onChange(of: timeline.rows.last?.message) { old, new in
        if old == nil || follow || new?.role == .user { proxy.scrollTo("bottom", anchor: .bottom) }
      }
      .overlay(alignment: .bottomTrailing) {
        if !follow {
          Button("Latest", systemImage: "arrow.down") { proxy.scrollTo("bottom", anchor: .bottom) }
            .buttonStyle(.borderedProminent).padding()
        }
      }
      .safeAreaInset(edge: .top) {
        if !app.ready {
          Text(app.status).padding().background(.bar)
        } else if app.sample {
          Text("Sample project").font(.caption.bold()).padding(6).background(
            .thinMaterial, in: Capsule())
        }
      }
      .safeAreaInset(edge: .bottom) { Composer(chat: chat).disabled(timeline.stale) }
      .background(theme.background)
      .navigationTitle(chat.title).navigationBarTitleDisplayMode(.inline)
      .toolbar {
        Button("Terminal", systemImage: "terminal") { terminal = true }.keyboardShortcut(
          "t", modifiers: [.command, .option])
        Button("Changes, Ready and memory", systemImage: "doc.text.magnifyingglass") {
          inspector = true
        }.keyboardShortcut("i", modifiers: [.command, .option])
      }
      .sheet(isPresented: $terminal) { TerminalSheet(chat: chat) }
      .sheet(isPresented: $inspector) { Inspector(chat: chat, timeline: timeline) }
      .task {
        guard let server = app.server else { return }
        if chat.unread { await app.send(.markRead(chat.id, true)) }
        await timeline.run(server)
      }
    }
  }
}

struct WorkRow: View {
  @Environment(Workspace.self) var app
  let chat: String
  let row: ChatMessage
  @State private var full: ChatMessage?
  var missingPatch: Bool {
    if case .diff(_, nil) = row.detail { return true }
    return false
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      switch (full ?? row).detail {
      case .diff(let path, let patch):
        Text(path).bold()
        if let patch {
          Snippet(code: patch)
        } else {
          Text("No patch supplied").foregroundStyle(.secondary)
        }
      case .tool(let input, let output, let exit):
        Text(row.text).bold()
        if let input { Snippet(code: input) }
        if let output { Snippet(code: output) }
        if let exit { Text("Exit \(exit)").font(.caption) }
      default: Text(row.text)
      }
    }.padding(.vertical, 6).textSelection(.enabled)
      .task(id: row.outputOmitted) {
        if row.outputOmitted == true || missingPatch {
          full = try? await app.remote?.turnItem(chat, id: row.id)
        }
      }
  }
}

struct Message: View {
  func markdown(_ text: String) -> AttributedString {
    var result = AttributedString()
    for line in text.components(separatedBy: "\n") {
      if !result.characters.isEmpty { result += AttributedString("\n") }
      let heading = line.prefix(while: { $0 == "#" })
      let title = (1...6).contains(heading.count) && line.dropFirst(heading.count).first == " "
      let content =
        title
        ? String(line.dropFirst(heading.count + 1))
        : line.hasPrefix("- ") ? "• " + String(line.dropFirst(2)) : line
      var parsed =
        (try? AttributedString(
          markdown: content, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
        ?? AttributedString(content)
      if title { parsed.font = .headline }
      result += parsed
    }
    return result
  }
  let chat: String
  let row: ChatMessage
  let theme: Theme
  let timeline: ChatViewState
  var body: some View {
    if row.role == .question {
      if row.waitingForReply, case .approval(let path, nil, _, nil) = row.detail,
        let change = timeline.rows.last(where: { item in
          if case .diff(let file, _) = item.message.detail {
            return file == path && item.message.runID == row.runID
          }
          return false
        })
      {
        WorkRow(chat: chat, row: change.message)
      }
      RequestCard(chat: chat, row: row).disabled(timeline.stale)
    } else if row.role == .user {
      VStack(alignment: .leading, spacing: 6) {
        if row.state == .queued { Label("Queued", systemImage: "clock").font(.caption) }
        ForEach(row.attachments) { item in Label(item.name, systemImage: "photo") }
        Text(row.text).textSelection(.enabled)
      }.padding(12).background(
        theme.accent.opacity(0.13), in: RoundedRectangle(cornerRadius: theme == .terminal ? 0 : 16)
      ).frame(maxWidth: .infinity, alignment: .trailing)
    } else {
      let parts = row.text.components(separatedBy: "```")
      VStack(alignment: .leading, spacing: 8) {
        ForEach(parts.indices, id: \.self) { i in
          if i % 2 == 1 {
            Snippet(code: String(parts[i].drop(while: { $0 != "\n" }).dropFirst()))
          } else {
            let text = parts[i].trimmingCharacters(in: .whitespacesAndNewlines)
            if !text.isEmpty { Text(markdown(text)) }
          }
        }
      }.textSelection(.enabled)
    }
  }
}
struct Snippet: View {
  let code: String
  var highlighted: AttributedString {
    if code.utf8.count > 48000 { return AttributedString(code) }
    var result = AttributedString(code)
    for line in code.split(separator: "\n", omittingEmptySubsequences: false) {
      guard let range = Range(line.startIndex..<line.endIndex, in: result) else { continue }
      if line.hasPrefix("+") {
        result[range].foregroundColor = .green
      } else if line.hasPrefix("-") {
        result[range].foregroundColor = .red
      } else if line.hasPrefix("@@") {
        result[range].foregroundColor = .blue
      } else {
        for token in line.matches(
          of:
            #/\b(func|let|var|const|if|else|return|class|def|struct|import|true|false|[0-9]+)\b|"[^"]*"/#
        ) {
          if let part = Range(token.range, in: result) {
            result[part].foregroundColor = token.output.0.hasPrefix("\"") ? .teal : .purple
          }
        }
      }
    }
    return result
  }
  var body: some View {
    ScrollView(.horizontal) {
      Text(highlighted).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
        .padding(10)
    }
    .background(.secondary.opacity(0.09), in: RoundedRectangle(cornerRadius: 8))
  }
}
