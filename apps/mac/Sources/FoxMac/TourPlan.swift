import AppKit
import FoxKit

/// The card for Commander. Its plan joins two small sample projects that the computer makes.
extension Tour {
  struct PlanPlace { let computer: String?; let sample: Bool }

  static let plans = TourStep("Your plans are here. In Commander you say which change should go into which projects. Read each plan first: only you can turn it on.", .plans)

  /// The computer whose plans the card shows. One that can make the sample comes first.
  static func planPlace(_ workspace: Workspace) -> PlanPlace? {
    let own = workspace.owner?.runsInTheAppSandbox == true
    let found = workspace.planSources.filter { !(own && $0.id == nil) }.map { source in
      let here = ComputerID.any(source.id)
      return PlanPlace(computer: source.id, sample: workspace.facts(for: here).workspaceCapabilities?.samplePlan == true
        && workspace.mayOperate(here) && workspace.facts(for: here).permissions.contains("orchestration:operate") && workspace.server(for: here) is any ProjectSettingsHost)
    }
    return found.first(where: \.sample) ?? found.first
  }

  private var sampleHost: (computer: String?, host: any ProjectSettingsHost)? {
    guard let workspace = app?.workspace, let place = Self.planPlace(workspace), place.sample,
      let host = workspace.server(for: ComputerID.any(place.computer)) as? any ProjectSettingsHost else { return nil }
    return (place.computer, host)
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
    hasSample = true
    return ComputerID.join(computer, id)
  }

  /// The sample is made when the person asks for the card, and the card opens when it is there.
  func makePlan(for card: TourCard, at index: Int) {
    asking?.cancel()
    say(NativeStrings.text("Preparing the sample…"))
    asking = Task { [weak self] in
      guard let self else { return }
      do {
        let id = try await sample(change: false)
        guard !Task.isCancelled else { return }
        plan = id
        note = nil
        open(card, at: index)
      } catch {
        guard !Task.isCancelled else { return }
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
      do { _ = try await self?.sample(change: true) } catch { guide?.notice = Self.words("The prices were not changed", error) }
      guide?.extra?.isEnabled = true
      guide?.needsLayout = true
    }
  }

  func askForSample() async {
    guard let (_, host) = sampleHost, let status = try? await host.projectSettingsRequest("sample.status", [:]) else { return }
    let has = status["hasPlan"]?.bool == true || status["sample"].map { $0 != .null } == true
    guard has != hasSample else { return }
    hasSample = has
    page?.refresh()
  }

  func removeSample() async {
    guard let (_, host) = sampleHost else { return }
    do {
      let result = try await host.projectSettingsRequest("sample.remove", [:])
      hasSample = false
      plan = nil
      var kept = (result["keptFolders"]?.elements ?? []).compactMap(\.string)
      if kept.isEmpty, let folder = result["keptFolder"]?.string { kept = [folder] }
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

  private func say(_ words: String) {
    note = words
    page?.refresh()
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

  /// A plan that is on has another button than one that is off.
  func words(of step: TourStep) -> String {
    guard step.place == .planOn, let plan, let page = app?.workspace.page as? CommanderPage,
      let view = page.details.first(where: { $0.id == plan })?.view as? PlanView,
      view.control("Turn on") == nil, view.control("Turn off") != nil else { return step.words }
    return said("The plan is on. Leave it on for the next step. “%1$@” stops it at any time.", NativeStrings.text("Turn off"))
  }

  static let noButton = "If you do not see the button, open the plan. An app that Fox does not know may not do this: use the Fox window on the computer, or ask for permission in the plan."
}
