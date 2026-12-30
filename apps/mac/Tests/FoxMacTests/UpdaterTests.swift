#if !FOX_STORE
  import AppKit
  import CryptoKit
  import Darwin
  import FoxKit
  import Foundation
  import Testing

  @testable import FoxMac

  @Suite(.serialized)
  struct UpdaterTests {
    @Test func versions() throws {
      let nine = try #require(FoxVersion("2.0.0-beta.9"))
      let ten = try #require(FoxVersion("2.0.0-beta.10"))
      let stable = try #require(FoxVersion("2.0.0"))
      #expect(nine < ten)
      #expect(ten < stable)
      #expect(stable < (try #require(FoxVersion("2.1.0-beta.1"))))
      #expect(FoxVersion("02.0.0") == nil)
      #expect(FoxVersion("2.0.0-beta.01") == nil)
    }

    private static let version = "2.0.0-beta.10"
    private static let archive = "Fox-\(version)-arm64.zip"

    private func run(_ path: String, _ args: [String], in folder: URL) throws {
      let process = Process()
      process.executableURL = URL(filePath: path)
      process.arguments = args
      process.environment = [
        "HOME": folder.path, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "TMPDIR": folder.path,
      ]
      process.standardOutput = FileHandle.nullDevice
      process.standardError = FileHandle.standardError
      try process.run()
      process.waitUntilExit()
      try #require(process.terminationStatus == 0)
    }

    private func fixture(
      _ root: URL, version: String, signingID: String = "com.foxapp.desktop",
      starts: Bool = true
    ) throws -> URL {
      let app = root.appending(path: "Fox.app", directoryHint: .isDirectory)
      let contents = app.appending(path: "Contents")
      let binaries = contents.appending(path: "MacOS")
      try FileManager.default.createDirectory(at: binaries, withIntermediateDirectories: true)
      let executable = binaries.appending(path: "FoxMac")
      let source = root.appending(path: "launch.c")
      try Data(
        """
        #include <stdio.h>
        int main(int argc, char **argv) {
          if (argc != 3 || \(starts ? 0 : 1)) return 1;
          FILE *started = fopen(argv[2], "w");
          if (!started) return 1;
          fclose(started);
          return 0;
        }
        """.utf8
      ).write(to: source)
      try run("/usr/bin/clang", [source.path, "-o", executable.path], in: root)
      let plist: [String: Any] = [
        "CFBundleIdentifier": "com.foxapp.desktop", "CFBundleExecutable": "FoxMac",
        "CFBundleName": "Fox",
        "CFBundlePackageType": "APPL", "FoxReleaseVersion": version,
        "CFBundleVersion": version.components(separatedBy: "-")[0],
      ]
      try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
        .write(to: contents.appending(path: "Info.plist"))
      try run(
        "/usr/bin/codesign",
        [
          "--force", "--sign", "-", "--identifier", signingID, "-r",
          "=designated => identifier \"\(signingID)\"", app.path,
        ], in: root)
      return app
    }

    private func directory() throws -> URL {
      let url = FileManager.default.temporaryDirectory.appending(
        path: "fox-update-test-" + UUID().uuidString,
        directoryHint: .isDirectory
      ).resolvingSymlinksInPath()
      try FileManager.default.createDirectory(
        at: url, withIntermediateDirectories: false,
        attributes: [.posixPermissions: 0o700])
      return url
    }

    private enum Case: String, CaseIterable {
      case good, hash, size, signature, older, interrupted, space, protected, rollback
    }

    @Test func feedAndSwap() async throws {
      let root = try directory()
      defer { try? FileManager.default.removeItem(at: root) }
      let old = try fixture(root.appending(path: "installed"), version: "2.0.0-beta.9")
      let trust = UpdateTrust(running: old, requireNotarization: false)
      #expect(!UpdateTrust(running: old).isDeveloperID())
      let good = try fixture(root.appending(path: "good"), version: Self.version)
      let wrong = try fixture(
        root.appending(path: "wrong"), version: Self.version, signingID: "com.foxapp.other")
      let broken = try fixture(root.appending(path: "broken"), version: Self.version, starts: false)
      let zip = root.appending(path: Self.archive)
      let feed = root.appending(path: "beta-mac.yml")
      let offset = root.appending(path: "range")
      let server = try FeedServer(root: root)
      defer { server.close() }
      let source = UpdateSource(local: server.base)
      let current = try #require(FoxVersion("2.0.0-beta.9"))

      for scenario in Case.allCases {
        // The installed app is restored to beta.9 between each isolated transaction.
        let app = scenario == .signature ? wrong : scenario == .rollback ? broken : good
        if FileManager.default.fileExists(atPath: zip.path) {
          try FileManager.default.removeItem(at: zip)
        }
        try run(
          "/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app.path, zip.path],
          in: root)
        let bytes = try Data(contentsOf: zip)
        let hash =
          scenario == .hash ? Data(repeating: 0, count: 64) : Data(SHA512.hash(data: bytes))
        let version = scenario == .older ? "2.0.0-beta.8" : Self.version
        let manifest = """
          version: '\(version)'
          files:
            - url: Fox-\(version)-arm64.zip
              sha512: \(hash.base64EncodedString())
              size: \(bytes.count + (scenario == .size ? 1 : 0))
          """
        try manifest.write(to: feed, atomically: true, encoding: .utf8)
        if scenario == .older {
          #expect(try await source.latest(.beta, after: current) == nil)
          continue
        }
        if scenario == .interrupted {
          try Data().write(to: root.appending(path: "interrupt"))
        }
        let (asset, url) = try #require(try await source.latest(.beta, after: current))
        let errors: [Case: UpdateError] = [
          .hash: .hash, .size: .size, .signature: .signature, .space: .space,
        ]
        if let expected = errors[scenario] {
          await #expect(throws: expected) {
            try await UpdateStage.prepare(
              source: source, asset: asset, url: url, trust: trust,
              at: root, available: { _ in scenario == .space ? 0 : Int64.max })
          }
          continue
        }
        let stage = try await UpdateStage.prepare(
          source: source, asset: asset, url: url, trust: trust,
          at: root, available: { _ in Int64.max })
        defer { try? FileManager.default.removeItem(at: stage.directory) }
        if scenario == .interrupted {
          let offset = try Int(String(contentsOf: offset, encoding: .utf8))
          #expect((offset ?? 0) > 0)
          continue
        }
        if scenario == .protected {
          let installedDirectory = old.deletingLastPathComponent()
          try FileManager.default.setAttributes(
            [.posixPermissions: 0o500], ofItemAtPath: installedDirectory.path)
          defer {
            try? FileManager.default.setAttributes(
              [.posixPermissions: 0o700], ofItemAtPath: installedDirectory.path)
          }
          #expect(throws: UpdateError.folder) {
            try UpdateSwap.prepare(stage, target: old, trust: trust)
          }
          continue
        }
        let install =
          scenario == .good
          ? try fixture(root.appending(path: "successful install"), version: current.text) : old
        let swap = try UpdateSwap.prepare(stage, target: install, trust: trust)
        func launch(_ marker: URL) throws -> Bool {
          #expect(releaseVersion(at: install) == Self.version)
          #expect(releaseVersion(at: swap.candidate) == current.text)
          return try swap.launchTrial(marker, timeout: 3)
        }
        if scenario == .rollback {
          #expect(throws: UpdateError.rollback) { try swap.run(launch: launch) }
          #expect(releaseVersion(at: old) == current.text)
        } else {
          try swap.run(launch: launch)
          #expect(releaseVersion(at: install) == Self.version)
        }
        #expect(!FileManager.default.fileExists(atPath: swap.candidate.path))
      }
    }

    private func releaseVersion(at app: URL) -> String? {
      guard let data = try? Data(contentsOf: app.appending(path: "Contents/Info.plist")),
        let info = try? PropertyListSerialization.propertyList(from: data, format: nil)
          as? [String: Any]
      else { return nil }
      return info["FoxReleaseVersion"] as? String
    }

    @Test func desktopProfile() throws {
      let root = try directory()
      defer { try? FileManager.default.removeItem(at: root) }
      let state = root.appending(path: "profile/userdata")
      try FileManager.default.createDirectory(at: state, withIntermediateDirectories: true)
      try Data(
        """
        {"localEnvironmentEnabled":false,"automaticUpdates":false,"betaUpdates":true,
         "mainWindowBounds":{"x":12,"y":60,"width":800,"height":560}}
        """.utf8
      ).write(to: state.appending(path: "desktop-settings.json"))
      let env = ["HOME": root.path, "T3CODE_HOME": "~/profile"]
      let settings = try #require(DesktopHandoff.loadSettings(env))
      let handoff = DesktopHandoff(
        settings: settings,
        storage: [
          "t3code:theme-appearance-mode": "dark",
          "t3code:composer-draft-image:v1:one": "data:image/png;base64,AQID",
          "t3code:client-settings:v1": "{\"sendShortcut\":\"mod-enter\"}",
          "t3code:composer-drafts:v1": """
          {"state":{"draftsByThreadKey":{"local:abc":{"prompt":"Keep this draft","attachments":[{"name":"sample.png","dataUrl":"t3code:composer-draft-image:v1:one"}]},
          "other:abc":{"prompt":"Other computer"},"unsent":{"prompt":"New unsent draft"}},
          "draftThreadsByThreadKey":{"unsent":{"environmentId":"local"}}}}
          """,
        ])
      #expect(settings.localEnvironmentEnabled == false)
      #expect(settings.automaticUpdates == false)
      #expect(settings.betaUpdates == true)
      let display = CGRect(x: 0, y: 0, width: 1200, height: 900)
      #expect(
        settings.mainWindowBounds?.frame(in: display, visible: display)
          == CGRect(x: 12, y: 280, width: 800, height: 560))
      #expect(handoff.preferences(Preferences()).mode == .dark)
      #expect(!handoff.preferences(Preferences()).sendReturn)
      #expect(handoff.drafts(for: "local").threads["abc"]?.text == "Keep this draft")
      #expect(handoff.drafts(for: "other").threads["abc"]?.text == "Other computer")
      #expect(handoff.drafts(for: "local").threads["abc"]?.files.first?.bytes == Data([1, 2, 3]))
      #expect(handoff.drafts(for: "local").unsent.first?.text == "New unsent draft")
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_UPDATE_PICTURES"] != nil))
    @MainActor func updatePictures() async throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let directory = URL(
        filePath: try #require(ProcessInfo.processInfo.environment["FOX_UPDATE_PICTURES"]))
      let fixture = FixtureServer(sample: true)
      var preferences = Preferences()
      preferences.mode = .light
      let workspace = Workspace(fixture, preferences, Tabs(), live: false)
      var shell = fixture.shell().makeAsyncIterator()
      workspace.update(try #require(try await shell.next()))
      let updater = Updater(
        current: try #require(FoxVersion(Self.version)),
        trust: UpdateTrust(running: directory), root: directory)
      workspace.updater = updater
      workspace.readyUpdate = true
      let settings = Settings(workspace)
      settings.select(.about)
      for (name, view, frame) in [
        ("updates-about", settings as NSView, settings.idealSize),
        ("updates-sidebar", workspace as NSView, NSSize(width: 950, height: 640)),
      ] {
        let window = NSWindow(
          contentRect: NSRect(origin: .zero, size: frame), styleMask: .borderless,
          backing: .buffered, defer: true)
        window.contentView = view
        view.layoutSubtreeIfNeeded()
        let image = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: image)
        let data = try #require(image.representation(using: .png, properties: [:]))
        try data.write(to: directory.appending(path: name + ".png"))
      }
    }
  }

  private struct FeedServer {
    let base: URL
    let process: Process
    let input: Pipe

    init(root: URL) throws {
      // Closing stdin shuts down this test's server. It binds no external interface.
      let script = #"""
        import http.server, pathlib, socket, sys, threading
        root = pathlib.Path(sys.argv[1])
        class Feed(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                file = root / self.path.lstrip("/")
                if file.parent != root or not file.is_file():
                    self.send_error(404)
                    return
                data = file.read_bytes()
                start = self.headers.get("Range")
                if start:
                    start = int(start.removeprefix("bytes=").removesuffix("-"))
                    (root / "range").write_text(str(start))
                    self.send_response(206)
                    self.send_header("Content-Range", f"bytes {start}-{len(data)-1}/{len(data)}")
                else:
                    self.send_response(200)
                    start = 0
                self.send_header("Content-Length", str(len(data) - start))
                self.end_headers()
                if file.suffix == ".zip" and (root / "interrupt").exists():
                    (root / "interrupt").unlink()
                    self.wfile.write(data[:len(data)//2])
                    self.wfile.flush()
                    self.connection.shutdown(socket.SHUT_WR)
                else:
                    self.wfile.write(data[start:])
            def log_message(self, *_): pass
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Feed) as server:
            print(server.server_address[1], flush=True)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            sys.stdin.read()
        """#
      process = Process()
      process.executableURL = URL(filePath: "/usr/bin/python3")
      process.arguments = ["-I", "-c", script, root.path]
      process.environment = ["HOME": root.path, "PATH": "/usr/bin:/bin", "TMPDIR": root.path]
      input = Pipe()
      process.standardInput = input
      let output = Pipe()
      process.standardOutput = output
      try process.run()
      do {
        var port = Data()
        while let byte = try output.fileHandleForReading.read(upToCount: 1), !byte.isEmpty,
          byte != Data([10])
        {
          port.append(byte)
        }
        let number = try #require(Int(String(decoding: port, as: UTF8.self)))
        base = try #require(URL(string: "http://127.0.0.1:\(number)"))
      } catch {
        try? input.fileHandleForWriting.close()
        throw error
      }
    }

    func close() {
      try? input.fileHandleForWriting.close()
      process.waitUntilExit()
    }
  }
#endif
