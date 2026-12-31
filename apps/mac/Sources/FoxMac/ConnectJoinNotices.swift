import AppKit
import FoxKit

struct ConnectNoticeState {
  var mutedUntil: Date?

  mutating func mute(at date: Date) {
    mutedUntil = date.addingTimeInterval(24 * 60 * 60)
  }

  func notice(in requests: [ConnectHostRequest], enabled: Bool, at date: Date) -> ConnectHostRequest? {
    guard enabled, mutedUntil.map({ $0 <= date }) ?? true else { return nil }
    return requests.first { $0.pending(at: date) }
  }
}

@MainActor
final class ConnectJoinNotices {
  private weak var app: Application?
  private var account: ConnectAccount?
  private var requestService: (any ConnectHostRequestService)?
  private var polling: Task<Void, Never>?
  private var signIn: Task<Void, Never>?
  private(set) var operation: Task<Void, Never>?
  private var dialog: GeneralDialog?
  private var notice: ConnectJoinBanner?
  private var requests: [ConnectHostRequest] = []
  private var state = ConnectNoticeState()
  private var reviewing: ConnectHostRequest?
  private var decisionActions: [NSButton] = []
  private var decisionError: NSTextField?
  private var generation = 0
  private var defaults: UserDefaults?
  private let dismissKey = "connectJoinRequestsMutedUntil"

  static func configuration() -> ConnectAccountConfiguration? {
    let environment = ProcessInfo.processInfo.environment
    let bundle = Bundle.main
    func value(_ key: String, _ property: String) -> String? {
      environment[key] ?? bundle.object(forInfoDictionaryKey: property) as? String
    }
    guard let publishable = value("T3CODE_CLERK_PUBLISHABLE_KEY", "FoxConnectPublishableKey"),
      let client = value("T3CODE_CLERK_CLI_OAUTH_CLIENT_ID", "FoxConnectOAuthClientID"),
      let relay = value("T3CODE_RELAY_URL", "FoxConnectRelayURL") else { return nil }
    return ConnectAccountConfiguration(publishableKey: publishable, clientID: client, relayURL: relay)
  }

  func attach(_ app: Application, defaults: UserDefaults = .standard) {
    hide()
    self.app = app
    self.defaults = defaults
    state.mutedUntil = defaults.object(forKey: dismissKey) as? Date
    if let requestService { refresh(service: requestService) }
  }

