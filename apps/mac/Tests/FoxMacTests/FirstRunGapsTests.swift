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
        trouble: .init(otherCopies: ["/Applications/Old Fox.app", "/Applications/Fox 2.app"]))
      #expect(shown("/Applications/Old Fox.app", on: page) && shown("/Applications/Fox 2.app", on: page))
      page.showPermissionPreview(system: new, waiting: "accessibility", trouble: .init(managed: true, otherCopies: ["/x"]))
      #expect(shown("only your administrator can allow Fox", on: page))
      page.showPermissionPreview(system: new, waiting: "notifications")
      #expect(!shown("Show Fox in Finder", on: page))
    }

    @Test func theHelpKnowsTheOtherCopyOnceItIsFound() async throws {
      let (page, _, _) = try setupPage(.permissions)
      let helper = StandInPermissionCard()
      page.permissionHelper = helper
      helper.granted = ["accessibility": "Not in the list"]
      helper.found.otherCopies = ["/Applications/Old Fox.app"]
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

    private func bundle(_ folder: URL, _ version: String, id: String = "com.example.fox", name: String = "Fox", mark: String) throws -> URL {
      let app = folder.appending(path: name + ".app", directoryHint: .isDirectory), contents = app.appending(path: "Contents")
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

    /// A source folder, an Applications folder and a Trash of its own. Nothing here is the real one.
    private func stand(_ version: String = "2.1.0", name: String = "Fox") throws -> (root: URL, move: AppMove, bin: URL) {
      let root = try scratch()
      let from = root.appending(path: "from"), applications = root.appending(path: "Applications"), bin = root.appending(path: "bin")
      for folder in [from, applications, bin] { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
      let app = try bundle(from, version, name: name, mark: "new")
      return (root, AppMove(app: app, applications: applications, running: { _ in false }, busy: { _ in false }, verify: { _ in },
        trash: { try FileManager.default.moveItem(at: $0, to: bin.appending(path: UUID().uuidString)) }), bin)
    }

    private func names(_ folder: URL) throws -> [String] { try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted() }

    @Test func theMoveChecksTheCopyAndKeepsWhatItReplaces() throws {
      var (root, move, bin) = try stand()
      defer { try? FileManager.default.removeItem(at: root) }
      #expect(move.other == .none)
      try move.prepare().finish()
      #expect(mark(move.target) == "new" && mark(move.app) == "new")
      #expect(try names(move.applications) == ["Fox.app"] && names(bin).isEmpty)

      try FileManager.default.removeItem(at: move.target)
      _ = try bundle(move.applications, "2.0.0", mark: "old")
      #expect(move.other == .older("2.0.0"))
      move.verify = { _ in throw AppMove.Problem.refused }
      #expect(throws: (any Error).self) { try move.prepare().finish() }
      #expect(mark(move.target) == "old")
      move.verify = { _ in }
      let trash = move.trash
      move.trash = { _ in throw AppMove.Problem.refused }
      #expect(throws: (any Error).self) { try move.prepare().finish() }
      #expect(mark(move.target) == "old")
      #expect(try names(move.applications) == ["Fox.app"])
      move.trash = trash
      try move.prepare().finish()
      #expect(mark(move.target) == "new")
      #expect(try names(bin).count == 1)
    }

    @Test func theMoveLeavesEveryFoxAloneThatRunsOrIsNewer() throws {
      var (root, move, _) = try stand()
      defer { try? FileManager.default.removeItem(at: root) }
      let old = try bundle(move.applications, "2.0.0", mark: "old")
      move.running = { _ in true }
      #expect(move.other == .running("2.0.0") && !move.canMove)
      move.running = { _ in false }
      move.busy = { $0.lastPathComponent == "Fox.app" }
      #expect(move.other == .working("2.0.0") && !move.canMove)
      #expect(move.outcome.contains("background"))
      #expect(throws: (any Error).self) { try move.prepare().finish() }
      #expect(mark(old) == "old")
      move.busy = { _ in false }
      try FileManager.default.removeItem(at: old)
      _ = try bundle(move.applications, "3.0.0", mark: "newer")
      #expect(move.other == .newer("3.0.0") && !move.canMove)
      try FileManager.default.removeItem(at: old)
      _ = try bundle(move.applications, "1.0.0", id: "com.example.other", mark: "other")
      #expect(move.other == .stranger && !move.canMove)
      #expect(throws: (any Error).self) { try move.prepare().finish() }
      #expect(mark(old) == "other")
    }

    @Test func aFoxUnderAnotherNameIsTheOtherFox() throws {
      let (root, move, bin) = try stand(name: "Fox 2")
      defer { try? FileManager.default.removeItem(at: root) }
      let old = try bundle(move.applications, "3.0.0", mark: "old")
      #expect(move.other == .newer("3.0.0") && !move.canMove)
      try FileManager.default.removeItem(at: old)
      _ = try bundle(move.applications, "2.0.0", mark: "old")
      #expect(move.other == .older("2.0.0") && move.target.lastPathComponent == "Fox.app")
      try move.prepare().finish()
      #expect(mark(old) == "new")
      #expect(try names(move.applications) == ["Fox.app"] && names(bin).count == 1)
      _ = try bundle(move.applications, "2.0.0", name: "Old Fox", mark: "old")
      #expect(move.other == .several && !move.canMove && !move.outcome.isEmpty)
    }

    /// Between the press and the swap the person may open the old Fox, or the copy may change.
    @Test func everythingIsCheckedAgainRightBeforeTheSwap() throws {
      var (root, move, bin) = try stand()
      defer { try? FileManager.default.removeItem(at: root) }
      let old = try bundle(move.applications, "2.0.0", mark: "old"), flag = root.appending(path: "flag")
      move.verify = { _ in if FileManager.default.fileExists(atPath: flag.path) { throw AppMove.Problem.refused } }
      let changed = try move.prepare()
      #expect(mark(old) == "old")
      try Data().write(to: flag)
      #expect(throws: (any Error).self) { try changed.finish() }
      #expect(mark(old) == "old")
      move.verify = { _ in }
      move.busy = { _ in FileManager.default.fileExists(atPath: flag.path) }
      try FileManager.default.removeItem(at: flag)
      let opened = try move.prepare()
      try Data().write(to: flag)
      #expect(throws: (any Error).self) { try opened.finish() }
      try FileManager.default.removeItem(at: flag)
      let left = try move.prepare()
      left.discard()
      #expect(mark(old) == "old")
      #expect(try names(move.applications) == ["Fox.app"] && names(bin).isEmpty)
    }

    @Test func aProcessInsideAnAppCounts() throws {
      let own = URL(filePath: try #require(CommandLine.arguments.first)).resolvingSymlinksInPath().deletingLastPathComponent()
      let folder = try scratch()
      defer { try? FileManager.default.removeItem(at: folder) }
      #expect(AppMove.runs(own) && !AppMove.runs(folder))
    }

    /// The path names nothing, so the signer can only come from this process.
    @Test func theSignerIsTheOneOfTheRunningProcess() throws {
      let folder = try scratch()
      defer { try? FileManager.default.removeItem(at: folder) }
      let own = try #require(Bundle.main.executableURL), copy = folder.appending(path: own.lastPathComponent)
      try FileManager.default.copyItem(at: own, to: copy)
      let trust = UpdateTrust(running: folder.appending(path: "none.app"), requireNotarization: false, live: true)
      try trust.verify(copy)
      #expect(throws: (any Error).self) { try trust.verify(URL(filePath: "/bin/ls")) }
    }

    @Test func aMoveThatWasCutOffIsPutInTheTrash() throws {
      let (root, move, bin) = try stand()
      defer { try? FileManager.default.removeItem(at: root) }
      let cut = move.applications.appending(path: ".fox-move-" + UUID().uuidString)
      _ = try bundle(cut, "2.0.0", mark: "old")
      AppMove.tidy(move.applications, trash: move.trash)
      #expect(try names(move.applications).count == 1 && names(bin).isEmpty)
      let later = Date.now.addingTimeInterval(7200)
      AppMove.tidy(move.applications, now: later) { _ in throw AppMove.Problem.refused }
      #expect(try names(move.applications).count == 1)
      AppMove.tidy(move.applications, now: later, trash: move.trash)
      #expect(try names(move.applications).isEmpty && names(bin).count == 1)
    }

    @Test func anOldFoxThatCannotReachTheTrashIsNeverDeleted() throws {
      var (root, move, _) = try stand()
      defer { try? FileManager.default.removeItem(at: root) }
      let old = try bundle(move.applications, "2.0.0", mark: "old")
      // The Trash refuses, and the new copy is gone when Fox wants to swap back.
      move.trash = { _ in
        try FileManager.default.removeItem(at: old)
        throw AppMove.Problem.refused
      }
      _ = try? move.prepare().finish()
      let kept = try #require(try names(move.applications).first { $0.hasPrefix(".fox-move-") })
      #expect(mark(move.applications.appending(path: kept + "/Fox.app")) == "old")
    }

    @Test func theDownloadGoesToTheTrashOnlyFromTheStartedCopy() throws {
      let (root, move, bin) = try stand()
      defer { try? FileManager.default.removeItem(at: root) }
      try move.prepare().finish()
      #expect(mark(move.app) == "new")
      func clear(_ arguments: [String], place: AppMove.Place = .downloads, busy: Bool = false) {
        AppMove.clearSource(arguments, bundle: move.target, applications: move.applications, place: { _ in place }, busy: { _ in busy }, trash: move.trash)
      }
      let arguments = ["Fox", "--fox-moved-from", move.app.path]
      clear(["Fox"])
      clear(arguments, place: .elsewhere)
      clear(arguments, busy: true)
      clear(["Fox", "--fox-moved-from", root.path])
      #expect(mark(move.app) == "new")
      #expect(try names(bin).isEmpty)
      clear(arguments)
      #expect(mark(move.app) == nil && mark(move.target) == "new")
      #expect(try names(bin).count == 1)
    }

    @Test func theQuestionSaysWhatGoesToTheTrash() throws {
      let (root, move, _) = try stand()
      defer { try? FileManager.default.removeItem(at: root) }
      let download = AppMove(app: URL(filePath: "/Users/sample/Downloads/Fox.app"), applications: move.applications)
      #expect(download.outcome.contains("The Fox in Downloads goes to the Trash"))
      #expect(download.outcome.contains("asks before it stops them"))
      #expect(!move.outcome.contains("Trash"))
    }

    private func movePage() throws -> (FirstRunPage, NSWindow) {
      let (page, _, _) = try setupPage(.permissions)
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 640), styleMask: [.titled], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = page
      return (page, window)
    }

    @Test func theMoveAsksFirstAndCanBeLeftOut() async throws {
      let (root, good, _) = try stand()
      defer { try? FileManager.default.removeItem(at: root) }
      let (page, window) = try movePage()
      defer { window.close() }
      var ready = [AppMove.Ready](), ended: ((Bool) -> Void)?
      page.restartMoved = { ready.append($0); ended = $1 }
      page.appMove = AppMove(app: URL(filePath: "/Volumes/Fox/Fox.app"), applications: good.applications, writable: { _ in false },
        running: { _ in false }, busy: { _ in false }, verify: { _ in }, trash: { _ in })
      page.render()
      #expect(shown("Move Fox to Applications first", on: page) && shown("disk image", on: page))
      #expect(!shown("Allow all", on: page))
      #expect(try ready.isEmpty && names(good.applications) == [])
      // The image of this test does not exist, so the copy fails and nothing is replaced.
      var yes: (() -> Void)?
      page.confirmMove = { yes = $1 }
      try pressSetup("Move to Applications", on: page)
      await settle()
      #expect(!shown("nothing was replaced", on: page) && !shown("Moving Fox…", on: page))
      let confirmed = try #require(yes)
      confirmed()
      for _ in 0..<60 where !shown("nothing was replaced", on: page) { try await Task.sleep(for: .milliseconds(50)) }
      #expect(shown("nothing was replaced", on: page) && ready.isEmpty)
      page.moveApp(good)
      for _ in 0..<60 where ready.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
      // Ready, but nothing is in Applications before Fox has quit its work.
      #expect(ready.count == 1 && !FileManager.default.fileExists(atPath: good.target.path) && shown("Moving Fox…", on: page))
      ended?(false)
      #expect(!shown("Moving Fox…", on: page) && !shown("nothing was replaced", on: page))
      ended?(true)
      #expect(shown("nothing was replaced", on: page))
      try pressSetup("Go on without moving", on: page)
      #expect(!shown("Move Fox to Applications first", on: page) && shown("Allow all", on: page))
    }

    @Test func comingBackAfterQuittingTheOtherFoxOffersTheMove() throws {
      let (root, good, _) = try stand()
      defer { try? FileManager.default.removeItem(at: root) }
      _ = try bundle(good.applications, "2.0.0", mark: "old")
      let (page, window) = try movePage(), flag = root.appending(path: "flag")
      defer { window.close() }
      try Data().write(to: flag)
      let source = root.appending(path: "AppTranslocation")
      try FileManager.default.createDirectory(at: source, withIntermediateDirectories: true)
      page.appMove = AppMove(app: try bundle(source, "2.1.0", mark: "new"), applications: good.applications,
        running: { _ in FileManager.default.fileExists(atPath: flag.path) }, busy: { _ in false }, verify: { _ in }, trash: { _ in })
      page.render()
      #expect(shown("is open. Quit it", on: page) && !shown("Move to Applications", on: page))
      try FileManager.default.removeItem(at: flag)
      page.returnedToFox()
      #expect(!shown("is open. Quit it", on: page) && shown("Move to Applications", on: page))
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
      #expect(rows[0].status.contains("Version 0.1.0 on this computer is too old."))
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

    @Test(arguments: [
      ("/bin/zsh", ".profile", "export PATH=\"$HOME/.local/bin:$PATH\"", false), ("/bin/zsh", ".zshrc", "alias x=~/.local/bin/x", false),
      ("/bin/zsh", ".zshrc", "# export PATH=$HOME/.local/bin:$PATH", false), ("/bin/zsh", ".zshrc", "export PATH=$HOME/.local/bin/other:$PATH", false),
      ("/bin/zsh", ".zprofile", "export PATH=\"$HOME/.local/bin:$PATH\"", true), ("/bin/zsh", ".zshenv", ". \"$HOME/.local/bin/env\"", true),
      ("/bin/zsh", ".zshrc", "path=(~/.local/bin $path)", true), ("/opt/homebrew/bin/fish", ".zprofile", "export PATH=$HOME/.local/bin:$PATH", false),
      ("/opt/homebrew/bin/fish", ".config/fish/config.fish", "set -gx PATH $HOME/.local/bin $PATH", true),
      ("/opt/homebrew/bin/fish", ".config/fish/conf.d/a.fish", "fish_add_path ~/.local/bin", true),
    ]) func onlyALineThatTheShellReadsPutsTheCommandOnThePath(_ shell: String, _ file: String, _ line: String, _ counts: Bool) throws {
      let home = try scratch()
      defer { try? FileManager.default.removeItem(at: home) }
      let place = home.appending(path: file)
      try FileManager.default.createDirectory(at: place.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data((line + "\n").utf8).write(to: place)
      let command = ShellCommand(node: home, entry: home, data: home, home: home, environment: ["SHELL": shell], system: [])
      #expect(command.addsLine == !counts)
    }

    @Test func aStartupFileInAnOldEncodingGetsOneLine() throws {
      let home = try scratch()
      defer { try? FileManager.default.removeItem(at: home) }
      let startup = home.appending(path: ".zshrc")
      try Data([0x23, 0x20, 0xE9, 0x0A]).write(to: startup)
      let command = ShellCommand(node: home, entry: home, data: home, home: home, environment: ["SHELL": "/bin/zsh"], system: [])
      try command.add()
      try command.add()
      let bytes = try Data(contentsOf: startup)
      #expect(bytes.starts(with: [0x23, 0x20, 0xE9]) && command.state == .reachable)
      #expect(String(decoding: bytes, as: UTF8.self).components(separatedBy: "# Added by Fox").count == 2)
    }

    @Test func anIsolatedHomeCannotWriteTheAccountLauncher() throws {
      let home = try scratch()
      defer { try? FileManager.default.removeItem(at: home) }
      let resources = URL(filePath: "/Applications/FoxLauncherFixture.app/Contents/Resources")
      let engine = Engine(resources: resources, environment: ["HOME": home.path])
      #expect(engine.command == nil)
    }

    @Test func testCopyDoesNotOfferToWriteTheInstalledLauncher() throws {
      let home = try scratch()
      defer { try? FileManager.default.removeItem(at: home) }
      let resources = home.appending(path: "Fox.app/Contents/Resources")
      let engine = Engine(resources: resources, environment: ["HOME": home.path,
        "T3CODE_HOME": home.appending(path: "test").path])
      #expect(engine.command == nil)
    }

    @Test func openingAMovedFoxRepairsItsCommandOnly() throws {
      let home = try scratch()
      defer { try? FileManager.default.removeItem(at: home) }
      func node(_ app: String) throws -> URL {
        let node = home.appending(path: app + "/Contents/node")
        try FileManager.default.createDirectory(at: node.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("#!/bin/sh\n".utf8).write(to: node)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: node.path)
        return node
      }
      func command(_ node: URL) -> ShellCommand {
        ShellCommand(node: node, entry: home, data: home, home: home, environment: ["SHELL": "/bin/zsh"], system: [])
      }
      let launcher = home.appending(path: ".local/bin/fox-app")
      func text() -> String? { try? String(contentsOf: launcher, encoding: .utf8) }
      let first = command(try node("It's Fox.app")), second = command(try node("Moved.app"))
      first.refresh()
      #expect(text() == nil)
      try first.add()
      let before = text()
      second.refresh()
      #expect(text() == before && first.state == .reachable)
      try FileManager.default.removeItem(at: home.appending(path: "It's Fox.app"))
      second.refresh()
      #expect(second.state == .reachable && text()?.contains("Moved.app") == true)
      try Data("mine".utf8).write(to: launcher)
      second.refresh()
      #expect(text() == "mine")
    }

    @Test func settingsInstallsAndRemovesTheCommand() async throws {
      let home = try scratch()
      defer { try? FileManager.default.removeItem(at: home) }
      let fixture = try SettingsPagesFixture(), launcher = home.appending(path: ".local/bin/fox-app"), startup = home.appending(path: ".zshrc")
      func button(_ title: String) -> NSButton? { fixture.views(NSButton.self).first { $0.title == title && $0.superview != nil } }
      func press(_ title: String) throws { try #require(button(title)).performClick(nil) }
      var command = ShellCommand(node: home, entry: home, data: home, home: home, environment: ["SHELL": "/bin/zsh"], system: [])
      await fixture.open(.about)
      #expect(!fixture.texts.contains("fox-app command"))
      fixture.settings.shellCommand = command
      fixture.settings.redrawHostPage()
      #expect(fixture.texts.contains("fox-app command") && fixture.texts.contains("Use fox-app from any terminal."))
      #expect(!FileManager.default.fileExists(atPath: launcher.path))
      try press("Install")
      #expect(FileManager.default.fileExists(atPath: launcher.path) && !FileManager.default.fileExists(atPath: startup.path))
      #expect(fixture.texts.contains("Installed at ~/.local/bin/fox-app, which is not on your PATH yet."))
      try press("Add to PATH")
      #expect(fixture.texts.contains("Installed at ~/.local/bin/fox-app. Open a new terminal to use it.") && button("Add to PATH") == nil)
      try press("Remove")
      #expect(!FileManager.default.fileExists(atPath: launcher.path) && button("Install")?.isEnabled == true)

      command.environment = ["SHELL": "/bin/bash"]
      fixture.settings.shellCommand = command
      fixture.settings.redrawHostPage()
      try press("Install")
      #expect(fixture.texts.contains { $0.hasSuffix("Add its folder to your PATH to run fox-app.") } && button("Add to PATH") == nil)
      try press("Remove")

      try Data("mine".utf8).write(to: launcher)
      fixture.settings.redrawHostPage()
      #expect(fixture.texts.contains { $0.hasPrefix("Another fox-app at ~/.local/bin/fox-app") } && button("Install")?.isEnabled == false)
      try command.remove()
      #expect(try String(contentsOf: launcher, encoding: .utf8) == "mine")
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
        return (2, 0)
      }
      try pressSetup("Import 3 projects", on: page)
      for _ in 0..<60 where !shown("trail: The folder is gone.", on: page) { try await Task.sleep(for: .milliseconds(20)) }
      #expect(tried == ["trail", "maple", "river"])
      #expect(shown("trail: The folder is gone.", on: page))
      #expect(shown("4 chats are in the sidebar now. 1 project did not come in.", on: page))
      page.bringProject = { tried.append($0.title); return (1, 0) }
      try pressSetup("Import 1 project", on: page)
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
      page.bringProject = { _ in (1, 0) }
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

    /// Fox outside the App Store has no policy page of its own, so the button names the guide that it opens.
    @Test func theLastPageLeadsToTheUsageDataGuide() throws {
      let (page, _, _) = try setupPage(.done)
      var opened = [URL]()
      page.openPage = { opened.append($0) }
      #expect(!shown("Privacy Policy", on: page))
      try pressSetup("Usage data guide", on: page)
      #expect(opened == [telemetryGuide])
    }

    @Test func aMacWithoutANetworkSaysSoUntilItHasOne() async throws {
      let suite = PhoneSheetTests()
      var network = PhoneNetwork.none
      let sheet = suite.sheet(PhoneSheetHost(#"{"state":"no-tailscale"}"#), PhoneRoutes(network: { network }, openLocal: {}))
      await sheet.step(0, now: PhoneSheetTests.start)
      sheet.render()
      #expect(suite.texts(sheet).contains { $0.contains("This Mac is on no network") })
      #expect(!suite.texts(sheet).contains { $0.contains("must restart once") })
      network = .closed
      await sheet.step(1, now: PhoneSheetTests.start)
      #expect(suite.texts(sheet).contains { $0.contains("VPN") })
      #expect(!suite.texts(sheet).contains { $0.contains("on no network") || $0.contains("must restart once") })
      network = .open
      await sheet.step(2, now: PhoneSheetTests.start)
      #expect(suite.texts(sheet).contains { $0.contains("must restart once") })
    }

    @Test func aPublicOrSharedAddressIsANetworkToo() {
      #expect(PhoneNetwork(nil) == .none && PhoneNetwork([]) == .none)
      #expect(PhoneNetwork(["171.64.1.2"]) == .closed && PhoneNetwork(["100.64.3.4"]) == .closed)
      #expect(PhoneNetwork(["171.64.1.2", "192.168.1.5"]) == .open)
    }
  }
#endif
