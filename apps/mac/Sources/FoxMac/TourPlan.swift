import AppKit
import FoxKit

/// The card for Commander. Its plan joins two small sample projects that the computer makes.
extension Tour {
  struct PlanPlace { let computer: String?; let sample: Bool }

  static let plans = TourStep("Press a plan to read it. It runs only after you turn it on.", .plans)

  /// The computer whose plans the card shows. One that can make the sample comes first.
  static func planPlace(_ workspace: Workspace) -> PlanPlace? {
    let found = planPlaces(workspace)
    return found.first(where: \.sample) ?? found.first
  }
  private static func planPlaces(_ workspace: Workspace) -> [PlanPlace] {
    let own = workspace.owner?.runsInTheAppSandbox == true
    return workspace.planSources.filter { !(own && $0.id == nil) }.map { source in
      let here = ComputerID.any(source.id)
      return PlanPlace(computer: source.id, sample: workspace.facts(for: here).workspaceCapabilities?.samplePlan == true
        && workspace.mayOperate(here) && workspace.facts(for: here).permissions.contains("orchestration:operate") && workspace.server(for: here) is any ProjectSettingsHost)
    }
  }

  /// Every connected computer that can make the sample.
  private static func samplePlaces(_ workspace: Workspace) -> [PlanPlace] { planPlaces(workspace).filter(\.sample) }

  /// The computer of the plan that the card shows, or else the first one that can make it.
  private var sampleHost: (computer: String?, host: any ProjectSettingsHost)? {
    guard let workspace = app?.workspace else { return nil }
    let places = Self.samplePlaces(workspace)
    guard let place = plan.map({ plan in places.first { $0.computer == ComputerID.computer(plan) } }) ?? places.first else { return nil }
    return host(of: place.computer).map { (place.computer, $0) }
  }
  private func host(of computer: String?) -> (any ProjectSettingsHost)? {
    app?.workspace.server(for: ComputerID.any(computer)) as? any ProjectSettingsHost
  }

  /// The list of its computer is here, and the plan is not in it.
  var planIsGone: Bool {
    guard let plan, let page = app?.workspace.pages[.commander] as? CommanderPage, page.entry(plan) == nil else { return false }
    return page.lists[ComputerID.computer(plan) ?? ""] != nil
  }

  private static func words(_ title: String, _ error: Error) -> String {
    NativeStrings.text(title) + ". " + NativeStrings.text(pageMessage(error))
  }

  /// Makes what is missing of the sample, or changes the prices once more. Returns the plan.
  private func sample(change: Bool) async throws -> String {
    guard let (computer, host) = sampleHost else { throw FoxClientError.disconnected }
    var input: [String: JSONValue] = ["title": .string(NativeStrings.text("Bring new prices into the shop")),
      "task": .string(NativeStrings.text("Copy the new prices file into the shop and change the calls so that the shop works with it."))]
    if change { input["change"] = .bool(true) }
    guard let id = try await host.projectSettingsRequest("sample.plan", input)["planId"]?.string else { throw FoxClientError.invalidFrame }
    samples.insert(computer ?? "")
    return ComputerID.join(computer, id)
  }

  /// The sample is made when the person asks for the card, and the card opens when it is there.
  func makePlan(for card: TourCard, at index: Int) {
    asking?.cancel()
    preparing = card.id
    say(NativeStrings.text("Preparing the sample…"), onTheList: false)
    asking = Task { [weak self] in
      guard let self else { return }
      do {
        let id = try await sample(change: false)
        guard !Task.isCancelled else { return }
        plan = id
        preparing = nil
        note = nil
        place(card, at: index)
      } catch {
        guard !Task.isCancelled else { return }
        plan = nil
        openList()
        say(Self.words("The sample plan could not be made", error))
      }
    }
  }

  func changePrices() {
    guard let guide, let extra = guide.extra, extra.isEnabled else { return }
    extra.isEnabled = false
    guide.notice = nil
    Task { [weak self, weak guide] in
      do {
        guard let self else { return }
        let id = try await sample(change: true)
        if id != plan {
          plan = id
          app?.workspace.openPlan(id)
        }
        let entry = (app?.workspace.pages[.commander] as? CommanderPage)?.entry(id)
        let runs = entry?.plan.state == .on && entry?.list.workflows == true
        guide?.say(NativeStrings.text(runs ? "The prices changed. The plan starts within a minute."
          : "The prices changed. The plan is not on, so it does not start."))
      } catch { guide?.say(Self.words("The prices were not changed", error)) }
      guide?.extra?.isEnabled = true
    }
  }

