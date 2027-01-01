import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite @MainActor struct CodeHighlightTests {
  private let style = Style(Preferences(), offscreen: true)

  private func expect(
    _ token: String, role: String, in value: NSAttributedString
  ) throws {
    let range = (value.string as NSString).range(of: token)
    try #require(range.location != NSNotFound)
    let actual = value.attribute(.foregroundColor, at: range.location, effectiveRange: nil) as? NSColor
    #expect(actual == style.code[role], "\(token) should use \(role)")
  }

  @Test func embeddedLanguagesAndTemplateExpressions() throws {
    let html = style.highlight(
      #"<script>const name = `Hi ${user.name}`; const match = /foo+/g;</script><style>.box { color: red }</style>"#,
      language: "html")
    try expect("const", role: "keyword", in: html)
    try expect("user", role: "variable", in: html)
    try expect("/foo", role: "string.escape", in: html)
    try expect(".box", role: "type", in: html)
    let tsx = style.highlight("const node = <button disabled>{item.name}</button>", language: "tsx")
    try expect("button", role: "tag", in: tsx)
    try expect("disabled", role: "attribute", in: tsx)
  }

  @Test func shellCommandArgumentsAndHereDocuments() throws {
    let shell = style.highlight(
      """
      sudo -u root git -C ./repo status --short | find /tmp -type f
      printf '%s' "Hi $USER" ./src#home # comment
      cat <<EOF
      the --argument is text here
      EOF
      """, language: "bash")
    try expect("sudo", role: "keyword", in: shell)
    try expect("git", role: "function", in: shell)
    try expect("find", role: "function", in: shell)
    try expect("--short", role: "attribute", in: shell)
    try expect("./repo", role: "type", in: shell)
    try expect("$USER", role: "variable", in: shell)
    try expect("src#home", role: "type", in: shell)
    try expect("# comment", role: "comment", in: shell)
    try expect("--argument", role: "string", in: shell)
  }

  @Test func guessesOnlyWhenTheContentIsRecognizable() throws {
    let json = #"{"ready": true}"#
    try expect("true", role: "keyword", in: style.highlight(json, language: ""))
    try expect("true", role: "foreground", in: style.highlight(json, language: "text"))
    let prose = "Build succeeded: three tests passed."
    try expect("three", role: "foreground", in: style.highlight(prose, language: ""))
  }

  @Test func longAndStreamingHighlightTiming() {
    let line = "const result = await fetch(url).then(response => response.json()); // done\n"
    let source = String(repeating: line, count: 2000)
    _ = style.highlight(line, language: "typescript")
    let clock = ContinuousClock()
    let long = clock.measure {
      let value = style.highlight(source, language: "typescript")
      #expect(value.string == source)
    }
    let streaming = clock.measure {
      for count in stride(from: 1, through: 200, by: 4) {
        let value = style.highlight(String(repeating: line, count: count), language: "typescript")
        #expect(value.length == line.utf16.count * count)
      }
    }
    print("CodeHighlight long 150KB: \(long), 50 streaming updates up to 15KB: \(streaming)")
  }
}

extension CodeHighlightTests {
  @Test func shellAssignmentKeepsExpansionColorsInsideQuotes() throws {
    let value = style.highlight(#"cache="${XDG_CACHE_HOME:-$HOME/.cache}" literal='$HOME' escaped="\$HOME""#,
      language: "shell")
    try expect("XDG_CACHE_HOME", role: "variable", in: value)
    try expect("$HOME/.cache", role: "variable", in: value)
    try expect("'$HOME'", role: "string", in: value)
  }

  @Test func anUntypedPromptBlockSeparatesCommandsAndOutput() throws {
    let value = style.highlight("$ git status\nOn branch main\n$ printf '%s' ready\nready", language: "")
    try expect("git", role: "function", in: value)
    try expect("printf", role: "function", in: value)
    try expect("On branch main", role: "foreground", in: value)
    try expect("git", role: "foreground", in: style.highlight("$ git status", language: "text"))
  }
}
