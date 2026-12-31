import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor enum LookFixture {
  final class Window: NSWindow {
    override var backingScaleFactor: CGFloat { 2 }
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
  }

  static let start = Date.now.addingTimeInterval(-400)
  static let folder = "/sample/trail-map"
  static let picture: Data = {
    let size = NSSize(width: 480, height: 300)
    let image = NSImage(size: size, flipped: false) { rect in
      NSColor(rgb: 0xdbe7c9).setFill()
      rect.fill()
      NSColor(rgb: 0x7fb2d6).setFill()
      NSBezierPath(ovalIn: NSRect(x: 260, y: 40, width: 190, height: 120)).fill()
      let trail = NSBezierPath()
      trail.lineWidth = 7
      trail.move(to: NSPoint(x: 30, y: 60))
      trail.curve(to: NSPoint(x: 440, y: 250), controlPoint1: NSPoint(x: 160, y: 280),
        controlPoint2: NSPoint(x: 260, y: 120))
      NSColor(rgb: 0xc2571a).setStroke()
      trail.stroke()
      return true
    }
    guard let data = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: data) else { return Data() }
    return bitmap.representation(using: .png, properties: [:]) ?? Data()
  }()

  static func user(_ id: String, _ text: String, at seconds: Double = 0, run: String? = nil,
    state: RowState = .completed, files: [FoxKit.Attachment] = []) -> ChatMessage {
    ChatMessage(id: id, role: .user, text: text, createdAt: start.addingTimeInterval(seconds), runID: run,
      state: state, attachments: files)
  }

  static func command(_ id: String, _ text: String, at seconds: Double, run: String, output: String = "",
    exit: Int? = 0, state: RowState = .completed, duration: Double = 1) -> ChatMessage {
    ChatMessage(id: id, role: .tool, text: text, createdAt: start.addingTimeInterval(seconds), duration: duration,
      isCommand: true, runID: run, state: state, detail: .tool(input: text, output: output, exitCode: exit))
  }

  static func approval(_ id: String, _ command: String, at seconds: Double, run: String,
    decision: ApprovalDecision? = nil) -> ChatMessage {
    ChatMessage(id: id, role: .question, text: "Run the command?", createdAt: start.addingTimeInterval(seconds),
      requestKind: "command", directory: folder, requestID: id, runID: run,
      state: decision == nil ? .waiting : .completed,
      detail: .approval(prompt: "Run the command?", command: command, choices: [
        .init(decision: .accept, label: "Allow once", warning: nil, scope: nil),
        .init(decision: .acceptForSession, label: "Allow for this chat", warning: nil, scope: nil),
        .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
        .init(decision: .cancel, label: "Cancel", warning: nil, scope: nil),
      ], decision: decision))
  }

  static let quoted = #"/bin/zsh -lc "printf '%s\\n' trail ridge | sort && test "'! -e notes.txt'"#

  static func full() -> [ChatMessage] {
    let run = "distance-run"
    let commentary = ChatMessage(id: "commentary", role: .assistant,
      text: "I will check both argument orders with `node --test` before I change the function.",
      createdAt: start.addingTimeInterval(1), runID: run, assistantPhase: "commentary")
    let edit = ChatMessage(id: "edit", role: .diff, text: "distance.ts", createdAt: start.addingTimeInterval(14),
      additions: 1, deletions: 1, runID: run, detail: .diff(path: folder + "/distance.ts",
        patch: "@@ -1,3 +1,3 @@\n export function distance(a: number, b: number) {\n-  return a - b;\n+  return Math.abs(a - b);\n }"))
    let agent = ChatMessage(id: "agent", role: .tool, text: "Review fixtures", createdAt: start.addingTimeInterval(20),
      duration: 6, runID: run, detail: .tool(input: "Review the fixtures", output: "Both directions are covered.", exitCode: nil),
      activityVerb: "Subagent", activitySubject: "Fixture review", targetChatID: "worker", activityDriver: "codex")
    let answer = ChatMessage(id: "answer", role: .assistant, text: """
      ## Distance fix

      `distance.ts` now uses `Math.abs(a - b)`, so swapping the inputs gives the same distance.

      - The whitespace check and the type check passed.
      - Four runtime assertions passed.

      | Call | Result |
      | --- | ---: |
      | distance(3, 8) | 5 |
      | distance(8, 3) | 5 |

      ```typescript
      export function distance(a: number, b: number) {
        return Math.abs(a - b);
      }
      ```

      ```bash
      pwd
      ls
      git diff --check
      node --test distance.test.ts
      ```
      """, createdAt: start.addingTimeInterval(39), runID: run)
    return [
      user("prompt", "Fix the distance function so the result is never negative.\nThen run the checks and show me the diff.",
        files: [.init(type: .image, id: "route", name: "route-preview.png", mimeType: "image/png", sizeBytes: 2048)]),
      commentary,
      command("c1", "/bin/zsh -lc 'git status --short'", at: 3, run: run),
      command("c2", quoted, at: 5, run: run),
      command("c3", "/bin/zsh -lc 'node --test distance.test.ts'", at: 8, run: run,
        output: "AssertionError: values do not match\n-5 !== 5\n    at distance.test.ts:14", exit: 1, state: .failed),
      edit,
      command("c4", #"/bin/zsh -lc "node --input-type=module -e 'import assert from \"node:assert/strict\"; import { distance } from \"./distance.ts\"; for (const [a, b, d] of [[3, 8, 5], [8, 3, 5], [0, 0, 0]]) assert.equal(distance(a, b), d)'""#,
        at: 16, run: run, duration: 2),
      agent,
      answer,
    ]
  }

  static func running() -> [ChatMessage] {
    let run = "live-run"
    return [
      user("earlier", "Which files hold the route labels?"),
      ChatMessage(id: "earlier-answer", role: .assistant, text: "The labels are in `labels.ts` and `route.ts`.",
        createdAt: start.addingTimeInterval(10), runID: "early-run"),
      user("live", "Create notes.txt and commit it.", at: 100, run: run),
      command("d1", "/bin/zsh -lc pwd", at: 102, run: run, output: folder),
      user("steer", "Use the short label, please.", at: 104, run: run),
      command("d2", "/bin/zsh -lc 'git status --short'", at: 106, run: run),
      approval("ask", #"/bin/zsh -lc "printf '%s\\n' 'Trail notes' > notes.txt && git add notes.txt""#, at: 108, run: run),
    ]
  }

  static func short() -> [ChatMessage] {
    let long = (1...30).map { "Check fixture case \($0) with the short label and the long label." }.joined(separator: "\n")
    let run = "declined-run"
    var stopped = ChatMessage(id: "cut", role: .assistant, text: "The trail starts at the north gate and then",
      createdAt: start.addingTimeInterval(120), runID: "stopped-run")
    stopped.runState = "interrupted"
    stopped.runCompletedAt = start.addingTimeInterval(121)
    return [
      user("two", "Which unit do the labels use?\nKeep the answer short."),
      ChatMessage(id: "two-answer", role: .assistant, text: "Kilometers.", createdAt: start.addingTimeInterval(4), runID: "two-run"),
      user("long", long, at: 20),
      ChatMessage(id: "long-answer", role: .assistant, text: "All 30 cases use the short label.",
        createdAt: start.addingTimeInterval(30), runID: "long-run"),
      user("decline", "Remove the old notes.", at: 40),
      command("e1", "/bin/zsh -lc 'ls notes'", at: 42, run: run),
      approval("e2", "/bin/zsh -lc 'rm -r notes'", at: 44, run: run, decision: .decline),
      command("e3", "/bin/zsh -lc 'rm -r notes'", at: 45, run: run, exit: nil, state: .failed),
      ChatMessage(id: "decline-answer", role: .assistant, text: "The notes stay in place.",
        createdAt: start.addingTimeInterval(50), runID: run),
      user("stop", "Describe the trail.", at: 118),
      stopped,
    ]
  }

  static func queued() -> [ChatMessage] {
    running().dropLast() + [
      user("q1", "Then update the route labels in the legend.", at: 120, run: "q-run-1", state: .queued),
      user("q2", "Add a test for the legend, and write down which label is used where so the next reader finds it quickly without a search through the whole project.", at: 121, run: "q-run-2", state: .queued),
    ]
  }

  static func chats() -> (projects: [Project], chats: [Chat]) {
    func icon(_ color: String, _ text: String) -> JSONValue {
      .object(["kind": .string("monogram"), "color": .string(color), "text": .string(text)])
    }
    let trail = Project(id: "trail", name: "trail-map", path: folder, projectIcon: icon("fuchsia", "TM"))
    let notes = Project(id: "notes", name: "field-notes", path: "/sample/field-notes", projectIcon: icon("blue", "FN"))
    let names: [(String, ChatStatus, String?)] = [
      ("Fix the distance function", .working, nil), ("Approve the map tile update", .needsYou, "git diff --stat"),
      ("Choose the map legend", .needsYou, "Which units?"), ("Repository overview for new readers", .done, nil),
      ("Check offline route tiles", .working, nil), ("Review weekend trails", .idle, nil),
    ]
    let rows = names.enumerated().map { index, entry in
      Chat(id: "look-\(index)", projectID: index.isMultiple(of: 2) ? trail.id : notes.id, title: entry.0,
        status: entry.1, updatedAt: start.addingTimeInterval(Double(-index * 90)),
        model: FoxModel(instanceId: index.isMultiple(of: 2) ? "codex" : "claudeAgent",
          model: index.isMultiple(of: 2) ? "gpt-5.4" : "claude-opus-4-6"),
        pendingSummary: entry.2, unread: entry.1 == .done, pendingRequestKind: entry.2.map { $0.hasSuffix("?") ? "user_input" : "command" })
    }
    return ([notes, trail], rows)
  }

  static func workspace(_ window: NSWindow, _ preferences: Preferences,
    server: any FoxServer = FixtureServer()) throws -> Workspace {
    let app = Application(server: server, live: false, window: window)
    let workspace = app.workspace
    workspace.status.stringValue = ""
    workspace.serverInfo = .init(name: "Sample Mac", version: "2", environmentID: "sample-mac")
    workspace.providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [{"status":"ready","instanceId":"codex","driver":"codex","displayName":"Codex",
        "models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},
       {"status":"ready","instanceId":"claudeAgent","driver":"claudeAgent","displayName":"Claude",
        "models":[{"slug":"claude-opus-4-6","name":"Claude Opus 4.6"}]}]
      """.utf8))
    workspace.apply(preferences)
    let state = chats()
    workspace.update(.init(projects: state.projects, chats: state.chats))
    workspace.open(state.chats[0].id)
    return workspace
  }
}

@MainActor func lookViews(_ view: NSView) -> [NSView] {
  view.subviews + view.subviews.flatMap(lookViews)
}