  func askForSample() async {
    guard let workspace = app?.workspace else { return }
    let before = samples
    for place in Self.samplePlaces(workspace) {
      guard let status = try? await host(of: place.computer)?.projectSettingsRequest("sample.status", [:]) else { continue }
      let has = status["hasPlan"]?.bool == true || status["sample"].map { $0 != .null } == true
      if has { samples.insert(place.computer ?? "") } else { samples.remove(place.computer ?? "") }
    }
    if samples != before { page?.refresh() }
  }

  func removeSample() async {
    guard let workspace = app?.workspace else { return }
    do {
      var kept = [String]()
      for place in Self.samplePlaces(workspace) where samples.contains(place.computer ?? "") {
        guard let result = try await host(of: place.computer)?.projectSettingsRequest("sample.remove", [:]) else { continue }
        samples.remove(place.computer ?? "")
        if let plan, ComputerID.computer(plan) == place.computer { self.plan = nil }
        let folders = (result["keptFolders"]?.elements ?? []).compactMap(\.string)
        kept += folders.isEmpty ? [result["keptFolder"]?.string].compactMap { $0 } : folders
      }
      say(([NativeStrings.text("Sample project removed") + "."] + kept.map { said("Work that Fox did not make is still in %1$@.", $0) }).joined(separator: " "))
    } catch {
      say(Self.words("The sample was not removed", error))
    }
  }

  func askToRemoveSample() {
    guard let app, app.main.attachedSheet == nil else { return }
    GeneralDialog.ask(app.workspace.s,
      title: NativeStrings.text("Remove the sample"),
      message: NativeStrings.text("Remove the sample project? This deletes its chats and the files that Fox made. Files that were added stay."),
      symbol: "trash", hue: .red,
      buttons: [("Cancel", .cancel), ("Remove the sample", .danger)]
    ) { [weak self] pressed in
      if pressed == 1 { Task { await self?.removeSample() } }
    }.present(on: app.main)
  }

  private func say(_ words: String, onTheList: Bool = true) {
    note = onTheList ? words : nil
    page?.refresh()
    if guide != nil, !onTheList { guide?.say(words) } else { page?.announce(words) }
  }

  func planTarget(_ place: TourPlace) -> NSView? {
    guard let page = app?.workspace.page as? CommanderPage else { return nil }
    if place == .plans { return page }
    guard let plan, let view = page.details.first(where: { $0.id == plan })?.view as? PlanView else { return nil }
    return switch place {
    case .plan: view.body
    case .planTry: view.control("Try once")
    default: view.control("Turn on") ?? view.control("Turn off")
    }
  }

  var planFoot: NSView? {
    guard let plan, let page = app?.workspace.page as? CommanderPage else { return nil }
    return (page.details.first(where: { $0.id == plan })?.view as? PlanView)?.foot
  }

  /// The words with the name that the button has now. A plan that is on has another button than one that is off.
  func words(of step: TourStep) -> String {
    if step.place == .search, target(.search) == nil {
      return said("Press ⌘K and type what you want, for example “%1$@”.", NativeStrings.text("Theme"))
    }
    if [.split, .model, .permission].contains(step.place), let name = target(step.place).flatMap({ shownName($0) }) {
      return said(step.text, [name] + step.names.dropFirst().map { NativeStrings.text($0) })
    }
    guard step.place == .planOn, let plan, let page = app?.workspace.page as? CommanderPage,
      let view = page.details.first(where: { $0.id == plan })?.view as? PlanView,
      view.control("Turn on") == nil, view.control("Turn off") != nil else { return step.words }
    return said("The plan is on, so leave it on for the next step. “%1$@” stops it at any time.", NativeStrings.text("Turn off"))
  }

  private func shownName(_ view: NSView) -> String? {
    let name = (view as? SidebarAction).map { $0.label.isHidden ? "" : $0.label.stringValue } ?? (view as? NSButton)?.title ?? ""
    let plain = name.trimmingCharacters(in: .whitespaces)
    return plain.isEmpty || (view as? NSButton)?.imagePosition == .imageOnly ? nil : plain
  }

  static let noButton = "If you do not see the button, open the plan. An app that Fox does not know may not do this: use the Fox window on the computer, or ask for permission in the plan."
}
