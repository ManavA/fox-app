#if !FOX_STORE
  import AppKit
  import FoxKit
  import SwiftUI

  enum AgentSignInWords {
    static let openWithCode = "%1$@ is open in your browser. Sign in there. The last page shows a code: copy it and paste it here."
    static let closedWithCode = "Open %1$@ and sign in. The last page shows a code: copy it and paste it here."
    static let open = "%1$@ is open in your browser. Sign in there, then come back to Fox. This page updates by itself."
    static let closed = "Open %1$@ and sign in, then come back to Fox. This page updates by itself."
    static let address = "If the last page does not load, copy its full address and paste it here."
    static let notOpened = "Could not open the page. Copy the link and open it in your browser."
    static let unsafe = "This sign-in link is not a secure web address, so Fox does not open it."
    static let device = "Copy the code, open %1$@ and enter it there. This page updates by itself."
    static let deviceSetting = "First time? Turn on device code sign-in in the ChatGPT security settings."
    static let elsewhere = "Fox cannot sign in to %1$@. Use its own sign-in, or add its key in Settings under Environment variables."
    static let onThatComputer = "On that computer, run %1$@ in a terminal. Then choose Check Again."
    static let signOut = "Sign out of %1$@ on %2$@? This stops running chats that use this sign-in. Your chats are kept."
    static let sharedSignOut = "This also signs out %1$@ in the terminal and every other agent in Fox with this login."
    static let notRevoked = "Signed out locally. Remote revocation could not be confirmed. Disconnect the app in ChatGPT Settings."
    static let savingStops = "Saving stops its running chats."
    static let badPath = "Fox cannot use the saved path of this program in a terminal. Change Command in its settings."
    static let lostModels = "Your saved models are no longer offered. Pick others."
    static let githubLogin = "Copilot uses the login of your GitHub CLI, so you cannot sign out here. Switch the account to give Copilot its own login."
    static let removeKey = "Remove the saved API key of %1$@? This stops its running chats."
    static let changeVendor = "Change your %1$@ key, or pick other models."
    static let asksAgain = "This sign-in asks another question. Open it to answer."
    static let account = [
      "Other ways to sign in", "Use a terminal", "Sign out", "Change API key…", "Remove API key", "Remove",
      "Couldn’t remove the key. Try again.", "Could not sign out. Try again.", "Change key and models…",
      "Leave empty to keep the saved key", "Couldn’t save the changes. Try again.", "Go subscription", "Pay as you go",
      "Couldn’t run the command in Fox.", "OpenCode models",
    ]
    static let fields = ["Code from the Antigravity page", "Code from the sign-in page", "Address of the last page", "OpenAI API key", "ghe.com address"]
    static let steps = [
      asksAgain, "Couldn’t refresh the connection.", "Couldn’t send the sign-in response.",
      "Starting the sign-in…", "Checking your sign-in…", "Another window or device is signing in right now.",
      "Complete the sign-in in the terminal below.", "How do you want to sign in?", "Sign-in stopped.", "Copy code and open page", "Copied",
      "Couldn’t cancel the sign-in. Try again.", "Switch account",
    ]
    /// What the server answers when a sign-in did not work.
    static let answers = [
      "Google sign-in expired. Start sign-in again.", "Sign-in expired. Start again.", "Grok Build sign-in expired. Start sign-in again.",
      "Grok Build sign-in failed or expired. Start sign-in again.", "Google sign-in was not approved. Start sign-in again.",
      "Paste the code from the Antigravity page, or that page's full URL.", "Paste the code that claude.ai shows, then try again.",
      "This sign-in is no longer active in this client.", "Sign-in failed. Start again.",
      "Antigravity could not finish Google sign-in. Start sign-in again.",
      "Claude Code could not finish sign-in. Start sign-in again.", "Codex could not finish ChatGPT sign-in. Start again.",
      "GitHub Copilot could not finish sign-in. Start again.",
      "Antigravity could not reach Google. Check this machine's network connection, then start sign-in again.",
    ]
    static let methods = ["Claude subscription", "Single sign-on", "ChatGPT account", "API key", "Use a different ChatGPT account"]
    static let status = [
      "Found", "Signed out", "Sign-in status unknown", "Not set up", "Sign in…", "Details…", "Set up…", "Sign in to use this agent",
      "Sign in to GitHub", "Switch GitHub account…", "GitHub personal access token", "GitHub sign-in didn’t finish. Try again.",
    ]
    static let keys = [
      "Get a key", "Add credit", "The key works, but this account has no credit. Chats get no answer until you add some.",
      "Use your own API key to connect %1$@ on this computer.", "Add models", "Change key", "Choose the models you want to use in Fox.",
      "Couldn’t add these models. Try again.", "Couldn’t check the API key. Try again.", "Search models…",
      "The vendor refused that API key.", "The vendor is unavailable for this account.",
    ]
    static let all = [openWithCode, closedWithCode, open, closed, address, notOpened, unsafe, device, deviceSetting, elsewhere, onThatComputer]
      + [signOut, sharedSignOut, savingStops, badPath, lostModels, githubLogin, removeKey, changeVendor] + account + fields + steps + answers + methods + status + keys
  }

  /// One running sign-in: the page, the code or the question, and the way out.
  struct AgentSignInForm: View {
    @ObservedObject var model: AgentSetupModel
    let auth: AgentSignIn
    let embedded: Bool
    @State private var fields: [String: String] = [:]
    @State private var input = ""

    private var interaction: AgentSignIn.Interaction? { auth.interaction }
    private var asked: [AgentSignIn.Interaction.Field] { !model.answered && interaction?.type == "credentials" ? interaction?.fields ?? [] : [] }
    private var takesAddress: Bool { !model.answered && interaction?.acceptsCallback == true && interaction?.callbackKind != "code" }
    private var takesCode: Bool { !asked.isEmpty || !model.answered && interaction?.acceptsCallback == true && !takesAddress }

    var body: some View {
      VStack(alignment: .leading, spacing: 12) {
        switch model.answered ? nil : interaction?.type {
        case "deviceCode":
          DeviceCodeForm(code: interaction?.userCode ?? "", page: model.page, problem: model.pageProblem, style: model.style, embedded: embedded) { model.openPage() }
          if model.focused?.driver == "codex" { note(AgentSignInWords.deviceSetting) }
        case "terminal":
          Text(NativeStrings.text("Complete the sign-in in the terminal below."))
          if let interaction { AgentAuthTerminal(model: model, interaction: interaction).frame(height: 220) }
        case "plaintextStorage":
          Text(NativeStrings.text("The provider wants to store this login in a file on this computer."))
          HStack {
            Button(NativeStrings.text("Allow")) { model.reply(.plaintext(true)) }
            Button(NativeStrings.text("Decline")) { model.reply(.plaintext(false)) }
          }.disabled(model.busy)
        default:
          if model.answered { progress } else if auth.page != nil { page } else if asked.isEmpty { progress }
        }
        answer
        if let problem = model.signInProblem { SignInProblem(text: problem) }
        HStack {
          if takesCode || takesAddress {
            SignInMainButton(title: auth.page == nil ? "Save and Sign In" : "Sign in", style: model.style, embedded: embedded, action: submit)
              .disabled(model.busy || !complete)
          }
          if auth.flowId != nil { Button(NativeStrings.text("Cancel")) { model.cancelSignIn() } }
        }
        if auth.flowId != nil, let row = model.focused { ways(row) }
      }
    }

    @ViewBuilder private func ways(_ row: SetupRow) -> some View {
      let terminal = model.offersTerminal(row)
      let key = row.keyName != nil && auth.methods?.contains { $0.id == "apiKey" } != true
      if terminal || key || !model.otherWays.isEmpty {
        Button { model.waysShown.toggle() } label: {
          Label(NativeStrings.text("Other ways to sign in"), systemImage: model.waysShown ? "chevron.down" : "chevron.right")
        }
        .buttonStyle(.plain).foregroundStyle(.secondary)
        .accessibilityValue(model.waysShown ? "Expanded" : "Collapsed")
        if model.waysShown {
          Group {
            ForEach(model.otherWays) { way in
              Button(NativeStrings.text(way.name)) { model.switchWay(row, to: way.id) }
            }
            if key { Button(NativeStrings.text("Use an API Key…")) { model.useKey() } }
            if terminal { Button(NativeStrings.text("Use a terminal")) { model.useTerminal(row) } }
          }.disabled(model.busy)
        }
      }
    }

    @ViewBuilder private var page: some View {
      if let page = model.page {
        let opened = model.openedPage == page
        let words = takesCode ? (opened ? AgentSignInWords.openWithCode : AgentSignInWords.closedWithCode)
          : opened ? AgentSignInWords.open : AgentSignInWords.closed
        Text(said(words, page.host() ?? "")).fixedSize(horizontal: false, vertical: true)
        if takesAddress { note(AgentSignInWords.address) }
        if model.pageProblem { SignInProblem(text: AgentSignInWords.notOpened) }
        HStack {
          if opened { Button(NativeStrings.text("Open the page again"), action: openPage) }
          else { SignInMainButton(title: "Open Sign-in Page", style: model.style, embedded: embedded, action: openPage) }
          CopyLinkButton(page: page) { if interaction?.requiresConsent == true { model.reply(.browser(true)) } }
        }.disabled(model.busy)
      } else {
        SignInProblem(text: AgentSignInWords.unsafe)
      }
    }

    @ViewBuilder private var answer: some View {
      ForEach(asked, id: \.name) { field in
        entry(field.label, secret: field.secret, text: SwiftUI.Binding(
          get: { fields[field.name, default: ""] }, set: { fields[field.name] = $0 }))
      }
      if takesAddress || takesCode, asked.isEmpty {
        entry(takesAddress ? "Address of the last page" : "Code from the sign-in page", secret: true, text: $input)
      }
    }

    @ViewBuilder private var progress: some View {
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Text(NativeStrings.text(auth.flowId == nil ? "Another window or device is signing in right now."
          : auth.phase == "starting" ? "Starting the sign-in…" : "Checking your sign-in…"))
      }
      // Only a start that hangs says more than that it starts.
      if auth.phase == "starting", let hint = auth.message, !hint.hasPrefix("Starting"), hint != "Checking credentials." { note(hint) }
    }

    private func note(_ text: String) -> some View {
      Text(AgentSignInReasons.text(text)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func entry(_ label: String, secret: Bool, text: SwiftUI.Binding<String>) -> some View {
      let label = NativeStrings.text(label)
      return VStack(alignment: .leading, spacing: 5) {
        Text(label).fontWeight(.semibold)
        Group {
          if secret { SecureField("", text: text) } else { TextField("", text: text) }
        }
        .textFieldStyle(.roundedBorder).accessibilityLabel(label).onSubmit(submit)
      }.frame(maxWidth: 390, alignment: .leading)
    }

    private var complete: Bool {
      func filled(_ text: String) -> Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
      return asked.isEmpty ? filled(input) : asked.allSatisfy { filled(fields[$0.name, default: ""]) }
    }

    private func submit() {
      guard complete, !model.busy else { return }
      if asked.isEmpty { model.complete(input.trimmingCharacters(in: .whitespacesAndNewlines)) }
      else { model.reply(.credentials(fields.mapValues { $0.trimmingCharacters(in: .whitespacesAndNewlines) })) }
    }

    private func openPage() {
      if interaction?.requiresConsent == true { model.reply(.browser(true)) { model.openPage() } } else { model.openPage() }
    }
  }

  /// A code that the person enters on the page. The page opens with the press that copies the code.
  struct DeviceCodeForm: View {
    let code: String
    let page: URL?
    let problem: Bool
    let style: Style?
    let embedded: Bool
    let open: () -> Void

    var body: some View {
      if let page {
        Text(said(AgentSignInWords.device, page.host() ?? "")).fixedSize(horizontal: false, vertical: true)
        Text(verbatim: code).font(.system(.title2, design: .monospaced)).textSelection(.enabled)
        if problem { SignInProblem(text: AgentSignInWords.notOpened) }
        HStack {
          SignInMainButton(title: "Copy code and open page", style: style, embedded: embedded) {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(code, forType: .string)
            open()
          }
          CopyLinkButton(page: page)
        }
      } else {
        SignInProblem(text: AgentSignInWords.unsafe)
      }
    }
  }

  struct SignInProblem: View {
    let text: String
    var body: some View {
      Text(AgentSignInReasons.text(text)).foregroundStyle(Color(nsColor: .systemRed)).fixedSize(horizontal: false, vertical: true)
    }
  }

  private struct CopyLinkButton: View {
    let page: URL
    var copied: () -> Void = {}
    @State private var done = false
    var body: some View {
      Button(NativeStrings.text(done ? "Copied" : "Copy link")) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(page.absoluteString, forType: .string)
        done = true
        copied()
      }
    }
  }

  private struct SignInMainButton: View {
    let title: String
    let style: Style?
    let embedded: Bool
    let action: () -> Void
    var body: some View {
      if embedded { Button(NativeStrings.text(title), action: action).buttonStyle(SoftButtonStyle(style: style, primary: true)) }
      else { Button(NativeStrings.text(title), action: action).buttonStyle(.borderedProminent) }
    }
  }
#endif
