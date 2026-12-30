import Foundation

struct SampleProject {
  var shell = ShellState(projects: [
    Project(id: "trail", name: "Trail Atlas · Sample", path: "/sample/trail-atlas")
  ])
  var history = [ChatID: [ChatMessage]]()

  init() {
    let now = Date()
    func conversation(
      _ title: String, _ prompt: String, _ reply: String,
      _ status: ChatStatus = .done, minutesAgo: Int
    ) -> ChatID {
      let index = shell.chats.count
      let id = "chat-\(index)"
      let date = now.addingTimeInterval(-Double(minutesAgo * 60))
      shell.chats.append(
        Chat(
          id: id, projectID: "trail", title: title, status: status, updatedAt: date,
          model: .init(instanceId: "devReplay", model: "multi-turn")))
      history[id] = [
        .init(id: "prompt", role: .user, text: prompt, createdAt: date),
        .init(id: "reply", role: .assistant, text: reply, createdAt: date),
      ]
      return id
    }
    let zoom = conversation(
      "Pinch to zoom",
      "The trail marker slides away from my fingers when I zoom in. Can we keep it in place?",
      "I changed the camera to scale around the pinch point. The trail marker stays under your fingers.",
      .needsYou, minutesAgo: 2)
    shell.chats[0].pendingSummary = "Run camera tests?"
    history[zoom]?.insert(
      .init(
        id: "read", role: .tool, text: "Read MapCamera.swift",
        createdAt: now,
        detail: .tool(
          input: "MapCamera.swift · lines 41–62",
          output: "func zoom(by scale: CGFloat, at anchor: CGPoint)", exitCode: 0)), at: 1)
    let choices: [ApprovalChoice] = [
      .init(decision: .accept, label: "Allow once", warning: nil, scope: nil),
      .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
    ]
    history[zoom]! += [
      .init(
        id: "patch", role: .diff, text: "MapCamera.swift", createdAt: now,
        detail: .diff(
          path: "Sources/MapCamera.swift",
          patch: """
            @@ -50,3 +50,4 @@
             func zoom(by scale: CGFloat, at anchor: CGPoint) {
            -    center *= scale
            +    let offset = center - anchor
            +    center = anchor + offset * scale
             }
            """)),
      .init(
        id: "check", role: .assistant,
        text:
          "I added a test for a pinch near the edge of the map. Let’s check that zooming back out restores the view.",
        createdAt: now),
      .init(
        id: "test", role: .question, text: "Run camera tests?", createdAt: now,
        requestID: "verify", state: .waiting,
        detail: .approval(
          prompt: "Run the camera tests?", command: "swift test --filter MapCameraTests",
          choices: choices, decision: nil)),
    ]
    let tiles = conversation(
      "Offline map size",
      "How much space would we need to save the entire North Ridge loop for a weekend hike?",
      "At zoom levels 10 through 16, the loop covers **1,284 tiles**. The latest pack averages 32 KB per tile, so the map needs about **41 MB**. Allow another 3 MB for contours and trail labels.", minutesAgo: 14
    )
    history[tiles]! += [
      .init(
        id: "ask", role: .user,
        text: "Can we fit the route in 25 MB without losing the switchbacks?", createdAt: now),
      .init(
        id: "tool", role: .tool, text: "Compare tile coverage", createdAt: now,
        detail: .tool(
          input: "atlas coverage north-ridge --corridor 500", output: "612 tiles · 19.6 MB",
          exitCode: 0)),
      .init(
        id: "result", role: .assistant,
        text: """
          Yes. Keep the overview for the whole valley and use a **500 m corridor** for close detail.

          ```swift
          let overview = region.tiles(zoom: 10...13)
          let detail = route.buffer(meters: 500).tiles(zoom: 14...16)
          let pack = overview.union(detail)
          ```

          That leaves 612 tiles. With labels and contours the pack comes to **22.6 MB**. All eight switchbacks are inside the corridor.
          """, createdAt: now),
    ]
    let contours = conversation(
      "Contour labels", "Keep elevation labels readable on steep slopes.",
      "I spaced the labels 120 points apart and skipped curves tighter than the label width. That leaves room for two labels near the summit.", minutesAgo: 45
    )
    history[contours]! += [
      .init(
        id: "compare", role: .user, text: "How does that change the North Ridge map?", createdAt: now),
      .init(
        id: "counts", role: .assistant,
        text: """
          The new spacing removes **12 overlapping labels**. Every major contour still has a height marker.

          | Section | Before | After |
          | --- | --- | --- |
          | Valley floor | 8 | 8 |
          | Switchbacks | 16 | 7 |
          | Summit | 5 | 2 |

          The biggest change is on the **switchbacks**. You can now follow the trail through all eight turns without a number covering the path.
          """, createdAt: now),
    ]
    _ = conversation(
      "GPX export", "What should we include in the route file?",
      "Save the track, elevation and named waypoints. Leave timestamps out of shared routes so the file doesn’t reveal when someone was on the trail.",
      .idle, minutesAgo: 120)
    _ = conversation(
      "Compass heading", "Why does the needle spin when we cross north?",
      "The animation travels from 359° to 1° the long way around. Use the shortest signed angle between readings.",
      .idle, minutesAgo: 300)
  }

  static let replay = """
    \u{1b}[36mtrail-atlas\u{1b}[0m  main  $ swift test --filter MapCameraTests
    Building for debugging...
    [1/3] Compiling TrailAtlas MapCamera.swift
    [2/3] Compiling TrailAtlasTests MapCameraTests.swift
    [3/3] Linking TrailAtlasPackageTests
    Build complete! (0.84s)

    ◇ Suite MapCameraTests started.
    \u{1b}[32m✔\u{1b}[0m Keeps the trail marker under the pinch point
    \u{1b}[32m✔\u{1b}[0m Preserves the center at unit scale
    \u{1b}[32m✔\u{1b}[0m Restores the viewport after a second pinch
    \u{1b}[32m✔\u{1b}[0m Clamps the camera at the edge of the map
    \u{1b}[32m✔\u{1b}[0m 4 tests passed in 0.03 seconds.

    \u{1b}[36mtrail-atlas\u{1b}[0m  main  $ git diff --stat
     Sources/MapCamera.swift          |  3 \u{1b}[32m++\u{1b}[31m-\u{1b}[0m
     Tests/MapCameraTests.swift       | 12 \u{1b}[32m++++++++++++\u{1b}[0m
     2 files changed, 14 insertions(+), 1 deletion(-)

    \u{1b}[36mtrail-atlas\u{1b}[0m  main  $
    """
}
