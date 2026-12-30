import CGhostty
import SwiftUI

private final class Grid {
  let vt: OpaquePointer
  var lines: [AttributedString]
  init?(_ size: TerminalSize) {
    lines = Array(repeating: "", count: size.rows)
    guard let pointer = ft_new(UInt16(size.cols), UInt16(size.rows)) else { return nil }
    vt = pointer
  }
  deinit { ft_free(vt) }
  func resize(_ size: TerminalSize) {
    guard
      ghostty_terminal_resize(ft_terminal(vt), UInt16(size.cols), UInt16(size.rows), 9, 19)
        == GHOSTTY_SUCCESS
    else { return }
    lines = Array(repeating: "", count: size.rows)
  }
  func feed(_ bytes: Data) {
    bytes.withUnsafeBytes { raw in
      if let p = raw.bindMemory(to: UInt8.self).baseAddress {
        ghostty_terminal_vt_write(ft_terminal(vt), p, raw.count)
      }
    }
  }
  func paint() -> AttributedString {
    let frame = ft_frame(vt)
    var y: Int32 = 0
    var cell = FoxCell()
    while ft_row(vt, &y) {
      var line = AttributedString()
      while ft_cell(vt, &cell) {
        let value = withUnsafeBytes(of: cell.text) {
          String(decoding: $0.prefix(cell.count), as: UTF8.self)
        }
        var char = AttributedString(value.isEmpty && cell.width > 0 ? " " : value)
        char.foregroundColor = color(cell.fg)
        char.backgroundColor = color(cell.bg)
        line += char
      }
      if lines.indices.contains(Int(y)) { lines[Int(y)] = line }
    }
    ft_clean(vt)
    var output = AttributedString()
    for (index, var line) in lines.enumerated() {
      if index == frame.y && frame.shape >= 0 && frame.x >= 0 && frame.x < line.characters.count {
        let i = line.characters.index(line.startIndex, offsetBy: Int(frame.x))
        line[i..<line.characters.index(after: i)].backgroundColor = color(frame.cursor)
      }
      if index > 0 { output += AttributedString("\n") }
      output += line
    }
    return output
  }
  func color(_ rgb: UInt32) -> Color {
    Color(
      red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255,
      blue: Double(rgb & 255) / 255)
  }
}

private struct Keyboard: UIViewRepresentable {
  let send: (String) -> Void
  final class Input: UIView, UIKeyInput {
    var send: ((String) -> Void)?
    var hasText: Bool { true }
    override var canBecomeFirstResponder: Bool { true }
    var autocorrectionType: UITextAutocorrectionType = .no
    var autocapitalizationType: UITextAutocapitalizationType = .none
    var smartQuotesType: UITextSmartQuotesType = .no
    var smartDashesType: UITextSmartDashesType = .no
    func insertText(_ text: String) { send?(text == "\n" ? "\r" : text) }
    func deleteBackward() { send?("\u{7f}") }
    override func didMoveToWindow() { if window != nil { becomeFirstResponder() } }
  }
  func makeUIView(context: Context) -> Input { Input() }
  func updateUIView(_ view: Input, context: Context) { view.send = send }
}

