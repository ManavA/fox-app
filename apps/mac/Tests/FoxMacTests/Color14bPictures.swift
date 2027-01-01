import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct Color14bPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_COLOR14B_PICTURES"] != nil))
  func conversation() throws {
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_COLOR14B_PICTURES"]))
    let stage = try #require(env["FOX_COLOR14B_STAGE"])
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    for (name, width, mode) in [
      ("light", CGFloat(880), Mode.light), ("dark", 880, .dark),
      ("light-small", 380, .light), ("dark-small", 380, .dark),
    ] {
      let chat = fixture(width: width, height: width == 380 ? 1180 : 1080, mode: mode)
      chat.acceptChatUpdate(.snapshot(pictureRows))
      chat.transcript.setChatDetail(.normal)
      chat.refresh()
      chat.layoutSubtreeIfNeeded()
      chat.transcript.showStep("check")
      chat.transcript.scrollToStart()
      try save(bitmap(chat), to: root.appending(path: "\(stage)-\(name).png"))
      try save(bitmap(changes(style: chat.s, width: width)), to:
        root.appending(path: "\(stage)-changes-\(name).png"))
    }

    var results = [String]()
    for trial in 0..<3 {
      let chat = fixture(width: 880, height: 720, mode: .dark)
      let prompt = LookFixture.user("stream-prompt", "Show the sample shell settings.")
      chat.acceptChatUpdate(.snapshot([prompt]))
      chat.layoutSubtreeIfNeeded()
      var answer = ChatMessage(id: "stream-answer", role: .assistant, text: "", createdAt: .now, streaming: true)
      var previousColors = [Int: NSColor]()
      var olderColors = [Int: Set<NSColor>]()
      var reversals = Set<Int>()
      var compared = 0
      var previousPixels = [Int: Data]()
      var olderPixels = [Int: Set<Data>]()
      var pixelReversals = Set<Int>()
      var rasterComparisons = 0
      let chunks = streamChunks()
      let framePoints = Set([9, 10, 11, 24, 100, chunks.count - 1, chunks.count])
      #expect(chunks.joined().components(separatedBy: "\n").count == 200)
      for step in 0...chunks.count {
        if step == chunks.count {
          answer.streaming = false
        } else {
          answer.text += chunks[step]
        }
        let start = DispatchTime.now().uptimeNanoseconds
        chat.acceptChatUpdate(.upsert(answer))
        let accepted = DispatchTime.now().uptimeNanoseconds
        chat.transcript.flush()
        chat.layoutSubtreeIfNeeded()
        let laidOut = DispatchTime.now().uptimeNanoseconds
        let frame = try bitmap(chat)
        let rendered = DispatchTime.now().uptimeNanoseconds

        if trial == 0 {
          let code = codeView(chat)
          let colors = frameColors(code)
          let pixels = rasterLines(code, in: chat, frame: frame)
          for (line, pixels) in pixels {
            if let last = previousPixels[line] {
              rasterComparisons += 1
              if last != pixels {
                if olderPixels[line, default: []].contains(pixels) { pixelReversals.insert(line) }
                olderPixels[line, default: []].insert(last)
              }
            }
            previousPixels[line] = pixels
          }
          for (offset, color) in colors {
            if let last = previousColors[offset] {
              compared += 1
              if last != color {
                if olderColors[offset, default: []].contains(color) { reversals.insert(offset) }
                olderColors[offset, default: []].insert(last)
              }
            }
          }
          previousColors.merge(colors) { _, new in new }
          if framePoints.contains(step) {
            try save(frame, to: root.appending(path: "\(stage)-stream-\(step).png"))
          }
        }
        results.append("\(trial + 1),\(step + 1),\(accepted - start),\(laidOut - accepted),\(rendered - laidOut)")
      }
      if trial == 0 {
        #expect(compared > 1000)
        #expect(rasterComparisons > 100)
        let summary = """
          Compared \(compared) foreground attributes and \(rasterComparisons) rendered glyph patches.
          Foreground reversals at code offsets: \(reversals.sorted())
          Glyph reversals at line numbers: \(pixelReversals.sorted())

          """
        try summary.write(to: root.appending(path: "\(stage)-colors.txt"), atomically: true, encoding: .utf8)
        if env["FOX_COLOR14B_CHECK_STREAM"] == "1" {
          #expect(reversals.isEmpty)
          #expect(pixelReversals.isEmpty)
        }
      }
    }
    let csv = (["trial,step,accept_ns,layout_ns,render_ns"] + results).joined(separator: "\n") + "\n"
    try csv.write(to: root.appending(path: "\(stage)-steps.csv"), atomically: true, encoding: .utf8)
  }

  private func fixture(width: CGFloat, height: CGFloat, mode: Mode) -> Conversation {
    var preferences = Preferences()
    preferences.mode = mode
    let chat = Conversation("sample", Draft(preferences), preferences, FixtureServer(), live: false)
    chat.frame.size = NSSize(width: width, height: height)
    chat.layoutSubtreeIfNeeded()
    return chat
  }

  private var pictureRows: [ChatMessage] {
    let output = (["Running checks", "src/cache.swift:2:5: error: cannot find 'root' in scope"]
      + (1...19).map { "✓ Cache case \($0)" }
      + ["Name    Status", "Cache   failed", "Files   passed"]).joined(separator: "\n")
    let reply = #"""
      The cache check found one error. Here is the setting and the working tree.

      ```bash
      cache="${XDG_CACHE_HOME:-$HOME/.cache}"
      ```

      ```
      $ git status --short
       M src/cache.swift
      A  docs/cache.md
       D old/cache.txt
      ?? notes.txt
      $ git diff --check
      ```
      """#
    return [
      LookFixture.user("prompt", "Check the cache setting and show the working tree."),
      LookFixture.command("check", "swift test --filter CacheTests --parallel --verbose",
        at: 1, run: "checks", output: output, exit: 1, state: .failed),
      ChatMessage(id: "reply", role: .assistant, text: reply, createdAt: LookFixture.start.addingTimeInterval(4), runID: "checks"),
      LookFixture.user("follow", "Run the focused check once more.", at: 398),
      LookFixture.command("running", "swift test --filter CacheTests --parallel --verbose",
        at: 399, run: "repeat", exit: nil, state: .running),
    ]
  }

  private func changes(style: Style, width: CGFloat) -> Surface {
    let path = "src/cache.swift"
    let changes = ChangesInlineDiff(style)
    let patch = """
      @@ -1,3 +1,3 @@
       import Foundation
      -let cache = fallback
      +let cache = root.appending(path: "cache")
       print(cache)
      """
    changes.patches = [path: patch]
    changes.files = [.init(path: path, added: 1, removed: 1)]
    let output = "src/cache.swift:2:13: error: cannot find 'root' in scope"
    changes.diagnostics = CapturedDiagnostic.inChecks([
      LookFixture.command("mark", "swift test", at: 1, run: "checks", output: output, exit: 1, state: .failed),
    ], root: LookFixture.folder)
    changes.options.wrap = true
    let surface = Surface(frame: NSRect(x: 0, y: 0, width: width, height: 164))
    surface.appearance = style.appearance
    surface.paint(style.canvas)
    let step = ActivityRow()
    let height = step.bind(width: width - 24, style: style, title: "Run",
      value: "swift test --filter CacheTests --parallel --verbose", running: true,
      command: true, open: true, step: true, toggle: {})
    surface.put(step, 12, 10, width - 24, height)
    surface.put(changes, 0, height + 14, width, surface.bounds.height - height - 14)
    surface.layoutSubtreeIfNeeded()
    return surface
  }

  private func streamChunks() -> [String] {
    var chunks = ["Cache settings from the sample:\n", "\n", "```bash\n"]
    for line in 1...196 {
      if line.isMultiple(of: 7) {
        chunks += [#"cache="${XDG_CACHE_"#, #"HOME:-$HOME/.cache}"#, "\"\n"]
      } else {
        chunks.append("printf '%s\\n' \"$cache\" # sample \(line)\n")
      }
    }
    chunks.append("```")
    return chunks
  }

  private func bitmap(_ view: NSView) throws -> NSBitmapImageRep {
    let frame = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
    view.cacheDisplay(in: view.bounds, to: frame)
    return frame
  }

  private func save(_ frame: NSBitmapImageRep, to url: URL) throws {
    try #require(frame.representation(using: .png, properties: [:])).write(to: url)
  }

  private func codeView(_ chat: Conversation) -> NSTextView? {
    lookViews(chat.transcript).compactMap { $0 as? NSTextView }
      .first { $0.string.hasPrefix("printf '%s") }
  }

  private func frameColors(_ code: NSTextView?) -> [Int: NSColor] {
    guard let storage = code?.textStorage else { return [:] }
    var colors = [Int: NSColor]()
    storage.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: storage.length)) { value, range, _ in
      guard let color = value as? NSColor else { return }
      for offset in range.location..<NSMaxRange(range) { colors[offset] = color }
    }
    return colors
  }

  private func rasterLines(_ code: NSTextView?, in chat: Conversation, frame: NSBitmapImageRep) -> [Int: Data] {
    guard let code, let storage = code.textStorage, let manager = code.layoutManager,
      let bytes = frame.bitmapData, frame.bitsPerPixel == 32 else { return [:] }
    let scale = CGFloat(frame.pixelsWide) / chat.bounds.width
    let text = storage.string as NSString
    var line = 0
    var patches = [Int: Data]()
    text.enumerateSubstrings(in: NSRange(location: 0, length: text.length), options: [.byLines, .substringNotRequired]) {
      _, range, _, stop in
      line += 1
      if line > 12 { stop.pointee = true; return }
      guard let container = code.textContainer else { return }
      let variable = text.range(of: "$", options: .literal, range: range)
      guard variable.location != NSNotFound else { return }
      let glyph = manager.glyphRange(forCharacterRange: variable, actualCharacterRange: nil)
      let rect = manager.boundingRect(forGlyphRange: glyph, in: container)
      let origin = code.textContainerOrigin
      let local = rect.offsetBy(dx: origin.x, dy: origin.y)
      guard !local.isEmpty, code.visibleRect.contains(local) else { return }
      let visible = code.convert(local, to: chat)
      guard chat.bounds.contains(visible) else { return }
      let top = chat.isFlipped ? visible.minY : chat.bounds.maxY - visible.maxY
      let x = Int((visible.minX * scale).rounded())
      let y = Int((top * scale).rounded())
      let width = Int((visible.width * scale).rounded(.down))
      let height = Int((visible.height * scale).rounded(.down))
      guard width > 0, height > 0, x >= 0, y >= 0,
        x + width <= frame.pixelsWide, y + height <= frame.pixelsHigh else { return }
      var patch = Data()
      for row in y..<(y + height) {
        patch.append(bytes.advanced(by: row * frame.bytesPerRow + x * 4), count: width * 4)
      }
      patches[line] = patch
    }
    return patches
  }

}