  func showAccount() {
    guard let app, let config = Self.configuration(), app.main.attachedSheet == nil else { return }
    if let account {
      let dialog = GeneralDialog(app.workspace.s)
      dialog.note("Fox Connect", heading: true)
      dialog.note("Signed in to Fox Connect on this device.")
      dialog.button("Done", footer: true) { [weak dialog] in dialog?.close() }
      dialog.button("Sign out", footer: true) { [weak self, weak dialog] in
        dialog?.close()
        self?.stop()
        Task { await account.signOut() }
      }
      dialog.present(on: app.main)
      return
    }

    let account = ConnectAccount(config)
    let dialog = GeneralDialog(app.workspace.s)
    self.dialog = dialog
    dialog.note("Sign in to Fox Connect", heading: true)
    dialog.note("Getting a sign-in code…")
    dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }.keyEquivalent = "\u{1b}"
    dialog.present(on: app.main) { [weak self, weak dialog] in
      guard let self, self.dialog === dialog else { return }
      signIn?.cancel()
      signIn = nil
      self.dialog = nil
    }
    signIn = Task { [weak self, weak dialog] in
      do {
        let prompt = try await account.authorizationPrompt()
        guard let dialog, !Task.isCancelled, dialog.panel.sheetParent != nil else { return }
        dialog.clear()
        dialog.note("Sign in to Fox Connect", heading: true)
        dialog.note("Enter this code in your browser:")
        dialog.note(prompt.user_code, heading: true).isSelectable = true
        dialog.button("Open browser", primary: true, footer: true) {
          NSWorkspace.shared.open(prompt.verification_uri)
        }
        dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }.keyEquivalent = "\u{1b}"
        dialog.layout()
        try await account.signIn(prompt)
        guard let self, !Task.isCancelled else { return }
        self.dialog = nil
        dialog.close()
        self.account = account
        start(account)
      } catch {
        guard let dialog, !Task.isCancelled else { return }
        dialog.clear()
        dialog.note("Sign in to Fox Connect", heading: true)
        dialog.note("Could not sign in. Try again.")
        dialog.button("Done", footer: true) { [weak dialog] in dialog?.close() }
        dialog.layout()
      }
    }
  }

  func start(_ service: any ConnectHostRequestService) {
    generation += 1
    let current = generation
    polling?.cancel()
    polling = Task { [weak self] in
      while !Task.isCancelled {
        do {
          let requests = try await service.list()
          guard !Task.isCancelled, self?.accept(requests, service: service, generation: current) == true else { return }
        } catch FoxClientError.needsPairing {
          self?.stop()
          return
        } catch {}
        do { try await Task.sleep(for: .seconds(15)) } catch { return }
      }
    }
  }

  private func accept(_ requests: [ConnectHostRequest], service: any ConnectHostRequestService, generation: Int) -> Bool {
    guard generation == self.generation else { return false }
    receive(requests, from: service)
    return app != nil
  }

  func receive(_ requests: [ConnectHostRequest], from service: any ConnectHostRequestService) {
    self.requests = requests
    requestService = service
    if let reviewing, !requests.contains(where: { $0.requestId == reviewing.requestId
      && $0.environmentPublicKey == reviewing.environmentPublicKey && $0.pending(at: .now) }),
      operation == nil
    {
      self.reviewing = nil
      dialog?.close()
      dialog = nil
    }
    refresh(service: service)
  }

  func preferenceChanged() {
    if app?.workspace.p.hostRequestNotificationsEnabled == false {
      hide()
      if reviewing != nil {
        reviewing = nil
        dialog?.close()
        dialog = nil
      }
    } else if let requestService {
      refresh(service: requestService)
    }
  }

  private func refresh(service: any ConnectHostRequestService) {
    guard let app, reviewing == nil,
      let request = state.notice(in: requests, enabled: app.workspace.p.hostRequestNotificationsEnabled != false, at: .now)
    else { hide(); return }
    if notice?.requestID == request.requestId { return }
    hide()
    let workspace = app.workspace
    let view = ConnectJoinBanner(request, style: workspace.s)
    notice = view
    view.review.run = { [weak self] in self?.review(request, service: service) }
    view.dismiss.run = { [weak self] in self?.mute() }
    workspace.put(view, max(8, workspace.bounds.width - 380), max(8, workspace.bounds.height - 118), 356, 94)
    view.autoresizingMask = [.minXMargin, .minYMargin]
  }

  private func review(_ request: ConnectHostRequest, service: any ConnectHostRequestService) {
    guard let app, app.main.attachedSheet == nil, request.pending(at: .now) else { return }
    hide()
    reviewing = request
    let dialog = GeneralDialog(app.workspace.s)
    self.dialog = dialog
    dialog.note("Add computer to Fox Connect?", heading: true)
    if let code = request.code {
      let label = dialog.note(code, heading: true)
      label.font = .monospacedSystemFont(ofSize: 19, weight: .semibold)
      label.isSelectable = true
      dialog.note("Add it only if the computer shows this code.")
    } else {
      dialog.note("This request’s key does not match. Reject it.")
    }
    let reported = request.reported
    dialog.note("Reported name · " + reported.hostName)
    dialog.note("Reported: " + reported.platform + " " + reported.arch + ", Fox " + reported.version)
    if let observed = request.observed {
      let place = [observed.city, observed.country].compactMap { $0 }.joined(separator: ", ")
      let source = [place.isEmpty ? nil : place, observed.asOrganization].compactMap { $0 }.joined(separator: " · ")
      if !source.isEmpty { dialog.note("Seen from " + source) }
    }
    let status = dialog.note("Could not complete the request. Try again.")
    status.isHidden = true
    decisionError = status
    let later = dialog.button("Not now", footer: true) { [weak self] in self?.mute() }
    later.keyEquivalent = "\u{1b}"
    let reject = dialog.button("Reject", footer: true) { [weak self] in
      self?.decide(request, approve: false, service: service)
    }
    decisionActions = [later, reject]
    if request.code != nil {
      decisionActions.append(dialog.button("Add computer", primary: true, footer: true) { [weak self] in
        self?.decide(request, approve: true, service: service)
      })
    }
    reject.hasDestructiveAction = true
    dialog.present(on: app.main) { [weak self, weak dialog] in
      guard let self, self.dialog === dialog else { return }
      if reviewing != nil { mute() }
    }
  }

  private func decide(_ request: ConnectHostRequest, approve: Bool, service: any ConnectHostRequestService) {
    guard operation == nil else { return }
    let current = generation
    decisionActions.forEach { $0.isEnabled = false }
    decisionError?.isHidden = true
    operation = Task { [weak self] in
      do {
        try await service.decide(request, approve: approve)
        guard let self, !Task.isCancelled, generation == current else { return }
        operation = nil
        requests.removeAll { $0.requestId == request.requestId }
        if approve {
          closeReview()
          refresh(service: service)
        } else { mute() }
      } catch {
        guard let self, !Task.isCancelled, generation == current else { return }
        operation = nil
        decisionActions.forEach { $0.isEnabled = true }
        decisionError?.stringValue = approve ? "Could not add computer. Try again." : "Could not reject computer. Try again."
        decisionError?.isHidden = false
        dialog?.layout()
      }
    }
  }

  private func mute() {
    guard operation == nil else { return }
    state.mute(at: .now)
    defaults?.set(state.mutedUntil, forKey: dismissKey)
    closeReview()
    hide()
  }

  private func closeReview() {
    reviewing = nil
    decisionActions = []
    decisionError = nil
    dialog?.close()
    dialog = nil
  }

  private func hide() {
    notice?.removeFromSuperview()
    notice = nil
  }

  func stop() {
    generation += 1
    polling?.cancel()
    polling = nil
    signIn?.cancel()
    signIn = nil
    operation?.cancel()
    operation = nil
    requests.removeAll()
    account = nil
    requestService = nil
    closeReview()
    hide()
  }

  isolated deinit { stop() }
}

@MainActor
private final class ConnectJoinBanner: Surface {
  let requestID: String
  let review, dismiss: ActionButton

  init(_ request: ConnectHostRequest, style: Style) {
    requestID = request.requestId
    review = style.button("Review") {}
    dismiss = style.button("Dismiss", "xmark") {}
    super.init(frame: .zero)
    paint(style.panel, style.corner(12), style.line)
    put(style.label("Add computer to Fox Connect?", 0, style.text, .semibold), 16, 13, 310, 23)
    put(style.label("Reported name · " + request.reported.hostName, -1, style.muted), 16, 40, 302, 21)
    put(review, 274, 63, 68, 24)
    put(dismiss, 320, 8, 26, 25)
  }

  required init?(coder: NSCoder) { fatalError() }
}
