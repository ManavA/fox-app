import Foundation

struct SampleProject {
  var shell = ShellState(projects: [
    Project(id: "trail", name: "Trail Atlas · Sample", path: "/sample/trail-atlas")
  ])
  var history = [ChatID: [ChatMessage]]()

  static let cameraPatch = """
    @@ -50,3 +50,4 @@
     func zoom(by scale: CGFloat, at anchor: CGPoint) {
    -    center *= scale
    +    let offset = center - anchor
    +    center = anchor + offset * scale
     }
    """
  static let mapPreview = Data(base64Encoded: """
    iVBORw0KGgoAAAANSUhEUgAAAHgAAABQCAIAAABd+SbeAAABeElEQVR42u3YvU3EQBCG4a+XK4GYCk4UQEgpxGSEVxANUAk5
    AcFJBPxIZ3t39puZV3pzjx6t7PHq8fVCAQkCoIEmoIEGGgWggSaggQYaBaCBJqDH9Pn+/DugpxMf5wZ6m/Jua6CBdlXeZw00
    0EADDTTQQOMLNHs00EBz18HtHazcRwNNQAMNNApAA52lu6eHa0BHKDtYqwOxA7daKS+0VivihdzqqRxvrZ7E8dxqrhxmrebE
    YdxK+tcwXHm2teIPnSfxbG7lWmYDlCdZK8syG0Y8iVsO701P5bHWMt+xFhKP5ZbzjmWiPMRazl9/w0KhexIftBbEMdyCOMZa
    Y4k/3l6uwb0B+sjjW4nvhx44RB/xbdDz5uggfhN02DTlxf+FXjVQYfE/oB3GqipuB11Y3BS6qrgvdD1xnc73KfoWzzLwj5Ru
    4qTiSnpA0oknhs4lXgE6hXgpaGfxmtCG4sWhfcS7QC8Xbwe9SrwvdLA40EHiQAeJAx0k/gULhopRiuWAHgAAAABJRU5ErkJg
    gg==
    """, options: .ignoreUnknownCharacters) ?? Data()
  static let report = Data(
    "Sample field report · North Ridge\nPinch near the trail marker. The marker drifts toward the edge of the screen."
      .utf8)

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
    history[zoom]?[0].attachments = [
      .init(
        type: .file, id: "field-report", name: "Sample field report.txt",
        mimeType: "text/plain", sizeBytes: Self.report.count)
    ]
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
          patch: Self.cameraPatch)),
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
      "At zoom levels 10 through 16, the loop covers **1,284 tiles**. The latest pack averages 32 KB per tile, so the map needs about **41 MB**. Allow another 3 MB for contours and trail labels.",
      minutesAgo: 14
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
      "I spaced the labels 120 points apart and skipped curves tighter than the label width. That leaves room for two labels near the summit.",
      minutesAgo: 45
    )
    shell.chats[2].parentID = tiles
    history[contours]! += [
      .init(
        id: "compare", role: .user, text: "How does that change the North Ridge map?",
        createdAt: now),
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
    let export = conversation(
      "GPX export", "What should we include in the route file?",
      "Save the track, elevation and named waypoints. Leave timestamps out of shared routes so the file doesn’t reveal when someone was on the trail.",
      minutesAgo: 120)
    history[export]! += [
      .init(
        id: "waypoints", role: .user, text: "Which stops belong in the North Ridge file?",
        createdAt: now),
      .init(
        id: "route", role: .assistant,
        text: """
          I kept three waypoints so the route is easy to follow offline.

          - **Trailhead** at the north car park
          - **Spring** just before the switchbacks
          - **Summit** at the ridge lookout

          The export is **84 KB**. It includes the full track between stops.
          """, createdAt: now),
    ]
    shell.chats[3].parentID = tiles
    shell.groups = [.init(id: tiles, title: "Offline map size", workerIDs: [contours, export])]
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

extension FixtureServer: ProjectReader {
  package func directory(_ id: String) -> String? { "/sample/trail-atlas" }
  package func asset(_ resource: [String: String]) throws -> Data {
    if resource["_tag"] == "workspace-file" && resource["path"] == "Preview.png" { return SampleProject.mapPreview }
    guard resource["attachmentId"] == "field-report" else { throw FoxClientError.invalidFrame }
    return SampleProject.report
  }
  package func checkout(_ cwd: String) -> Checkout {
    Checkout(
      sourceControlProvider: nil, isRepo: true, hasPrimaryRemote: false, isDefaultRef: true,
      refName: "main",
      workingTree: .init(
        files: [
          .init(path: "Sources/MapCamera.swift", insertions: 2, deletions: 1),
          .init(path: "Tests/MapCameraTests.swift", insertions: 12, deletions: 0),
        ], filesOmitted: false, rootPath: nil), pr: nil)
  }
  package func patch(_ cwd: String, path: String) -> String {
    if path == "Sources/MapCamera.swift" { return SampleProject.cameraPatch }
    return """
      @@ -24,0 +25,12 @@
      +@Test func restoresViewport() {
      +    var camera = MapCamera()
      +    let start = camera.center
      +    let edge = CGPoint(x: 12, y: 24)
      +
      +    camera.zoom(by: 2, at: edge)
      +    #expect(camera.center != start)
      +
      +    camera.zoom(by: 0.5, at: edge)
      +    #expect(camera.center == start)
      +}
      +
      """
  }
  package func indexProject(_ project: String) {}
  package func readiness(_ project: String, _ chat: String) -> Readiness {
    Readiness(
      state: "ready", branch: "main", callers: .init(status: "All updated"),
      radar: .init(status: "No conflicts"), tests: .init(status: "4 passed"),
      notes: .init(status: "Up to date"), next: [])
  }
  package func modules(_ project: String, _ chat: String) -> ModuleMap {
    ModuleMap(
      modules: [
        .init(id: "TrailAtlas", files: 8, symbols: 36),
        .init(id: "MapCamera", files: 2, symbols: 9),
      ], modulesTotal: 2,
      edges: [.init(from: "TrailAtlas", to: "MapCamera", calls: 4, certain: 4)])
  }
  package func decisions(_ project: String, query: String, cursor: Int?, reference: String?)
    -> Decisions
  {
    let entry = Decisions.Entry(
      title: "Keep the pinch point fixed", handle: "zoom",
      body:
        "Scale the offset from the fingers to the map center. Scaling from the origin moves the trail marker away from the hiker’s fingers.",
      author: "Trail Atlas · Sample", at: nil)
    let match =
      query.isEmpty
      || [entry.title, entry.body ?? ""].contains { $0.localizedCaseInsensitiveContains(query) }
    return Decisions(entries: match ? [entry] : [], nextCursor: nil)
  }
}


extension FixtureServer: ProjectFilesReader {
  package func projectEntries(cwd: String, directory: String?, query: String) -> ProjectFileEntries {
    let directories = ["Sources", "Tests"]
    let files = ["Preview.png", "Sources/MapCamera.swift", "Tests/MapCameraTests.swift"]
    let entries: [ProjectFileEntry]
    if !query.isEmpty {
      entries = files.filter { $0.localizedStandardContains(query) }.map {
        .init(path: $0, kind: "file", ignored: nil)
      }
    } else if let directory {
      entries = files.filter { $0.hasPrefix(directory + "/") }.map {
        .init(path: $0, kind: "file", ignored: nil)
      }
    } else {
      entries = directories.map { .init(path: $0, kind: "directory", ignored: nil) }
        + [.init(path: "Preview.png", kind: "file", ignored: nil)]
    }
    return .init(entries: entries, truncated: false)
  }

  package func projectFile(_ path: String, chat: String) -> (text: String, truncated: Bool) {
    ("""
    import CoreGraphics

    struct MapCamera {
      var center: CGPoint

      mutating func zoom(by scale: CGFloat, at anchor: CGPoint) {
        let offset = center - anchor
        center = anchor + offset * scale
      }
    }
    """, false)
  }

  package func openProjectFile(cwd: String, path: String, line: Int?, editor: String) throws {
    throw FoxClientError.rejected("The sample project has no editor.")
  }
}


extension FixtureServer: ServerFolderReader {
  package func browseFolders(_ path: String) -> ServerFolders {
    switch path {
    case "~", "~/", "/sample/":
      return .init(parentPath: "/sample",
        entries: [.init(name: "trail-atlas", fullPath: "/sample/trail-atlas")])
    case "/sample/trail-atlas/":
      return .init(parentPath: "/sample/trail-atlas",
        entries: [.init(name: "Sources", fullPath: "/sample/trail-atlas/Sources")])
    default:
      return .init(parentPath: "/sample", entries: [])
    }
  }
}
