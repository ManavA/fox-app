#if !FOX_STORE
  import AppKit
  import Testing

  @testable import FoxKit
  @testable import FoxMac

  @MainActor private func shown(_ text: String, on page: NSView) -> Bool {
    allViews(page).contains { view in
      !view.isHiddenOrHasHiddenAncestor
        && ((view as? NSTextField)?.stringValue.contains(text) == true || (view as? NSButton)?.title == text)
    }
  }

  @MainActor private func settle() async { for _ in 0..<20 { await Task.yield(); try? await Task.sleep(for: .milliseconds(5)) } }

  private func scratch() throws -> URL {
    let folder = FileManager.default.temporaryDirectory.appending(path: "fox-first-" + UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder.resolvingSymlinksInPath()
  }

  @MainActor @Suite(.serialized) struct FirstRunGapsTests {
    private let new = OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 0)

    // MARK: Permissions

    @Test func helpForAMissingFoxShowsOnlyWhileAListWaits() throws {
      let (page, _, _) = try setupPage(.permissions)
      var revealed = 0
      page.revealFox = { revealed += 1 }
      page.showPermissionPreview(system: new)
      #expect(!shown("Show Fox in Finder", on: page))
      page.showPermissionPreview(system: new, waiting: "accessibility")
      #expect(shown("Press + below the list", on: page))
      try pressSetup("Show Fox in Finder", on: page)
      #expect(revealed == 1)
      page.showPermissionPreview(system: new, notes: ["screen-recording": "Not in the list"],
        trouble: .init(otherCopy: "/Applications/Old Fox.app"))
      #expect(shown("/Applications/Old Fox.app", on: page))
      page.showPermissionPreview(system: new, waiting: "accessibility", trouble: .init(managed: true, otherCopy: "/x"))
      #expect(shown("only your administrator can allow Fox", on: page))
      page.showPermissionPreview(system: new, waiting: "notifications")
      #expect(!shown("Show Fox in Finder", on: page))
    }

    @Test func theHelpKnowsTheOtherCopyOnceItIsFound() async throws {
      let (page, _, _) = try setupPage(.permissions)
      let helper = StandInPermissionCard()
      page.permissionHelper = helper
      helper.granted = ["accessibility": "Not in the list"]
      helper.found.otherCopy = "/Applications/Old Fox.app"
      page.checkPermissions()
      await settle()
      #expect(shown("/Applications/Old Fox.app", on: page))
    }

    @Test func theEnrollmentOfAnOrganizationIsRead() {
      #expect(PermissionTrouble.isManaged("Enrolled via DEP: No\nMDM enrollment: Yes (User Approved)"))
      #expect(!PermissionTrouble.isManaged("Enrolled via DEP: No\nMDM enrollment: No"))
      #expect(!PermissionTrouble.isManaged(""))
    }

    @Test func aRefusedRowSaysSoAndLeadsToSystemSettings() async throws {
      let (page, _, _) = try setupPage(.permissions)
      let helper = StandInPermissionCard()
      page.permissionHelper = helper
      page.showPermissionPreview(system: new, notes: ["microphone": "Refused", "notifications": "Refused"])
      #expect(shown("You said no before.", on: page))
      try pressSetup("Open System Settings: Microphone", on: page)
      #expect(helper.requested == ["microphone"])
      page.showPermissionPreview(system: new, notes: ["microphone": "Managed"])
      #expect(shown("An organization manages this Mac. Only your administrator can allow it.", on: page))
      #expect(!allViews(page).contains { $0.accessibilityLabel()?.hasSuffix(": Microphone") == true && !$0.isHiddenOrHasHiddenAncestor })

      var system = EnginePermissions.System()
      system.notifications = { (false, true) }
      system.microphone = { (false, true) }
      system.microphoneManaged = { true }
      var states = await EnginePermissions(helper: nil, system: system).states()
      #expect(states["microphone"] == "Managed" && states["notifications"] == "Refused")
      system.microphoneManaged = { false }
      states = await EnginePermissions(helper: nil, system: system).states()
      #expect(states["microphone"] == "Refused")
    }

    @Test func aTestNotificationGoesOutOnlyOnAPressAndThePersonSaysWhatCame() async throws {
      let (page, _, _) = try setupPage(.permissions)
      var sent = 0, opened = [URL]()
      var works = true
      page.sendNotification = { sent += 1; return works }
      page.openPage = { opened.append($0) }
      page.showPermissionPreview(system: new)
      #expect(!shown("Send a test", on: page))
      page.showPermissionPreview(system: new, granted: ["notifications"])
      #expect(shown("Send a test", on: page) && sent == 0)
      try pressSetup("Send a test", on: page)
      await settle()
      #expect(sent == 1 && shown("Did you see the notification?", on: page))
      try pressSetup("No", on: page)
      #expect(shown("macOS did not show it", on: page))
      try pressSetup("Open System Settings", on: page)
      #expect(opened.count == 1 && opened[0].absoluteString.contains("Notifications-Settings"))
      works = false
      try pressSetup("Try again", on: page)
      await settle()
      #expect(sent == 2 && shown("macOS did not show it", on: page))
      try pressSetup("Open System Settings", on: page)
      works = true
      try pressSetup("Try again", on: page)
      await settle()
      try pressSetup("I saw it", on: page)
      #expect(shown("Notifications work", on: page) && !shown("Send a test", on: page))
    }

    // MARK: The place of the app

    private func bundle(_ folder: URL, _ version: String, id: String = "com.example.fox", mark: String) throws -> URL {
      let app = folder.appending(path: "Fox.app", directoryHint: .isDirectory), contents = app.appending(path: "Contents")
      try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
      try #require(NSDictionary(dictionary: ["CFBundleIdentifier": id, "FoxReleaseVersion": version]) as NSDictionary)
        .write(to: contents.appending(path: "Info.plist"))
      try Data(mark.utf8).write(to: contents.appending(path: "mark"))
      return app
    }

    private func mark(_ app: URL) -> String? { try? String(contentsOf: app.appending(path: "Contents/mark"), encoding: .utf8) }

    @Test func onlyAPlaceThatMacOSForgetsAsksForAMove() {
      func place(_ path: String, writable: Bool = true) -> AppMove.Place {
        AppMove(app: URL(filePath: path), writable: { _ in writable }).place
      }
      #expect(place("/Applications/Fox.app") == .applications)
      #expect(place("/private/var/folders/x/AppTranslocation/1/d/Fox.app") == .temporary)
      #expect(place("/Volumes/Fox/Fox.app", writable: false) == .diskImage)
      #expect(place("/Volumes/Drive/Fox.app") == .elsewhere)
      #expect(place("/Users/sample/Downloads/Fox.app") == .downloads)
      #expect(place("/Users/sample/Desktop/Fox.app") == .elsewhere)
      #expect(!AppMove(app: URL(filePath: "/Users/sample/Desktop/Fox.app")).needed)
    }

    @Test func theMoveChecksTheCopyAndKeepsWhatItReplaces() throws {
      let root = try scratch()
      defer { try? FileManager.default.removeItem(at: root) }
      let from = root.appending(path: "from"), applications = root.appending(path: "Applications"), bin = root.appending(path: "bin")
      for folder in [from, applications, bin] { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
      let app = try bundle(from, "2.1.0", mark: "new")
      var move = AppMove(app: app, applications: applications, running: { _ in false }, verify: { _, _ in },
        trash: { try FileManager.default.moveItem(at: $0, to: bin.appending(path: UUID().uuidString)) })
      func trashed() throws -> [String] { try FileManager.default.contentsOfDirectory(atPath: bin.path) }
      func left() throws -> [String] { try FileManager.default.contentsOfDirectory(atPath: applications.path) }

      #expect(move.other == .none)
      try move.install()
      #expect(mark(move.target) == "new" && mark(app) == "new")
      #expect(try left() == ["Fox.app"] && trashed().isEmpty)

      try FileManager.default.removeItem(at: move.target)
      _ = try bundle(applications, "2.0.0", mark: "old")
      #expect(move.other == .older("2.0.0"))
      move.verify = { _, _ in throw AppMove.Problem.refused }
      #expect(throws: (any Error).self) { try move.install() }
      #expect(mark(move.target) == "old")
      move.verify = { _, _ in }
      let trash = move.trash
      move.trash = { _ in throw AppMove.Problem.refused }
      #expect(throws: (any Error).self) { try move.install() }
      #expect(mark(move.target) == "old")
      #expect(try left() == ["Fox.app"])
      move.trash = trash
      try move.install()
      #expect(mark(move.target) == "new")
      #expect(try trashed().count == 1)

      move.running = { _ in true }
      #expect(move.other == .running("2.1.0") && !move.canMove)
      #expect(throws: (any Error).self) { try move.install() }
      move.running = { _ in false }
      try FileManager.default.removeItem(at: move.target)
      _ = try bundle(applications, "3.0.0", mark: "newer")
      #expect(move.other == .newer("3.0.0") && !move.canMove)
      try FileManager.default.removeItem(at: move.target)
      _ = try bundle(applications, "1.0.0", id: "com.example.other", mark: "other")
      #expect(move.other == .stranger && !move.canMove)
      #expect(throws: (any Error).self) { try move.install() }
      #expect(mark(move.target) == "other")
    }

    @Test func theMoveAsksFirstAndCanBeLeftOut() async throws {
      let root = try scratch()
      defer { try? FileManager.default.removeItem(at: root) }
      let app = try bundle(root, "2.1.0", mark: "new")
      let (page, _, _) = try setupPage(.permissions)
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 640), styleMask: [.titled], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      window.contentView = page
      let applications = root.appending(path: "Applications")
      try FileManager.default.createDirectory(at: applications, withIntermediateDirectories: true)
      let image = URL(filePath: "/Volumes/Fox/Fox.app")
      var moved = [URL]()
      page.restartMoved = { moved.append($0.target) }
      page.appMove = AppMove(app: image, applications: applications, writable: { _ in false }, running: { _ in false }, verify: { _, _ in }, trash: { _ in })
      page.render()
      #expect(shown("Move Fox to Applications first", on: page) && shown("disk image", on: page))
      #expect(!shown("Allow all", on: page))
      #expect(moved.isEmpty && (try? FileManager.default.contentsOfDirectory(atPath: applications.path)) == [])
      // The image of this test does not exist, so the copy fails and nothing is replaced.
      var yes: (() -> Void)?
      page.confirmMove = { yes = $1 }
      try pressSetup("Move to Applications", on: page)
      await settle()
      #expect(!shown("nothing was replaced", on: page) && !shown("Moving Fox…", on: page))
      let confirmed = try #require(yes)
      confirmed()
      for _ in 0..<60 where !shown("nothing was replaced", on: page) { try await Task.sleep(for: .milliseconds(50)) }
      #expect(shown("nothing was replaced", on: page) && moved.isEmpty)
      var fine = try #require(page.appMove)
      fine = AppMove(app: app, applications: applications, running: { _ in false }, verify: { _, _ in }, trash: { _ in })
      page.moveApp(fine)
      for _ in 0..<60 where moved.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
      #expect(moved == [fine.target])
      try pressSetup("Go on without moving", on: page)
      #expect(!shown("Move Fox to Applications first", on: page) && shown("Allow all", on: page))
    }

    // MARK: Agents and the command

    private func agents(_ json: String) throws -> [SetupRow] {
      try JSONDecoder().decode([SetupAgent].self, from: Data(json.utf8)).map(SetupRow.init)
    }

    @Test func anAgentThatIsTooOldIsNotReady() throws {
      let rows = try agents("""
        [{"instanceId":"codex","driver":"codex","displayName":"Codex","installedVersion":"0.1.0","enabled":true,"installed":true,
          "auth":{"status":"authenticated"},"compatibilityAdvisory":{"status":"broken","message":"old"}},
         {"instanceId":"claudeAgent","driver":"claudeAgent","enabled":true,"installed":true,
          "auth":{"status":"authenticated"},"compatibilityAdvisory":{"status":"supported","message":null}}]
        """)
      #expect(rows.map(\.tooOld) == [true, false] && rows.map(\.ready) == [false, true])
      #expect(rows[0].onboardingState == "Version 0.1.0 on this computer is too old.")
    }

    @Test(arguments: [("/bin/zsh", ".zshrc", "export PATH="), ("/opt/homebrew/bin/fish", ".config/fish/config.fish", "fish_add_path --append --path")])
    func theCommandGoesIntoTerminalsOnce(_ shell: String, _ file: String, _ line: String) throws {
      let home = try scratch()
      defer { try? FileManager.default.removeItem(at: home) }
      let node = home.appending(path: "Fox's app/node"), startup = home.appending(path: file)
      try FileManager.default.createDirectory(at: node.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data("#!/bin/sh\necho \"$T3CODE_HOME|$1|$2\"\n".utf8).write(to: node)
      try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: node.path)
      if file == ".zshrc" { try Data("alias a=b".utf8).write(to: startup) }
      let command = ShellCommand(node: node, entry: URL(filePath: "/entry.mjs"), data: home.appending(path: "data"), home: home,
        environment: ["SHELL": shell], system: [])
      let model = AgentSetupModel(server: nil)
      model.command = command
      #expect(command.state == .missing)
      #expect(model.commandOffer == "Use fox-app from any terminal. Adds one line to ~/\(file).")
      model.addCommand()
      #expect(model.commandAdded && model.commandOffer == "Open a new terminal to use fox-app.")
      #expect(command.state == .reachable)
      try command.add()
      let text = try String(contentsOf: startup, encoding: .utf8)
      #expect(text.components(separatedBy: line).count == 2)
      if file == ".zshrc" { #expect(text.hasPrefix("alias a=b\n")) }
      let run = Process(), output = Pipe()
      run.executableURL = home.appending(path: ".local/bin/fox-app")
      run.arguments = ["status"]
      run.environment = ["PATH": "/usr/bin:/bin"]
      run.standardOutput = output
      try run.run()
      run.waitUntilExit()
      #expect(String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self) == home.path + "/data|/entry.mjs|status\n")
    }

    @Test func aCommandOfSomebodyElseStays() throws {
      let home = try scratch()
      defer { try? FileManager.default.removeItem(at: home) }
      let bin = home.appending(path: ".local/bin")
      try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
      try Data("mine".utf8).write(to: bin.appending(path: "fox-app"))
      var command = ShellCommand(node: home, entry: home, data: home, home: home, environment: ["SHELL": "/bin/zsh"], system: [])
      #expect(command.state == .taken)
      try command.add()
      #expect(try String(contentsOf: bin.appending(path: "fox-app"), encoding: .utf8) == "mine")
      #expect(!FileManager.default.fileExists(atPath: home.appending(path: ".zshrc").path))
      command.environment = ["SHELL": "/bin/bash"]
      #expect(command.startup == nil)
      command.system = [bin]
      #expect(command.state == .reachable)
    }

    // MARK: Work, phone and the end

    private func projects(_ titles: [String]) throws -> [AgentImportCandidate] {
      try JSONDecoder().decode([AgentImportCandidate].self, from: JSONSerialization.data(withJSONObject: titles.map {
        ["path": "/sample/" + $0, "title": $0, "sources": ["codex"], "threadCount": 2, "alreadyImported": false] as [String: Any]
      }))
    }

    @Test func oneProjectThatFailsStopsNoOther() async throws {
      let (page, _, _) = try setupPage(.work)
      page.showImportPreview(try projects(["trail", "maple", "river"]))
      var tried = [String]()
      page.bringProject = { project in
        tried.append(project.title)
        if project.title == "trail" { throw FoxClientError.rejected("The folder is gone.") }
        return 2
      }
      try pressSetup("Bring them in", on: page)
      for _ in 0..<60 where !shown("trail: The folder is gone.", on: page) { try await Task.sleep(for: .milliseconds(20)) }
      #expect(tried == ["trail", "maple", "river"])
      #expect(shown("trail: The folder is gone.", on: page))
      #expect(shown("4 chats are in the sidebar now. 1 project did not come in.", on: page))
      page.bringProject = { tried.append($0.title); return 1 }
      try pressSetup("Bring them in", on: page)
      for _ in 0..<60 where tried.count < 4 { try await Task.sleep(for: .milliseconds(20)) }
      await settle()
      #expect(tried.last == "trail" && tried.count == 4)
      #expect(!shown("The folder is gone.", on: page))
    }

    @Test func theSearchLimitAndTheProjectsLeftOutAreSaid() async throws {
      let (page, _, _) = try setupPage(.work)
      page.showImportPreview(try projects(["trail", "maple", "river"]), truncated: true)
      #expect(shown("Search limit reached. Some projects or chats may be missing.", on: page))
      let box = try #require(allViews(page).compactMap { $0 as? ActionButton }.first { $0.accessibilityLabel()?.hasPrefix("maple") == true })
      box.invoke()
      page.bringProject = { _ in 1 }
      page.importWork()
      for _ in 0..<60 where !shown("1 other project was found and not chosen.", on: page) { try await Task.sleep(for: .milliseconds(20)) }
      #expect(shown("2 chats are in the sidebar now. 1 other project was found and not chosen.", on: page))
    }

    @Test func theScanOfTheServerSaysWhetherItStoppedEarly() throws {
      func scan(_ text: String) throws -> AgentImportScan { try JSONDecoder().decode(AgentImportScan.self, from: Data(text.utf8)) }
      #expect(try scan(#"{"candidates":[],"truncated":true}"#).truncated == true)
      #expect(try scan(#"{"candidates":[]}"#).truncated == nil)
    }

    @Test func importingSaysWhyItCannotOpen() throws {
      let app = Application(server: FixtureServer(), live: false)
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 640), styleMask: [.titled], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      var said: GeneralDialog?
      app.workspace.showImport(over: window, refuse: { said = $0 })
      let content = try #require(said?.panel.contentView)
      #expect(shown("This computer is not connected, runs an older Fox, or does not let you add projects.", on: content))
    }

    @Test func thePolicyIsOnTheLastPage() throws {
      let (page, _, _) = try setupPage(.done)
      var opened = [URL]()
      page.openPage = { opened.append($0) }
      try pressSetup("Privacy Policy", on: page)
      #expect(opened == [telemetryGuide])
    }

    @Test func aMacWithoutANetworkSaysSoUntilItHasOne() async throws {
      let suite = PhoneSheetTests()
      var online = false
      let sheet = suite.sheet(PhoneSheetHost(#"{"state":"no-tailscale"}"#), PhoneRoutes(online: { online }, openLocal: {}))
      await sheet.step(0, now: PhoneSheetTests.start)
      sheet.render()
      #expect(suite.texts(sheet).contains { $0.contains("This Mac is on no network") })
      #expect(!suite.texts(sheet).contains { $0.contains("must restart once") })
      online = true
      await sheet.step(1, now: PhoneSheetTests.start)
      #expect(suite.texts(sheet).contains { $0.contains("must restart once") })
    }
  }
#endif