struct TerminalSheet: View {
  @Environment(Workspace.self) var app
  @Environment(\.dismiss) var dismiss
  let chat: Chat
  @State private var grid: Grid?
  @State private var output = AttributedString()
  @State private var ctrl = false
  @State private var keyboard = !CommandLine.arguments.contains("-terminal")
  @ScaledMetric(relativeTo: .callout) private var points = 15.0
  @State private var dimensions = TerminalSize(cols: 0, rows: 0)
  @State private var session: (any TerminalSession)?
  var font: UIFont { .monospacedSystemFont(ofSize: points, weight: .regular) }
  nonisolated static func fitted(_ bounds: CGSize, font: UIFont, sample: Bool) -> TerminalSize {
    let cell = ("M" as NSString).size(withAttributes: [.font: font]).width
    let cols = max(10, min(500, Int((bounds.width - 16) / cell)))
    let rows = max(4, min(250, Int((bounds.height - 16) / ceil(font.lineHeight))))
    return .init(cols: cols, rows: sample ? max(48, rows) : rows)
  }
  @State private var status = "Opening terminal…"
  @State private var keys = AsyncStream<String>.makeStream()
  @State private var paint: Task<Void, Never>?
  @State private var selected: TerminalRef?
  @State private var tabs = [TerminalInfo]()
  let shortcuts = [
    ("Esc", "\u{1b}"), ("Tab", "\t"), ("←", "\u{1b}[D"), ("↑", "\u{1b}[A"), ("↓", "\u{1b}[B"),
    ("→", "\u{1b}[C"),
  ]
  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        ScrollView([.horizontal, .vertical]) {
          Text(output).font(Font(font)).fixedSize().padding(6)
        }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
          .onGeometryChange(for: TerminalSize.self) { [font, sample = app.sample] proxy in
            Self.fitted(proxy.size, font: font, sample: sample)
          } action: {
            dimensions = $0
          }
          .background(Color(red: 20 / 255, green: 23 / 255, blue: 29 / 255))
          .overlay(alignment: .top) {
            if !status.isEmpty {
              Text(status).padding(8).background(.regularMaterial, in: Capsule())
            }
          }
        if keyboard { Keyboard(send: send).frame(width: 1, height: 1).accessibilityHidden(true) }
        ScrollView(.horizontal, showsIndicators: false) {
          HStack {
            Button("Ctrl") { ctrl.toggle() }.tint(ctrl ? .orange : .secondary).accessibilityValue(
              ctrl ? "On" : "Off")
            ForEach(shortcuts, id: \.0) { key in Button(key.0) { send(key.1) } }
            Button("Page up") { scroll(18) }
            Button("Page down") { scroll(-18) }
          }.buttonStyle(.bordered).padding(6)
        }.fixedSize(horizontal: false, vertical: true).background(.bar)
      }.navigationTitle(app.sample ? "Sample terminal" : "Terminal").navigationBarTitleDisplayMode(
        .inline
      )
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Menu("Sessions", systemImage: "terminal") {
            ForEach(tabs, id: \.ref) { tab in Button(tab.label) { selected = tab.ref } }
            Button("New shell") { open() }
            if let selected {
              Button("Close shell", role: .destructive) {
                Task { if await app.send(.closeTerminal(selected)) { dismiss() } }
              }
            }
          }
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
          Button("Toggle keyboard", systemImage: "keyboard") { keyboard.toggle() }
          Button("Done") { dismiss() }
        }
      }
      .task(id: dimensions.cols > 0) {
        guard dimensions.cols > 0, let server = app.server else { return }
        do {
          var first = true
          for try await all in server.terminals() {
            tabs = all.filter { $0.threadId == chat.id }
            if first {
              first = false
              if let saved = tabs.first { selected = saved.ref } else { open() }
            }
          }
        } catch { status = error.localizedDescription }
      }
      .task(id: selected) { await attach() }
      .task(id: dimensions) {
        guard let session, let grid else { return }
        do {
          let next = dimensions
          try await session.resize(next)
          guard !Task.isCancelled else { return }
          grid.resize(next)
          output = grid.paint()
        } catch { if !Task.isCancelled { app.problem = "Couldn’t resize terminal." } }
      }
      .onDisappear {
        keys.continuation.finish()
        paint?.cancel()
      }
    }
  }
  func open() {
    guard let project = app.state.projects.first(where: { $0.id == chat.projectID }) else { return }
    let ref = TerminalRef(chatID: chat.id, terminalID: UUID().uuidString)
    Task {
      let cwd = await app.remote?.link.directory(for: chat.id) ?? project.path
      if await app.send(.openTerminal(ref, cwd: cwd, size: dimensions)) {
        selected = ref
      } else {
        status = "The computer couldn’t open a shell."
      }
    }
  }
  func scroll(_ amount: Int32) {
    guard let grid else { return }
    _ = ft_scroll(grid.vt, amount)
    output = grid.paint()
  }
  func send(_ value: String) {
    guard status.isEmpty else { return }
    if ctrl, let byte = value.uppercased().utf8.first, byte >= 64, byte <= 95 {
      ctrl = false
      keys.continuation.yield(String(UnicodeScalar(byte - 64)))
    } else {
      keys.continuation.yield(value)
    }
  }
  func attach() async {
    guard let server = app.server, let selected else { return }
    status = "Connecting…"
    output = ""
    grid = nil
    keys.continuation.finish()
    let input = AsyncStream<String>.makeStream()
    keys = input
    let session = server.terminal(selected, size: dimensions)
    self.session = session
    let writer = Task {
      do { for await text in input.stream { try await session.write(Data(text.utf8)) } } catch {
        if !Task.isCancelled { status = "Terminal input failed." }
      }
    }
    defer {
      writer.cancel()
      input.continuation.finish()
    }
    do {
      for try await event in session.events() {
        if Task.isCancelled { return }
        switch event {
        case .snapshot(let data):
          grid = Grid(dimensions)
          grid?.feed(data)
          status = grid == nil ? "Terminal unavailable." : ""
        case .output(let data): grid?.feed(data)
        case .exit(let code): status = "Exited with code \(code)"
        case .title: continue
        }
        if paint == nil {
          paint = Task {
            try? await Task.sleep(for: .milliseconds(33))
            if !Task.isCancelled, let grid { output = grid.paint() }
            paint = nil
          }
        }
      }
    } catch { if !Task.isCancelled { status = error.localizedDescription } }
  }
}
