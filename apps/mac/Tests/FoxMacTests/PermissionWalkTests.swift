#if !FOX_STORE
  import AppKit
  import CryptoKit
  import Foundation
  import os
  import Testing

  @testable import FoxKit
  @testable import FoxMac

  private func until(_ done: @escaping @MainActor () -> Bool) async {
    for _ in 0..<500 {
      if await done() { return }
      try? await Task.sleep(for: .milliseconds(10))
    }
  }

  private func modeValue(_ on: Bool, _ availability: String = "ready", untilQuit: Bool = false) throws
    -> GeneralHostConfiguration.SuperAgent
  {
    try JSONDecoder().decode(GeneralHostConfiguration.SuperAgent.self, from: Data(
      #"{"on":\#(on),"availability":"\#(availability)","untilQuit":\#(untilQuit)}"#.utf8))
  }

  /// A card that does what the person would: it grants each row, or closes at one.
  private struct StandInHelper {
    let folder: URL
    var program: URL { folder.appending(path: "helper") }
    init(granted: String = "", closesAt: String = "none", restartsAt: String = "none", waitsAt: String = "none") throws {
      folder = FileManager.default.temporaryDirectory.appending(path: "fox-walk-" + UUID().uuidString)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let script = """
        #!/bin/sh
        cd "\(folder.path)" || exit 1
        for id in accessibility screen-recording full-disk-access; do [ -e "$id" ] && eval "$(echo $id | tr -d -)=true" || eval "$(echo $id | tr -d -)=false"; done
        if [ "$1" = "--permissions" ]; then
          echo "{\\"accessibility\\":$accessibility,\\"screen\\":$screenrecording,\\"disk\\":$fulldiskaccess}"; exit 0
        fi
        echo open >> log
        while IFS= read -r line; do
          case "$line" in *'"type":"finish"'*) echo finish >> log; echo '{"event":"end","done":true}'; exit 0;; esac
          case "$line" in *'"type":"state"'*) continue;; esac
          id=$(printf '%s' "$line" | sed -n 's/.*"focus":"\\([a-z-]*\\)".*/\\1/p')
          [ -n "$id" ] || id=$(printf '%s' "$line" | sed -n 's/.*"id":"\\([a-z-]*\\)".*/\\1/p')
          echo "$id" >> log
          [ "$id" = "\(closesAt)" ] && { echo '{"event":"end","done":false}'; exit 0; }
          [ "$id" = "\(restartsAt)" ] && { echo '{"event":"restart"}'; exit 0; }
          [ "$id" = "\(waitsAt)" ] && [ ! -e waited ] && { touch waited; continue; }
          case "$id" in
            notifications|microphone) echo "{\\"event\\":\\"ask\\",\\"id\\":\\"$id\\"}";;
            *) touch "$id"; echo "{\\"event\\":\\"read\\",\\"id\\":\\"$id\\",\\"granted\\":true}";;
          esac
        done
        """
      try script.write(to: program, atomically: false, encoding: .utf8)
      try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: program.path)
      for id in granted.split(separator: " ") { try Data().write(to: folder.appending(path: String(id))) }
    }
    var log: [String] {
      ((try? String(contentsOf: folder.appending(path: "log"), encoding: .utf8)) ?? "").split(separator: "\n").map(String.init)
    }
    func remove() { try? FileManager.default.removeItem(at: folder) }
  }

  @Suite(.serialized, .timeLimit(.minutes(1))) @MainActor struct PermissionWalkTests {
    private func make(_ helper: StandInHelper, _ defaults: UserDefaults? = nil) throws -> (EnginePermissions, UserDefaults) {
      let defaults = try defaults ?? #require(UserDefaults(suiteName: UUID().uuidString))
      var allowed = false
      let system = EnginePermissions.System(notifications: { (allowed, false) }, microphone: { (true, false) },
        askNotifications: { allowed = true }, askMicrophone: {})
      return (EnginePermissions(helper: helper.program, defaults: defaults, system: system, again: .milliseconds(40)), defaults)
    }

    @Test func theCardGoesFromOneGrantToTheNextAndClosesAfterTheLast() async throws {
      let helper = try StandInHelper(granted: "screen-recording")
      defer { helper.remove() }
      let (permissions, defaults) = try make(helper)
      var ended = 0
      permissions.onEnd = { ended += 1 }
      permissions.allow("accessibility", onward: true)
      await until { ended == 1 }
      #expect(helper.log == ["open", "accessibility", "notifications", "finish"])
      #expect(!permissions.isOpen && permissions.takeWalk() == nil)
      #expect(defaults.data(forKey: "permission-card-open") == nil)
      let states = await permissions.states()
      #expect(states["full-disk-access"] == "Not granted" && states["accessibility"] == "Granted")
    }

    /// System Settings that runs as soon as the card is open, or from the start.
    private func withSettings(_ helper: StandInHelper, _ defaults: UserDefaults, running: Bool) -> (EnginePermissions, () -> Int) {
      let closed = OSAllocatedUnfairLock(initialState: 0)
      var system = EnginePermissions.System(notifications: { (true, false) }, microphone: { (true, false) })
      system.settings = { running || helper.log.contains("open") ? 77 : nil }
      system.closeSettings = { closed.withLock { $0 += 1 } }
      let permissions = EnginePermissions(helper: helper.program, defaults: defaults, system: system, again: .milliseconds(20))
      return (permissions, { closed.withLock { $0 } })
    }

    @Test func theEndOfTheSetUpClosesOnlyTheSystemSettingsThatFoxOpened() async throws {
      for running in [false, true] {
        let helper = try StandInHelper()
        defer { helper.remove() }
        let (permissions, closed) = withSettings(helper, try #require(UserDefaults(suiteName: UUID().uuidString)), running: running)
        var ended = false
        permissions.onEnd = { ended = true }
        permissions.walk(SuperAgentFlow.needs)
        await until { ended }
        #expect(closed() == (running ? 0 : 1))
        permissions.leave()
        #expect(closed() == (running ? 0 : 1))
      }
    }

    @Test func aRestartOfFoxStillKnowsTheSystemSettingsItOpened() async throws {
      let helper = try StandInHelper(restartsAt: "screen-recording")
      defer { helper.remove() }
      let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
      let (before, closedBefore) = withSettings(helper, defaults, running: false)
      var restarts = 0
      before.restart = { restarts += 1 }
      before.walk(SuperAgentFlow.needs)
      await until { restarts == 1 && !before.isOpen && defaults.object(forKey: "settings-started-by-fox") != nil }
      #expect(closedBefore() == 0)
      let (after, closed) = withSettings(helper, defaults, running: true)
      after.closeSettings()
      #expect(closed() == 1)
    }

    @Test func aClosedCardOpensAgain() async throws {
      let helper = try StandInHelper(closesAt: "accessibility")
      defer { helper.remove() }
      let (permissions, _) = try make(helper)
      var ended = 0
      permissions.onEnd = { ended += 1 }
      for round in 1...2 {
        permissions.allow("accessibility", onward: false)
        await until { ended == round }
        #expect(!permissions.isOpen)
      }
      #expect(helper.log == ["open", "accessibility", "open", "accessibility"])
      #expect(permissions.takeWalk() == nil)
    }

    @Test func aRestartComesBackToTheSameStepOnceAndNotMuchLater() async throws {
      let helper = try StandInHelper(restartsAt: "screen-recording")
      defer { helper.remove() }
      let (permissions, defaults) = try make(helper)
      var restarts = 0
      permissions.restart = { restarts += 1 }
      permissions.walk(SuperAgentFlow.needs, superAgent: true)
      await until { restarts == 1 && !permissions.isOpen }
      let (late, _) = try make(helper, defaults)
      let saved = defaults.data(forKey: "permission-card-open")
      #expect(late.takeWalk(now: .now + 3600) == nil)
      defaults.set(saved, forKey: "permission-card-open")
      let walk = try #require(late.takeWalk())
      #expect(walk.focus == "screen-recording" && walk.superAgent && walk.plan == SuperAgentFlow.needs)
      #expect(late.takeWalk() == nil)
    }

    @Test func aSwitchTurnedInSystemSettingsCountsWhileTheCardIsOpen() async throws {
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      try "#!/bin/sh\n[ \"$1\" = --permissions ] && { echo '{\"accessibility\":true,\"screen\":true,\"disk\":true}'; exit; }\nwhile IFS= read -r line; do case \"$line\" in *finish*) exit 0;; esac; done\n"
        .write(to: folder, atomically: false, encoding: .utf8)
      try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
      defer { try? FileManager.default.removeItem(at: folder) }
      var allowed = false
      let permissions = EnginePermissions(helper: folder, defaults: try #require(UserDefaults(suiteName: UUID().uuidString)),
        system: .init(notifications: { (allowed, false) }, microphone: { (false, true) }, askNotifications: {}, askMicrophone: {}),
        again: .milliseconds(30))
      var ended = false
      permissions.onEnd = { ended = true }
      defer { permissions.leave() }
      permissions.allow("notifications", onward: true)
      await until { permissions.isOpen }
      try await Task.sleep(for: .milliseconds(150))
      #expect(!ended)
      allowed = true
      await until { ended }
      #expect(ended)
    }

    @Test func aGrantWhileTheCardOpensCountsToo() async throws {
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      try "#!/bin/sh\n[ \"$1\" = --permissions ] && { echo '{\"accessibility\":true,\"screen\":true,\"disk\":true}'; exit; }\nwhile IFS= read -r line; do case \"$line\" in *finish*) exit 0;; esac; done\n"
        .write(to: folder, atomically: false, encoding: .utf8)
      try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
      defer { try? FileManager.default.removeItem(at: folder) }
      for id in ["notifications", "accessibility"] {
        let permissions = EnginePermissions(helper: folder, defaults: try #require(UserDefaults(suiteName: UUID().uuidString)),
          system: .init(notifications: { (true, false) }, microphone: { (false, true) }), again: .milliseconds(30))
        defer { permissions.leave() }
        var ended = false
        permissions.onEnd = { ended = true }
        permissions.allow(id, onward: true)
        await until { ended }
        #expect(ended)
      }
    }

    @Test func aQuestionWithoutAnAnswerDoesNotBlockTheCard() async throws {
      let helper = try StandInHelper()
      defer { helper.remove() }
      let system = EnginePermissions.System(notifications: { (false, false) }, microphone: { (true, false) },
        askNotifications: { try? await Task.sleep(for: .seconds(20)) }, askMicrophone: {})
      let permissions = EnginePermissions(helper: helper.program, defaults: try #require(UserDefaults(suiteName: UUID().uuidString)),
        system: system, again: .milliseconds(40))
      permissions.allow("notifications", onward: false)
      await until { helper.log == ["open", "notifications"] }
      permissions.leave()
      await until { !permissions.isOpen }
      #expect(!permissions.isOpen)
      permissions.allow("accessibility", onward: false)
      await until { helper.log.count >= 5 }
      #expect(helper.log.suffix(3) == ["open", "accessibility", "finish"])
    }

    @Test func showAgainKeepsTheWayOfSuperAgentMode() async throws {
      let helper = try StandInHelper(waitsAt: "accessibility")
      defer { helper.remove() }
      let (permissions, _) = try make(helper)
      var ended = false
      permissions.onEnd = { ended = true }
      permissions.walk(SuperAgentFlow.needs, superAgent: true)
      await until { helper.log == ["open", "accessibility"] }
      permissions.allow("accessibility", onward: false)
      #expect(permissions.walking?.superAgent == true)
      await until { ended }
      #expect(helper.log == ["open", "accessibility", "accessibility", "screen-recording", "full-disk-access", "finish"])
    }

    @Test func theWishOutlivesARestartDuringTheQuestionOnly() async throws {
      let helper = try StandInHelper()
      defer { helper.remove() }
      let (permissions, _) = try make(helper)
      var ended = false
      permissions.onEnd = { ended = true }
      permissions.walk(SuperAgentFlow.needs, superAgent: true)
      await until { ended }
      permissions.keepWish(true)
      #expect(permissions.takeWalk()?.superAgent == true)
      permissions.keepWish(true)
      permissions.keepWish(false)
      #expect(permissions.takeWalk() == nil)
    }

    @Test func aCancelledRestartForgetsTheStep() async throws {
      let helper = try StandInHelper(restartsAt: "screen-recording")
      defer { helper.remove() }
      let (permissions, _) = try make(helper)
      var restarts = 0
      permissions.restart = { restarts += 1 }
      permissions.walk(SuperAgentFlow.needs, superAgent: true)
      await until { restarts == 1 && !permissions.isOpen }
      permissions.restartCancelled()
      #expect(permissions.takeWalk() == nil)
    }

    @Test func theNewListsAskForThePlusFromTheStart() {
      #expect(EnginePermissions.listNeedsPlus(.init(majorVersion: 27, minorVersion: 3, patchVersion: 1)))
      #expect(EnginePermissions.listNeedsPlus(.init(majorVersion: 28, minorVersion: 0, patchVersion: 0)))
      #expect(!EnginePermissions.listNeedsPlus(.init(majorVersion: 27, minorVersion: 2, patchVersion: 9)))
      #expect(EnginePermissions.compactText()["plus"] == NativeStrings.text("Press +, then choose Fox"))
    }

    private static let new = OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 1)

    /// A card that only writes down what it hears, and says what the test wants.
    private func talkingHelper(_ says: String, part: Bool = false) throws -> StandInHelper {
      let helper = try StandInHelper()
      try """
        #!/bin/sh
        cd "\(helper.folder.path)" || exit 1
        [ "$1" = --permissions ] && { echo '{"accessibility":false,"part":\(part),"screen":false,"disk":false}'; exit; }
        while IFS= read -r line; do printf '%s\\n' "$line" >> log; echo '\(says)'; done
        """.write(to: helper.program, atomically: false, encoding: .utf8)
      return helper
    }

    @Test func foxAsksMacOSItselfBeforeAPageOfTheNewListsOpens() async throws {
      for (version, asks) in [(Self.new, ["accessibility", "screen-recording", "full-disk-access"]),
        (.init(majorVersion: 27, minorVersion: 2, patchVersion: 0), [])]
      {
        let helper = try StandInHelper()
        defer { helper.remove() }
        var asked = [String](), before = [Int]()
        var system = EnginePermissions.System(notifications: { (true, false) }, microphone: { (true, false) })
        system.ask = { id, part in
          asked.append(id)
          before.append(helper.log.filter { $0 == id }.count)
          #expect(!part)
        }
        let permissions = EnginePermissions(helper: helper.program, defaults: try #require(UserDefaults(suiteName: UUID().uuidString)),
          system: system, again: .milliseconds(40), version: version)
        var ended = false
        permissions.onEnd = { ended = true }
        permissions.walk(SuperAgentFlow.needs, superAgent: true)
        await until { ended }
        #expect(asked == asks)
        #expect(before.allSatisfy { $0 == 0 })
      }
    }

    @Test func aGrantForSomeAppsStaysOpenAndAsksForAll() async throws {
      let helper = try talkingHelper(#"{"event":"read","id":"accessibility","granted":false,"part":true}"#, part: true)
      defer { helper.remove() }
      var asked = [Bool]()
      var system = EnginePermissions.System(notifications: { (true, false) }, microphone: { (true, false) })
      system.ask = { _, part in asked.append(part) }
      let permissions = EnginePermissions(helper: helper.program, defaults: try #require(UserDefaults(suiteName: UUID().uuidString)),
        system: system, version: Self.new)
      defer { permissions.leave() }
      #expect(await permissions.states()["accessibility"] == "Some apps")
      permissions.allow("accessibility", onward: true)
      await until { helper.log.count == 1 }
      try await Task.sleep(for: .milliseconds(100))
      #expect(permissions.isOpen && asked == [true] && helper.log.count == 1)
      let row = EnginePermissions.rows(system: Self.new)[0]
      #expect(EnginePermissions.hint(row, state: "Some apps", waits: false, plus: true) == "Fox may use only some apps")
    }

    @Test func aGrantThatWentElsewhereIsSaidUntilShowAgain() async throws {
      let helper = try talkingHelper(#"{"event":"missing","id":"accessibility"}"#)
      defer { helper.remove() }
      let permissions = EnginePermissions(helper: helper.program, defaults: try #require(UserDefaults(suiteName: UUID().uuidString)),
        system: .init(notifications: { (true, false) }, microphone: { (true, false) }), version: Self.new)
      var changes = 0
      permissions.onChange = { changes += 1 }
      permissions.allow("accessibility", onward: false)
      await until { changes > 0 }
      #expect(await permissions.states()["accessibility"] == "Not in the list")
      let row = EnginePermissions.rows(system: Self.new)[0]
      #expect(EnginePermissions.hint(row, state: "Not in the list", waits: true, plus: true) == "Fox is not in the list yet")
      let before = changes
      permissions.allow("accessibility", onward: false)
      await until { changes > before }
      #expect(helper.log.last?.contains(#""type":"start""#) == true)
      permissions.leave()
      #expect(await permissions.states()["accessibility"] == "Not granted")
    }

    @Test func theSecondScreenQuestionComesRightAfterTheGrantAndOnce() async throws {
      for (granted, version) in [("", Self.new), ("screen-recording", Self.new), ("", .init(majorVersion: 14, minorVersion: 6, patchVersion: 0))] {
        let helper = try StandInHelper(granted: granted)
        defer { helper.remove() }
        var before = [[String]]()
        var system = EnginePermissions.System(notifications: { (true, false) }, microphone: { (true, false) })
        system.firstCapture = { _ in
          before.append(helper.log)
          return true
        }
        let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
        for round in 1...2 {
          let permissions = EnginePermissions(helper: helper.program, defaults: defaults, system: system, again: .milliseconds(40), version: version)
          #expect(before.count == (round == 1 || version.majorVersion == 14 ? 0 : 1), "a start of Fox asks nothing")
          var ended = false
          permissions.onEnd = { ended = true }
          permissions.walk(["screen-recording", "full-disk-access"], superAgent: true)
          await until { ended }
          #expect(before.count == (version.majorVersion == 14 ? 0 : 1), "round \(round)")
        }
        if granted.isEmpty { #expect(before.allSatisfy { !$0.contains("full-disk-access") }) }
      }
      #expect(EnginePermissions.steps("screen-recording")["switch"]?.contains(NativeStrings.text("macOS then asks once more about the screen. Choose Allow.")) == true)
    }

    @Test func systemSettingsQuitsOnlyAfterAYesInFox() async throws {
      let helper = try talkingHelper(#"{"event":"missing","id":"accessibility"}"#)
      defer { helper.remove() }
      let permissions = EnginePermissions(helper: helper.program, defaults: try #require(UserDefaults(suiteName: UUID().uuidString)),
        system: .init(notifications: { (true, false) }, microphone: { (true, false) }), version: Self.new)
      defer { permissions.leave() }
      var changes = 0, answers = [(Bool) -> Void]()
      permissions.onChange = { changes += 1 }
      permissions.askAnew = { answers.append($0) }
      permissions.allow("accessibility", onward: false)
      await until { changes > 0 }
      permissions.returned()
      permissions.returned()
      permissions.allow("accessibility", onward: false)
      #expect(answers.count == 1)
      answers[0](false)
      permissions.returned()
      #expect(answers.count == 1 && helper.log.count == 1)
      permissions.allow("accessibility", onward: false)
      try #require(answers.count == 2)
      answers[1](true)
      await until { helper.log.count == 2 }
      #expect(helper.log.last?.contains(#""anew":true"#) == true)
      #expect(!helper.log[0].contains(#""anew""#))
    }

    @Test func theRowThatIsNotInTheListOffersToShowItAgain() throws {
      let card = FirstRunPermissionCard(Style(Preferences()), rows: EnginePermissions.rows(system: Self.new), allow: { _ in },
        control: { _ in }, allowAll: {}, superAgent: { _ in }, test: {})
      card.show(states: ["accessibility": "Not in the list", "full-disk-access": "Not granted"], control: false,
        controlReady: true, controlHint: nil, waiting: nil, plus: true,
        superAgent: SuperAgentState(on: false, available: true, managed: false, asking: false, untilQuit: false, here: true,
          known: true, waiting: false, message: nil), testing: false, result: nil, popping: false)
      func labels(_ view: NSView) -> [String] {
        [view.accessibilityLabel() ?? ""] + view.subviews.flatMap(labels)
      }
      let shown = labels(card)
      #expect(shown.contains(NativeStrings.text("Show again") + ": " + NativeStrings.text("System & App Protection Override")))
      #expect(shown.contains(NativeStrings.text("Allow") + ": " + NativeStrings.text("Full Disk Access")))
    }

    @Test func theNewListsSpeakOfASwitchOnlyForTheScreen() {
      for id in SuperAgentFlow.needs {
        let words = EnginePermissions.steps(id).values.joined(separator: " ")
        #expect(words.contains(NativeStrings.text("Turn on the switch for Fox")) == (id == "screen-recording"))
      }
      #expect(Set(EnginePermissions.steps("accessibility").keys) == ["drag", "plus", "confirm"])
      #expect(Set(EnginePermissions.steps("full-disk-access").keys) == ["drag", "plus", "confirm"])
    }
  }

  @Suite(.serialized, .timeLimit(.minutes(1))) @MainActor struct SuperAgentFlowTests {
    @MainActor private final class Mac {
      var states = ["accessibility": "Granted", "screen-recording": "Not granted", "full-disk-access": "Not granted"]
      var mode: GeneralHostConfiguration.SuperAgent
      var events = [String]()
      var yes = true, asks = true, connected = true
      init() throws { mode = try modeValue(false) }
      func flow() async -> SuperAgentFlow {
        let flow = SuperAgentFlow(.init(mode: { self.mode }, turn: { on in
          guard self.connected else { throw FoxClientError.disconnected }
          self.events.append(on ? "on" : "off")
          if !on || self.yes { self.mode = try modeValue(on) }
        }, states: { self.states }, walk: { self.events.append("walk " + $0.joined(separator: " ")) },
          leave: { self.events.append("leave") }, front: { self.events.append("front") }, canAsk: { self.asks },
          forget: { self.events.append("forget") }, keepWish: { self.events.append("wish \($0)") }))
        await flow.refresh()
        return flow
      }
    }

    @Test func itAsksForWhatIsMissingThenForThePerson() async throws {
      let mac = try Mac()
      let flow = await mac.flow()
      #expect(!flow.state.switched && flow.state.hint == nil)
      flow.set(true)
      #expect(flow.state.waiting && flow.state.switched && !flow.state.on)
      await flow.work?.value
      #expect(mac.events == ["walk screen-recording full-disk-access"])
      mac.states = mac.states.mapValues { _ in "Granted" }
      flow.cardEnded()
      await flow.work?.value
      await until { flow.state.on }
      #expect(mac.events.filter { !$0.hasPrefix("wish") } == ["walk screen-recording full-disk-access", "front", "on"])
      #expect(mac.events.contains("wish true") && mac.events.last == "wish false")
      #expect(flow.state.on && !flow.state.asking && flow.state.hint == nil)
      flow.set(false)
      await flow.work?.value
      #expect(!flow.state.on && mac.events.contains("forget") && mac.events.contains("off"))
    }

    @Test func closingTheCardLeavesItOffAndTheServerUntouched() async throws {
      let mac = try Mac()
      let flow = await mac.flow()
      flow.set(true)
      await flow.work?.value
      mac.states["screen-recording"] = "Granted"
      flow.cardEnded()
      await flow.work?.value
      #expect(!flow.state.switched && !mac.events.contains("on"))
      #expect(flow.state.hint == "Super agent mode is still off. What you allowed stays allowed.")
      flow.set(true)
      await flow.work?.value
      #expect(mac.events.last == "walk full-disk-access")
      flow.set(false)
      #expect(!flow.state.switched && mac.events.last == "leave" && !mac.events.contains("off"))
    }

    @Test func aNoToTheQuestionLeavesItOff() async throws {
      let mac = try Mac()
      mac.states = mac.states.mapValues { _ in "Granted" }
      mac.yes = false
      let flow = await mac.flow()
      flow.set(true)
      await until { mac.events.contains("on") && !flow.state.asking }
      #expect(!flow.state.switched && flow.state.message != nil)
      #expect(!mac.events.contains { $0.hasPrefix("walk") })
    }

    @Test func aRuleOfTheOrganizationAndAJoinedServerKeepTheSwitchStill() async throws {
      let mac = try Mac()
      mac.mode = try modeValue(false, "managed")
      let managed = await mac.flow()
      managed.set(true)
      #expect(!managed.state.switched && managed.state.hint == "Your organization does not allow Full access.")
      mac.mode = try modeValue(false)
      mac.asks = false
      let joined = await mac.flow()
      joined.set(true)
      #expect(!joined.state.switched && joined.state.hint == "Quit Fox, choose Stop everything, then open it again.")
      try await Task.sleep(for: .milliseconds(50))
      #expect(!mac.events.contains("forget") && !mac.events.contains("on"))
    }

    @Test func aSlowTurnOffDoesNotHideALaterYes() async throws {
      var mode = try modeValue(true), sent = [Bool]()
      var forgotten: CheckedContinuation<Void, Never>?
      let flow = SuperAgentFlow(.init(mode: { mode }, turn: { on in
        sent.append(on)
        mode = try modeValue(on)
      }, states: { ["accessibility": "Granted", "screen-recording": "Granted", "full-disk-access": "Granted"] },
        walk: { _ in }, leave: {}, front: {}, canAsk: { true },
        forget: { await withCheckedContinuation { forgotten = $0 } }))
      await flow.refresh()
      flow.set(false)
      let off = flow.work
      await until { forgotten != nil }
      mode = try modeValue(false)
      await flow.refresh()
      flow.set(true)
      await until { flow.state.on }
      forgotten?.resume()
      await off?.value
      #expect(flow.state.on && sent == [true])
    }

    @Test func turnOffWorksWithoutTheServer() async throws {
      let mac = try Mac()
      mac.mode = try modeValue(true)
      let flow = await mac.flow()
      mac.connected = false
      flow.set(false)
      await flow.work?.value
      #expect(mac.events.contains("forget") && !flow.state.on)

      mac.asks = false
      let joined = await mac.flow()
      #expect(joined.state.on)
      joined.set(false)
      await joined.work?.value
      #expect(joined.state.on && joined.state.hint == FoxClientError.disconnected.localizedDescription)
      mac.connected = true
      await joined.refresh()
      await until { !joined.state.on }
      #expect(!joined.state.on && mac.events.last == "off")
    }
  }

  @Suite(.serialized, .timeLimit(.minutes(1))) @MainActor struct SuperAgentApprovalTests {
    private final class Keychain: @unchecked Sendable {
      var secret: String?
      var answers = true, keeps = true, removes = true
      var reasons = [String]()
      var secrets: SuperAgentApproval.Secrets {
        .init(renew: { reason in
          self.reasons.append(reason)
          guard self.answers else { return (false, nil) }
          self.secret = self.keeps ? UUID().uuidString : nil
          return (true, self.secret)
        }, matches: { self.secret == $0 }, remove: {
          if self.removes { self.secret = nil }
          return self.removes
        })
      }
    }
    private func folder() throws -> URL {
      let folder = FileManager.default.temporaryDirectory.appending(path: "fox-yes-" + UUID().uuidString)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      return folder
    }

    @Test func aYesIsKeptSealedAndEndsForGood() async throws {
      let folder = try folder(), chain = Keychain(), key = SymmetricKey(size: .bits256)
      defer { try? FileManager.default.removeItem(at: folder) }
      let file = folder.appending(path: "native-super-agent-approval.bin")
      func open(_ key: SymmetricKey?) async -> SuperAgentApproval {
        let approval = SuperAgentApproval(folder: { folder }, secrets: chain.secrets)
        if let key { await approval.unlock(with: key) }
        return approval
      }
      let first = await open(key)
      #expect(await first.read() == false)
      var untilQuit: Bool?
      #expect(await first.ask { untilQuit = $0; return true })
      #expect(untilQuit == false && !first.untilQuit && chain.reasons.count == 1)
      let bytes = try Data(contentsOf: file)
      #expect(bytes.range(of: Data(try #require(chain.secret).utf8)) == nil)
      #expect(try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int == 0o600)
      #expect(await open(key).read())
      #expect(await open(nil).read() == false)
      #expect(await open(SymmetricKey(size: .bits256)).read() == false)
      let later = await open(key)
      await later.forget()
      #expect(await later.read() == false && chain.secret == nil)
      try bytes.write(to: file)
      #expect(await open(key).read() == false)
    }

    @Test func aKeyThatComesLateBringsTheKeptYesBack() async throws {
      let folder = try folder(), chain = Keychain(), key = SymmetricKey(size: .bits256)
      defer { try? FileManager.default.removeItem(at: folder) }
      let first = SuperAgentApproval(folder: { folder }, secrets: chain.secrets)
      await first.unlock(with: key)
      _ = await first.ask { _ in true }
      let second = SuperAgentApproval(folder: { folder }, secrets: chain.secrets)
      var found = 0
      second.onKept = { found += 1 }
      #expect(await second.read() == false)
      await second.unlock(with: key)
      #expect(found == 1)
      #expect(await second.read())
    }

    @Test func refusalsAndAMacThatKeepsNothing() async throws {
      let folder = try folder(), chain = Keychain()
      defer { try? FileManager.default.removeItem(at: folder) }
      let approval = SuperAgentApproval(folder: { folder }, secrets: chain.secrets)
      #expect(await approval.ask { _ in false } == false)
      #expect(chain.reasons.isEmpty)
      chain.answers = false
      #expect(await approval.ask { _ in true } == false)
      chain.answers = true
      var untilQuit: Bool?
      #expect(await approval.ask { untilQuit = $0; return true })
      #expect(untilQuit == true && approval.untilQuit)
      let withKey = SuperAgentApproval(folder: { folder }, secrets: chain.secrets)
      await withKey.unlock(with: SymmetricKey(size: .bits256))
      chain.keeps = false
      #expect(await withKey.ask { _ in true })
      #expect(withKey.untilQuit)
    }

    @Test func aSecretThatStaysIsNotedAsOff() async throws {
      let folder = try folder(), chain = Keychain(), key = SymmetricKey(size: .bits256)
      defer { try? FileManager.default.removeItem(at: folder) }
      let approval = SuperAgentApproval(folder: { folder }, secrets: chain.secrets)
      await approval.unlock(with: key)
      _ = await approval.ask { _ in true }
      let copy = try Data(contentsOf: folder.appending(path: "native-super-agent-approval.bin"))
      chain.removes = false
      await approval.forget()
      try copy.write(to: folder.appending(path: "native-super-agent-approval.bin"))
      let next = SuperAgentApproval(folder: { folder }, secrets: chain.secrets)
      await next.unlock(with: key)
      #expect(await next.read() == false)
    }

    @Test func aNoteOfTheServerEndsTheKeptYesItself() async throws {
      let folder = try folder(), chain = Keychain(), key = SymmetricKey(size: .bits256)
      defer { try? FileManager.default.removeItem(at: folder) }
      let note = folder.appending(path: "super-agent-off")
      func open() async -> SuperAgentApproval {
        let approval = SuperAgentApproval(folder: { folder }, secrets: chain.secrets)
        await approval.unlock(with: key)
        return approval
      }
      _ = await open().ask { _ in true }
      try Data().write(to: note)
      #expect(await open().read() == false)
      try FileManager.default.removeItem(at: note)
      #expect(await open().read() == false && chain.secret == nil)
    }

    @Test func anAnswerNamesItsQuestionAndAnOffOfThePersonIsMarked() async throws {
      let folder = try folder(), chain = Keychain()
      defer { try? FileManager.default.removeItem(at: folder) }
      let approval = SuperAgentApproval(folder: { folder }, secrets: chain.secrets)
      await approval.unlock(with: SymmetricKey(size: .bits256))
      var events = [[String: Any]]()
      let control = EngineComputerControl(.init(permissions: { true }, ask: { _, _ in true }, openPermissions: {},
        show: { _, _ in true }, update: { _, _ in }, hide: {}, send: { events.append($0) }, superAgent: approval))
      func command(_ json: String) throws {
        control.handle(try JSONDecoder().decode(ComputerControlCommand.self, from: Data(json.utf8)))
      }
      try command(#"{"type":"checkSuperAgent","ask":true,"turn":4}"#)
      await until { events.count == 1 }
      #expect(events.last?["on"] as? Bool == true && events.last?["turn"] as? Int == 4)
      control.endSuperAgent()
      let off = events.last { $0["type"] as? String == "superAgent" }
      #expect(off?["on"] as? Bool == false && off?["off"] as? Bool == true)
      events = []
      try command(#"{"type":"forgetSuperAgent"}"#)
      #expect(events.first?["on"] as? Bool == false && events.first?["off"] == nil)
    }

    @Test func theServerHearsAYesOnlyAfterPermissionQuestionAndTouchID() async throws {
      let folder = try folder(), chain = Keychain()
      defer { try? FileManager.default.removeItem(at: folder) }
      let approval = SuperAgentApproval(folder: { folder }, secrets: chain.secrets)
      await approval.unlock(with: SymmetricKey(size: .bits256))
      var events = [[String: Any]](), order = [String](), permitted = false
      func control(_ kept: SuperAgentApproval?) -> EngineComputerControl {
        EngineComputerControl(.init(permissions: { order.append("permissions"); return permitted },
          ask: { superAgent, _ in order.append("question \(superAgent)"); return true }, openPermissions: {},
          show: { _, _ in true }, update: { _, _ in }, hide: {}, send: { events.append($0) }, superAgent: kept))
      }
      let ask = ComputerControlCommand(type: "checkSuperAgent", title: nil, app: nil, ask: true, superAgent: nil, paused: nil)
      let first = control(approval)
      first.handle(ask)
      await until { events.count == 1 }
      #expect(events.last?["on"] as? Bool == false && chain.reasons.isEmpty && order == ["permissions"])
      permitted = true
      first.handle(ask)
      await until { events.count == 2 }
      #expect(events.last?["on"] as? Bool == true && events.last?["untilQuit"] as? Bool == false)
      #expect(order == ["permissions", "permissions", "question true"] && chain.reasons.count == 1)
      let without = control(nil)
      without.handle(ask)
      await until { events.count == 3 }
      #expect(events.last?["on"] as? Bool == false)
    }
  }

  @Suite(.serialized) @MainActor struct PairedPhoneTests {
    @Test func theServerTakesItsLastPortWhenItIsFree() throws {
      let free = try Engine.availablePort(last: nil, first: 45200)
      #expect(try Engine.availablePort(last: free + 40, first: 45200) == free + 40)
      let fd = socket(AF_INET, SOCK_STREAM, 0)
      defer { close(fd) }
      var address = sockaddr_in()
      address.sin_family = sa_family_t(AF_INET)
      address.sin_port = UInt16(free).bigEndian
      address.sin_addr.s_addr = inet_addr("127.0.0.1")
      let bound = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
      }
      try #require(bound == 0 && listen(fd, 1) == 0)
      #expect(try Engine.availablePort(last: free, first: 45200) != free)
    }

    @Test func aTakenPortDoesNotReplaceTheOneThatThePhoneKnows() {
      var reach = Engine.Reach(port: 3775, localNetwork: true)
      let now = Engine.Reach.Open(pid: 7, port: 3773, localNetwork: true)
      reach.started(now, localNetwork: true, tailscalePort: nil)
      #expect(reach.port == 3775 && reach.openNow(7) == now && reach.openNow(8) == nil)

      // A Fox from before the port was saved used the first one.
      let moved = Engine.Reach.Open(pid: 8, port: 3774, localNetwork: true)
      var older = Engine.Reach(), new = Engine.Reach()
      older.started(moved, localNetwork: true, tailscalePort: nil, usual: 3773)
      new.started(moved, localNetwork: true, tailscalePort: nil)
      #expect(older.port == 3773 && new.port == 3774)
      #expect(new.note(for: 3774, joined: true) == nil)
      #expect(older.note(for: 3774, joined: false)?.contains("once it is free and Fox restarts") == true)
      #expect(older.note(for: 3774, joined: true)?.contains("Stop everything") == true)
    }

    @Test func aClosedRouteIsSavedAtOnce() throws {
      let home = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
      defer { try? FileManager.default.removeItem(at: home) }
      let engine = Engine(resources: home, environment: ["HOME": home.path])
      let folder = try engine.folder()
      try Engine.Reach(port: 3775, localNetwork: true, tailscalePort: 8443).save(folder)
      try engine.closeRoute(tailscale: false)
      #expect(Engine.Reach.read(folder).localNetwork == false && Engine.Reach.read(folder).tailscalePort == 8443)
      try engine.closeRoute(tailscale: true)
      let saved = Engine.Reach.read(folder)
      #expect(saved.tailscalePort == nil && saved.tailscaleClosing == 8443 && saved.port == 3775)
    }

    @Test func theNextStartKnowsTheAddressThatAPhoneKept() throws {
      let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      defer { try? FileManager.default.removeItem(at: folder) }
      #expect(Engine.Reach.read(folder) == .init())
      let reach = Engine.Reach(port: 3775, localNetwork: true, tailscalePort: 8443)
      try reach.save(folder)
      #expect(Engine.Reach.read(folder) == reach)
    }

    @Test func eachDeviceSaysWhatItIs() {
      let plain = ClientIdentity.phone(name: "iPhone", model: "iPhone", tablet: false, system: "27.1", app: "2.0")
      #expect(plain.label == "Fox on iPhone" && plain.deviceType == "mobile" && plain.os == "iOS")
      #expect(plain.userAgent.hasPrefix("Fox/2.0 ") && plain.userAgent.contains("iPhone"))
      #expect(ClientIdentity.phone(name: "Kitchen", model: "iPad", tablet: true, system: "27.1", app: "2.0")
        == .init(label: "Kitchen", deviceType: "tablet", os: "iOS", userAgent: "Fox/2.0 (iPad; iOS 27.1)"))
      #expect(ClientIdentity.current.deviceType == "desktop")
      #expect(ClientIdentity.mac(name: "Kitchen Mac", system: "27.3", app: "2.0").label == "Fox on Kitchen Mac")
    }
  }
#endif

#if !FOX_STORE
  @Test @MainActor func aNewWindowShowsTheMarkOfSuperAgentMode() {
    let app = Application(server: FixtureServer(), live: false)
    let child = Application(server: FixtureServer(), live: false)
    app.workspace.superAgentOn = true
    app.sync(child)
    #expect(child.workspace.superAgentOn)
  }

  @Test @MainActor func oneNameForTheFirstPermissionMode() {
    #expect(Settings.permissionModes.map(\.0).contains("Supervised"))
    #expect(Settings.permissionModes.first?.0 == NewChatChoices.permissionNames.first)
  }
#endif
