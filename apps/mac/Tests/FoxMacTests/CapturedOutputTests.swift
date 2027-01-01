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

extension CapturedOutputTests {
  @Test func multilineRustErrorLinksTheLocationAndMarksChanges() throws {
    let output = "error[E0308]: mismatched types\n --> src/main.rs:7:12\n  |"
    let style = Style(Preferences(), offscreen: true)
    let value = style.capturedOutput(output, on: style.canvas)
    let location = (value.string as NSString).range(of: "src/main.rs:7:12")
    let link = try #require(value.attribute(.link, at: location.location, effectiveRange: nil) as? URL)
    #expect(TranscriptFileLink(url: link)?.line == 7)
    let run = ChatMessage(id: "build", role: .tool, text: "cargo build", createdAt: .now,
      isCommand: true, state: .failed, detail: .tool(input: "cargo build", output: output, exitCode: 1))
    #expect(CapturedDiagnostic.inChecks([run], root: "/project") == ["src/main.rs": [7: .error]])
  }

  @Test func bareRustSeverityRequiresAnAdjacentRustLocation() throws {
    let style = Style(Preferences(), offscreen: true)
    for (output, severity) in [
      ("error: cannot compile\r\n --> src/main.rs:7:12", CapturedDiagnostic.Severity.error),
      ("warning: unused import\n --> src/main.rs:7:12", .warning),
      ("error: command failed\n\n --> src/main.rs:7:12", nil),
      ("warning: unrelated log\n --> src/main.rs:7:12 is not a location", nil),
    ] {
      let displayed = style.capturedOutput(output, on: style.canvas)
      let location = (displayed.string as NSString).range(of: "src/main.rs:7:12")
      try #require(location.location != NSNotFound)
      let link = displayed.attribute(.link, at: location.location, effectiveRange: nil) as? URL
      #expect((link != nil) == (severity != nil), "\(output)")
      let run = ChatMessage(id: "build", role: .tool, text: "cargo build", createdAt: .now,
        isCommand: true, state: .failed, detail: .tool(input: "cargo build", output: output, exitCode: 1))
      #expect(CapturedDiagnostic.inChecks([run], root: "/project") == (severity.map { ["src/main.rs": [7: $0]] } ?? [:]))
    }

    var scan = CapturedOutputScan()
    #expect(scan.match("error: unrelated log", followedBy: " --> src/main.rs:7:12 in a note") == nil)
    #expect(scan.match("warning: unrelated log") == nil)
    #expect(scan.match(" --> src/main.rs:7:12") == nil)
  }

  @Test func jestFailureBulletsRequireAnActiveFailureReport() {
    var scan = CapturedOutputScan()
    #expect(scan.match("FAIL src/cart.test.ts")?.kind == .jest)
    #expect(scan.match("") == nil)
    #expect(scan.match("  ● computes tax")?.kind == .jest)
    #expect(scan.match("Finished") == nil)
    #expect(scan.match("  ● a regular bullet") == nil)
    #expect(scan.match("PASS src/cart.test.ts")?.kind == .jest)
    #expect(scan.match("") == nil)
    #expect(scan.match("  ● a regular bullet") == nil)
  }

  @Test func capturedStatusAndTableUseQuietRoles() throws {
    let style = Style(Preferences(), offscreen: true)
    for (source, token, body) in [
      (" M src/main.rs\nA  src/lib.rs\n D src/old.rs\n?? notes.txt", "M", "src/main.rs"),
      ("NAME       STATUS\nweb        Ready\nworker     Pending", "NAME", "worker"),
      ("SUCCESS Build finished", "SUCCESS", "Build finished"),
    ] {
      let value = style.capturedOutput(source, on: style.canvas)
      let text = value.string as NSString
      let role = value.attribute(.foregroundColor, at: text.range(of: token).location, effectiveRange: nil) as? NSColor
      let plain = value.attribute(.foregroundColor, at: text.range(of: body).location, effectiveRange: nil) as? NSColor
      #expect(role != plain, "\(token)")
    }
  }
}

extension CapturedOutputTests {
  private struct OutputFixtures: Decodable {
    struct Entry: Decodable {
      struct Sample: Decodable {
        let source: String
        let lines: [Int]
        let link: String?
      }
      let kind: String
      let matches: [Sample]
      let rejects: [String]
    }
    let kinds: [Entry]
  }

  @Test func sharedOutputKindsMatchInOrderAndLeaveUnknownLinesPlain() throws {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let data = try Data(contentsOf: root.appendingPathComponent("docs/captured-output-kinds.json"))
    let fixtures = try JSONDecoder().decode(OutputFixtures.self, from: data)
    #expect(fixtures.kinds.map(\.kind) == CapturedOutputScan.Kind.allCases.map(\.rawValue))
    func matches(_ source: String) -> [CapturedOutputScan.Match?] {
      let lines = source.components(separatedBy: "\n")
      var scan = CapturedOutputScan()
      return lines.indices.map { scan.match(lines[$0], followedBy: $0 + 1 < lines.count ? lines[$0 + 1] : nil) }
    }
    for entry in fixtures.kinds {
      for sample in entry.matches {
        let result = matches(sample.source)
        let expected = result.indices.filter { result[$0]?.kind.rawValue == entry.kind }.map { $0 + 1 }
        #expect(expected == sample.lines, "\(sample.source)")
        if let link = sample.link {
          #expect(result.compactMap { $0?.location }.contains { "\($0.path):\($0.line ?? 0)" == link }, "\(sample.source)")
        }
      }
      for source in entry.rejects {
        #expect(matches(source).allSatisfy { $0 == nil }, "\(source)")
      }
    }
    #expect(matches("ERROR " + String(repeating: "x", count: 3000)).allSatisfy { $0 == nil })
  }
}
