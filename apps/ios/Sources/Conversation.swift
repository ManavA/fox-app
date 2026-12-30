import SwiftUI

struct Conversation: View {
  @Environment(Workspace.self) var app
  @Environment(\.colorScheme) var scheme
  @Environment(\.dynamicTypeSize) var size
  var quiet: Color { Color(white: scheme == .dark ? 0.76 : 0.33) }
  var subtitle: String {
    if !app.ready { return app.status }
    if app.sample { return "Sample project" }
    return app.state.projects.first { $0.id == chat.projectID }?.name ?? app.label
  }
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
      let tool = row.message.role == .tool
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
                .font(.subheadline).lineLimit(size.isAccessibilitySize ? nil : 1).truncationMode(
                  .middle
                ).foregroundStyle(quiet)
              }.tint(quiet)
            } else if let row = group.rows.first {
              if row.message.role == .diff {
                WorkRow(chat: chat.id, row: row.message)
              } else {
                Message(chat: chat.id, row: row.message, theme: theme, timeline: timeline)
              }
            }
          }
          if let error = timeline.error { Text(error.localizedDescription) }
          Color.clear.frame(height: 1).id("bottom").onAppear { follow = true }.onDisappear {
            follow = false
          }
        }.padding().frame(maxWidth: 760, alignment: .leading).frame(maxWidth: .infinity)
      }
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
      .safeAreaInset(edge: .top, spacing: 0) {
        if size.isAccessibilitySize {
          VStack(alignment: .leading) {
            Text(chat.title).font(.headline)
            Text(subtitle).font(.caption).foregroundStyle(quiet)
          }.padding(.horizontal).padding(.bottom, 6)
            .frame(maxWidth: 760, alignment: .leading).background(theme.background)
        }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        Composer(chat: chat).frame(maxWidth: 760).disabled(timeline.stale)
      }
      .background(theme.background.ignoresSafeArea())
      .navigationTitle(size.isAccessibilitySize ? "" : chat.title).navigationBarTitleDisplayMode(
        .inline
      )
      .toolbar {
        if !size.isAccessibilitySize {
          ToolbarItem(placement: .principal) {
            VStack(spacing: 1) {
              Text(chat.title).font(.headline)
              Text(subtitle).font(.caption).foregroundStyle(quiet)
            }.lineLimit(1).dynamicTypeSize(...DynamicTypeSize.xLarge)
              .accessibilityElement(children: .combine).accessibilityIdentifier("chatTitle")
              .accessibilityLabel(chat.title).accessibilityValue(subtitle)
          }
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
          Button("Terminal", systemImage: "terminal") { terminal = true }.keyboardShortcut(
            "t", modifiers: [.command, .option])
          Button("Changes, Ready and memory", systemImage: "doc.text.magnifyingglass") {
            inspector = true
          }.keyboardShortcut("i", modifiers: [.command, .option])
        }
      }
      .onAppear { if app.sample && CommandLine.arguments.contains("-terminal") { terminal = true } }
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
        Text(path).font(.subheadline.weight(.semibold)).lineLimit(2).truncationMode(.middle)
        if let patch {
          if patch.utf8.count > 4000 {
            DisclosureGroup("View patch") { Snippet(code: patch, language: "Diff") }
          } else {
            Snippet(code: patch, language: "Diff")
          }
        } else {
          Text("No patch supplied").foregroundStyle(.secondary)
        }
      case .tool(let input, let output, _):
        Text(row.actionLabel).font(.subheadline.bold())
        if let input { Snippet(code: input) }
        if let output { Snippet(code: output) }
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
            let lines = parts[i].split(
              separator: "\n", maxSplits: 1, omittingEmptySubsequences: false)
            Snippet(
              code: String(lines.last ?? ""), language: lines.count > 1 ? String(lines[0]) : "Code")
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
  let language: String
  @Environment(\.colorScheme) var scheme
  @State private var copied = false
  init(code: String, language: String = "Code") {
    self.code = code.trimmingCharacters(in: .newlines)
    self.language = language.isEmpty ? "Code" : language
  }
  var dark: Bool { scheme == .dark }
  var highlighted: AttributedString {
    if code.utf8.count > 48000 { return AttributedString(code) }
    var result = AttributedString(code)
    for line in code.split(separator: "\n", omittingEmptySubsequences: false) {
      guard let range = Range(line.startIndex..<line.endIndex, in: result) else { continue }
      if line.hasPrefix("+") {
        result[range].foregroundColor = dark ? .mint : Color(red: 0, green: 0.38, blue: 0.19)
      } else if line.hasPrefix("-") {
        result[range].foregroundColor =
          dark ? Color(red: 1, green: 0.55, blue: 0.53) : Color(red: 0.65, green: 0.11, blue: 0.13)
      } else if line.hasPrefix("@@") {
        result[range].foregroundColor = dark ? .cyan : .indigo
      } else {
        for token in line.matches(
          of:
            #/\b(swift|test|func|let|var|const|if|else|return|class|def|struct|import|true|false|[0-9]+)\b|--[a-zA-Z-]+|"[^"]*"/#
        ) {
          if let part = Range(token.range, in: result) {
            result[part].foregroundColor = dark ? .cyan : Color(red: 0.43, green: 0.17, blue: 0.62)
          }
        }
      }
    }
    return result
  }
  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Text(language).font(.caption.bold())
        Spacer()
        Button(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc") {
          UIPasteboard.general.string = code
          copied = true
        }.font(.caption).frame(minHeight: 44)
          .task(id: copied) {
            if copied {
              try? await Task.sleep(for: .seconds(2))
              copied = false
            }
          }
      }.padding(.horizontal, 12)
      Divider()
      ScrollView(.horizontal) {
        Text(highlighted).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
          .fixedSize().padding(12)
      }.fixedSize(horizontal: false, vertical: true)
    }.background(.secondary.opacity(0.09), in: RoundedRectangle(cornerRadius: 10))
  }
}
