import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor struct CapturedOutputTests {
  @Test func compilerOutputLinksToItsSourceLine() throws {
    let style = Style(Preferences(), offscreen: true)
    let source = "src/price.ts:12:7: error: Type mismatch\nsrc/cart.ts:4:2: warning: unused"
    let message = ChatMessage(id: "check", role: .tool, text: source, createdAt: .now)
    let result = style.rich(message)
    let link = try #require(result.attribute(.link, at: 0, effectiveRange: nil) as? URL)
    let location = try #require(TranscriptFileLink(url: link))
    #expect(location.path == "src/price.ts")
    #expect(location.line == 12)
    #expect(result.string == source)
    let text = result.string as NSString
    let error = text.range(of: "error:").location
    let warning = text.range(of: "warning:").location
    #expect(result.attribute(.foregroundColor, at: error, effectiveRange: nil) as? NSColor
      != result.attribute(.foregroundColor, at: warning, effectiveRange: nil) as? NSColor)
  }
}

extension CapturedOutputTests {
  @Test func diffColoursContinueThroughMultilineComments() throws {
    let style = Style(Preferences(), offscreen: true)
    let patch = """
      @@ -1,3 +1,3 @@
       /* Price
      -before tax */
      +after tax */
       let rate = 1.08
      """
    let rows = DiffFileRows(path: "price.ts", key: .init(patch: patch, hidesWhitespace: false,
      split: false, gaps: false, opened: [], source: -1), source: nil)
    let opening = rows.text(0, old: false, style: style, wraps: false)
    let ending = rows.text(2, old: false, style: style, wraps: false)
    let declaration = rows.text(3, old: false, style: style, wraps: false)
    func colour(_ text: NSAttributedString) -> NSColor? {
      text.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor
    }
    #expect(colour(opening) == colour(ending))
    #expect(colour(opening) != colour(declaration))
  }
}

extension CapturedOutputTests {
  @Test func aShorterFenceStaysInsideMarkdownCode() throws {
    let source = "````markdown\n## Setup\n```sh\nnpm test\n```\n````"
    let blocks = Block.split(source)
    #expect(blocks.count == 1)
    guard case .code(let language, let body) = try #require(blocks.first) else {
      Issue.record("The Markdown sample should be one code block.")
      return
    }
    #expect(language == "markdown")
    #expect(body == "## Setup\n```sh\nnpm test\n```")
  }
}

extension CapturedOutputTests {
  @Test func checkMarksStayInTheProjectAndALaterRunCanClearThem() {
    func check(_ id: String, command: String, output: String, exit: Int, directory: String = "/project") -> ChatMessage {
      var row = ChatMessage(id: id, role: .tool, text: command, createdAt: .now,
        isCommand: true, state: exit == 0 ? .completed : .failed,
        detail: .tool(input: command, output: output, exitCode: exit))
      row.directory = directory
      return row
    }
    let compile = check("build", command: "swift build", output: """
      price.swift:12:7: error: type mismatch
      ../../outside.swift:1:1: error: outside project
      """, exit: 1, directory: "/project/src")
    let lint = check("existing-check", command: "check source", output: "cart.swift:3:5: warning: unused",
      exit: 0, directory: "/project/src")
    let clean = check("rebuild", command: "swift build", output: "", exit: 0, directory: "/project/src")
    let first = CapturedDiagnostic.inChecks([compile, lint], root: "/project")
    #expect(first == ["src/price.swift": [12: .error], "src/cart.swift": [3: .warning]])
    #expect(CapturedDiagnostic.inChecks([compile, lint, clean], root: "/project")
      == ["src/cart.swift": [3: .warning]])
  }

  @Test func colouredCompilerOutputKeepsItsLink() throws {
    let style = Style(Preferences(), offscreen: true)
    let output = "\u{1B}[31msrc/price.ts:12:7: error: Type mismatch\u{1B}[0m"
    let value = style.capturedOutput(output, on: style.canvas)
    #expect(value.string == "src/price.ts:12:7: error: Type mismatch")
    let link = try #require(value.attribute(.link, at: 0, effectiveRange: nil) as? URL)
    #expect(TranscriptFileLink(url: link)?.line == 12)
  }
}

extension CapturedOutputTests {
  @Test func aRelativeCompilerLocationUsesTheCheckDirectory() throws {
    let style = Style(Preferences(), offscreen: true)
    let result = style.capturedOutput("price.ts:12:7: error: Type mismatch",
      on: style.canvas, directory: "/example/src")
    let link = try #require(result.attribute(.link, at: 0, effectiveRange: nil) as? URL)
    #expect(TranscriptFileLink(url: link)?.path == "/example/src/price.ts")
  }
}

extension CapturedOutputTests {
  @Test(arguments: [Mode.light, .dark])
  func capturedDiagnosticTextStaysReadable(_ mode: Mode) throws {
    for look in Look.allCases {
      for accessibleDiff in [false, true] {
        var preferences = Preferences()
        preferences.look = look
        preferences.mode = mode
        if accessibleDiff { preferences.diffColors = .blueOrange }
        let style = Style(preferences, offscreen: true)
        let surface = style.softFill.laid(over: style.canvas)
        let value = style.capturedOutput(
          "src/price.ts:12:7: error: Type mismatch\nsrc/cart.ts:4:2: warning: unused", on: surface)
        for word in ["src/price.ts", "error", "warning", "Type mismatch"] {
          let range = (value.string as NSString).range(of: word)
          let ink = try #require(value.attribute(.foregroundColor, at: range.location,
            effectiveRange: nil) as? NSColor)
          #expect(ink.contrast(with: surface) >= 4.5, "\(look.label): \(word)")
        }
      }
    }
  }
}
