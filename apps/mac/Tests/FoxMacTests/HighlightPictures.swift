import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor struct HighlightPictures {
  private struct Sample: Decodable {
    let title: String
    let language: String
    let source: String

    var markdown: String {
      if language == "markdown prose" { return source }
      let fence = source.contains("```") ? "````" : "```"
      return "\(fence)\(language)\n\(source)\n\(fence)"
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_HIGHLIGHT_PICTURES"] != nil))
  func capture() throws {
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_HIGHLIGHT_PICTURES"]))
    let data = try Data(contentsOf: root.appending(path: "samples.json"))
    let samples = try JSONDecoder().decode([Sample].self, from: data)
    #expect(samples.count == 40)
    let label = env["FOX_HIGHLIGHT_STAGE"] ?? "native"
    for (mode, width, terminal) in [
      ("light", CGFloat(800), false), ("dark", 800, false),
      ("light-small", 380, false), ("dark-small", 380, false),
      ("terminal-light", 800, true), ("terminal-dark", 800, true),
    ] {
      var preferences = Preferences()
      preferences.mode = mode.contains("dark") ? .dark : .light
      if terminal { preferences.appLook = .terminal }
      let style = Style(preferences, offscreen: true)
      for (page, start) in stride(from: 0, to: samples.count, by: 8).enumerated() {
        let surface = Surface()
        surface.paint(style.canvas)
        var y: CGFloat = 14
        for index in start..<min(start + 8, samples.count) {
          let sample = samples[index]
          let title = style.label(sample.title, 0, style.text, .semibold)
          surface.put(title, 14, y, width - 28, 24)
          y += 25
          let outputRow = MessageRow()
          let view: NSView
          if (12...19).contains(index) {
            view = outputRow.outputCard(command: nil, output: sample.source, style: style,
              width: width - 28, state: TranscriptOutputState(), resize: {})
          } else if sample.language == "diff" {
            view = TranscriptEdit(sample.source, path: "src/price.ts", style: style, width: width - 28,
              allLines: true, decorate: { value, _ in value }, showAll: {})
          } else if (25...36).contains(index) {
            let source = SourceText(frame: NSRect(x: 0, y: 0, width: width - 28, height: 1))
            source.use(style)
            source.drawsBackground = false
            source.isEditable = false
            source.numbered = true
            source.textStorage?.setAttributedString(style.highlight(sample.source, language: sample.language))
            source.measure()
            source.textContainer?.widthTracksTextView = true
            if let container = source.textContainer, let manager = source.layoutManager {
              manager.ensureLayout(for: container)
              source.frame.size.height = ceil(manager.usedRect(for: container).height) + 4
            }
            view = source
          } else {
            outputRow.terminalTranscript = terminal
            let message = ChatMessage(id: String(index), role: .assistant, text: sample.markdown, createdAt: .now)
            let height = outputRow.bind(message, width: width - 28, style: style, open: true,
              answer: nil, agent: "", root: nil, proposal: nil, groupCount: nil, showGroup: false,
              toggleGroup: {}, failure: nil, toggle: {}, respond: { _ in })
            outputRow.frame.size = NSSize(width: width - 28, height: height)
            view = outputRow
          }
          surface.put(view, 14, y, width - 28, view.frame.height)
          y += view.frame.height + 16
        }
        surface.frame.size = NSSize(width: width, height: y)
        surface.layoutSubtreeIfNeeded()
        let image = try #require(surface.bitmapImageRepForCachingDisplay(in: surface.bounds))
        surface.cacheDisplay(in: surface.bounds, to: image)
        try #require(image.representation(using: .png, properties: [:])).write(to:
          root.appending(path: "\(label)-\(mode)-\(page + 1).png"))
      }
      if label == "after" {
        let surface = Surface()
        surface.paint(style.canvas)
        let width = width - 28
        let patch = samples[38].source
        let path = "src/price.ts"
        let marks: [Int: CapturedDiagnostic.Severity] = [3: .error, 4: .warning]
        let changes = ChangesInlineDiff(style)
        changes.patches = [path: patch]
        changes.files = [.init(path: path, added: 2, removed: 2)]
        changes.diagnostics = [path: marks]
        changes.options.wrap = true

        let source = SourceText(frame: NSRect(x: 0, y: 0, width: width, height: 92))
        source.use(style)
        source.drawsBackground = false
        source.isEditable = false
        source.numbered = true
        source.textStorage?.setAttributedString(style.highlight(
          "/* A price\n   after tax */\nexport const rate = 1.08\nexport const kind = 'retail'", language: "ts"))
        source.measure()
        source.diagnostics = marks

        let running = ActivityRow()
        let runningHeight = running.bind(width: width, style: style, title: "Run",
          value: samples[0].source, running: true, command: true, open: true, step: true, toggle: {})
        let row = MessageRow()
        let outputState = TranscriptOutputState()
        let output = ((1...23).map { "✓ price case \($0)" } + ["src/price.ts:3:1: error: Add a type"]).joined(separator: "\n")
        let shown = row.outputCard(command: nil, output: output, style: style,
          width: width, state: outputState, resize: {})
        var y: CGFloat = 12
        for (title, view, height) in [
          ("Running command", running as NSView, runningHeight),
          ("Captured check", shown as NSView, shown.frame.height),
          ("Changes", changes as NSView, 166),
          ("File", source as NSView, 92),
        ] {
          surface.put(style.label(title, 0, style.text, .semibold), 14, y, width, 24)
          y += 24
          surface.put(view, 14, y, width, height)
          y += height + 13
        }
        surface.frame.size = NSSize(width: width + 28, height: y)
        surface.layoutSubtreeIfNeeded()
        let image = try #require(surface.bitmapImageRepForCachingDisplay(in: surface.bounds))
        surface.cacheDisplay(in: surface.bounds, to: image)
        try #require(image.representation(using: .png, properties: [:])).write(to:
          root.appending(path: "after-\(mode)-details.png"))
      }
    }
  }
}
