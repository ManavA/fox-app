import AppKit
import FoxKit

/// A header or a variable. The value of a saved secret never leaves its computer, so it shows empty here.
struct ToolVariable {
  var name = "", value = "", secret = true
  var savedAs: String?
  var keepsValue: Bool { savedAs != nil && value.isEmpty }

  init() {}
  init(_ json: JSONValue) {
    name = json["name"]?.string ?? ""
    secret = json["sensitive"]?.bool == true || json["valueRedacted"]?.bool == true
    let stored = json["value"]?.string ?? ""
    if secret {
      if !stored.isEmpty || json["valueRedacted"]?.bool == true { savedAs = name }
    } else {
      value = stored
    }
  }

  func json(of server: String) -> JSONValue {
    let name = name.trimmingCharacters(in: .whitespaces)
    guard keepsValue, let savedAs else { return .object(["name": .string(name), "value": .string(value), "sensitive": .bool(secret)]) }
    var fields: [String: JSONValue] = ["name": .string(name), "value": .string(""), "sensitive": .bool(true), "valueRedacted": .bool(true)]
    if savedAs != name { fields["storedAs"] = .object(["server": .string(server), "variable": .string(savedAs)]) }
    return .object(fields)
  }
}

@MainActor struct ToolDraft {
  var name = "", web = true, target = "", arguments = [String](), variables = [ToolVariable]()
  var client = "", secret = "", issuer = "", tokens = "", savedSecret = false
  var hiddenIssuer = false, hiddenTokens = false

  init(_ name: String = "", _ transport: JSONValue? = nil) {
    self.name = name
    guard let transport else { return }
    web = transport["type"]?.string == "http"
    target = transport[web ? "url" : "command"]?.string ?? ""
    if web, Self.hasPrivateURLParts(target) { target = "" }
    arguments = transport["args"]?.elements.compactMap(\.string) ?? []
    variables = transport[web ? "headers" : "env"]?.elements.map(ToolVariable.init) ?? []
    let sign = transport["oauth"]
    client = sign?["clientId"]?.string ?? ""
    issuer = sign?["issuer"]?.string ?? ""
    tokens = sign?["tokenEndpoint"]?.string ?? ""
    hiddenIssuer = Self.hasPrivateURLParts(issuer)
    hiddenTokens = Self.hasPrivateURLParts(tokens)
    if hiddenIssuer { issuer = "" }
    if hiddenTokens { tokens = "" }
    let stored = sign?["clientSecret"]
    savedSecret = stored?["valueRedacted"]?.bool == true || stored?["value"]?.string?.isEmpty == false
  }

  private static func urlParts(_ address: String) -> URLComponents? {
    URLComponents(string: address.replacing(#/\$\{[^}]*\}/#, with: "0"))
  }

  static func hasPrivateURLParts(_ address: String) -> Bool {
    if let parts = urlParts(address) {
      return parts.user != nil || parts.password != nil || parts.query != nil || parts.fragment != nil
    }
    if address.contains("?") || address.contains("#") { return true }
    guard let scheme = address.range(of: "://") else { return false }
    return address[scheme.upperBound...].prefix { $0 != "/" }.contains("@")
  }

  func secretsLost(from original: ToolDraft) -> Set<String> {
    let kept = web == original.web ? Set(variables.filter(\.keepsValue).compactMap(\.savedAs)) : []
    var lost = Set(original.variables.compactMap(\.savedAs)).subtracting(kept).map { "entry:" + $0 }
    if original.savedSecret, !web || client.isEmpty || !secret.isEmpty { lost.append("oauth") }
    return Set(lost)
  }

  private static func isWeb(_ address: String) -> Bool {
    if address.range(of: #"^\$\{[^}]+\}(?:/[^?#]*)?$"#, options: .regularExpression) != nil { return true }
    guard let parts = urlParts(address) else { return false }
    return ["http", "https"].contains(parts.scheme?.lowercased()) && parts.host?.isEmpty == false
  }

  func problem(taken: Set<String>) -> String? {
    guard name.range(of: #"^[a-z][a-z0-9_-]*$"#, options: .regularExpression) != nil, name.count <= 48,
      name != "t3-code", name != "t3-code-direct"
    else { return "Start the name with a lowercase letter. Use up to 48 letters, numbers, hyphens or underscores." }
    if taken.contains(name) { return "Fox already has a server with this name." }
    if web, [target, issuer, tokens].contains(where: Self.hasPrivateURLParts)
      || !client.isEmpty && (hiddenIssuer && issuer.isEmpty || hiddenTokens && tokens.isEmpty) {
      return "Use an address without a user, password, query or fragment."
    }
    if web, !Self.isWeb(target) { return "Enter an address that starts with http:// or https://." }
    if !web, target.isEmpty { return "Enter the command Fox should run." }
    if web, !client.isEmpty, [issuer, tokens].contains(where: { !$0.isEmpty && !Self.isWeb($0) }) {
      return "Enter an address that starts with http:// or https://."
    }
    if web, client.isEmpty, ![secret, issuer, tokens].allSatisfy(\.isEmpty) { return "Enter the client ID." }
    var seen = Set<String>()
    for variable in variables {
      let name = variable.name.trimmingCharacters(in: .whitespaces)
      guard !name.isEmpty, !name.contains(where: { $0.isWhitespace || $0 == "=" || $0 == ":" }) else { return "Give every entry a name without spaces." }
      guard seen.insert(web ? name.lowercased() : name).inserted else { return NativeStrings.format("%@ is there twice.", name) }
      if variable.secret, variable.value.isEmpty, !variable.keepsValue { return NativeStrings.format("Enter a value for %@, or remove it.", name) }
    }
    return nil
  }

  var transport: JSONValue {
    let list = JSONValue.array(variables.map { $0.json(of: name) })
    guard web else {
      return .object(["type": .string("stdio"), "command": .string(target), "env": list,
        "args": .array(arguments.map(JSONValue.string))])
    }
    var fields: [String: JSONValue] = ["type": .string("http"), "url": .string(target), "headers": list]
    if !client.isEmpty {
      var sign: [String: JSONValue] = ["clientId": .string(client)]
      if !issuer.isEmpty { sign["issuer"] = .string(issuer) }
      if !tokens.isEmpty { sign["tokenEndpoint"] = .string(tokens) }
      if !secret.isEmpty { sign["clientSecret"] = .object(["value": .string(secret), "sensitive": .bool(true)]) }
      else if savedSecret { sign["clientSecret"] = .object(["value": .string(""), "sensitive": .bool(true), "valueRedacted": .bool(true)]) }
      fields["oauth"] = .object(sign)
    }
    return .object(fields)
  }
}

/// The headers or variables of a server, one line each.
final class ToolVariableList: Surface {
  private weak var form: SettingsForm?
  private let style: Style
  private(set) var variables: [ToolVariable]
  private var otherVariables: [ToolVariable] = []
  private(set) var web: Bool
  var resized: () -> Void = {}
  var tall: CGFloat { CGFloat(variables.count) * 34 + 30 }
  private var fields: [(name: NSTextField, value: NSTextField)] = []

  init(_ form: SettingsForm, _ style: Style, _ variables: [ToolVariable], web: Bool) {
    (self.form, self.style, self.variables, self.web) = (form, style, variables, web)
    super.init(frame: .zero)
    build()
  }
  required init?(coder: NSCoder) { fatalError() }

  func show(web: Bool) {
    guard self.web != web else { return }
    read()
    swap(&variables, &otherVariables)
    self.web = web
    build()
    resized()
  }

  func clearValues() {
    fields.forEach { $0.value.stringValue = "" }
    variables.removeAll()
    otherVariables.removeAll()
  }

  func read() {
    for (index, row) in fields.enumerated() where variables.indices.contains(index) {
      variables[index].name = row.name.stringValue
      variables[index].value = row.value.stringValue
    }
  }

  private func change(_ edit: (inout [ToolVariable]) -> Void) {
    read()
    edit(&variables)
    build()
    resized()
  }

  private func build() {
    guard let form else { return }
    subviews.forEach { $0.removeFromSuperview() }
    fields = []
    let width = form.dialog.contentWidth, text = form.dialog.text
    for (index, variable) in variables.enumerated() {
      let y = CGFloat(index) * 34, number = String(index + 1)
      let name = form.input(NativeStrings.format("Name %@", number), value: variable.name)
      name.placeholderString = text("Name")
      let value = form.input(NativeStrings.format("Value %@", number), value: variable.value, secure: variable.secret)
      value.placeholderString = text(variable.keepsValue ? "Saved" : "Value")
      let secret = NSButton(checkboxWithTitle: text("Secret"), target: nil, action: nil)
      secret.font = style.font(-2)
      secret.image = NSImage(systemSymbolName: "circle", accessibilityDescription: nil)
      secret.alternateImage = NSImage(systemSymbolName: "checkmark.circle.fill", accessibilityDescription: nil)
      secret.state = variable.secret ? .on : .off
      secret.isEnabled = variable.savedAs == nil
      secret.setAccessibilityLabel(NativeStrings.format("Secret %@", number))
      secret.target = self
      secret.action = #selector(toggle(_:))
      secret.tag = index
      let remove = style.button("", "minus.circle") { [weak self] in self?.change { $0.remove(at: index) } }
      remove.isBordered = false
      remove.setAccessibilityLabel(NativeStrings.format("Remove %@", variable.name.isEmpty ? number : variable.name))
      let nameWidth = floor(width * 0.31)
      put(name, 0, y, nameWidth, 28)
      put(value, nameWidth + 6, y, width - nameWidth - 130, 28)
      put(secret, width - 116, y + 4, 86, 20)
      put(remove, width - 26, y + 2, 24, 24)
      fields.append((name, value))
    }
    let add = SoftButton(text(web ? "Add header" : "Add variable"), .second, style: style, height: 24) { [weak self] in
      guard let self else { return }
      change { $0.append(.init()) }
      window?.makeFirstResponder(fields.last?.name)
    }
    put(add, 0, CGFloat(variables.count) * 34, min(width, ceil(add.intrinsicContentSize.width)), 24)
  }

  @objc private func toggle(_ sender: NSButton) { change { $0[sender.tag].secret = sender.state == .on } }
}

private final class ToolArgumentList: Surface {
  private weak var form: SettingsForm?
  private let style: Style
  private var fields: [NSTextView] = []
  private var entries: [String]
  var values: [String] { fields.map(\.string) }
  var tall: CGFloat { 52 + CGFloat(entries.count) * 48 }

  init(_ form: SettingsForm, _ style: Style, _ entries: [String]) {
    (self.form, self.style, self.entries) = (form, style, entries)
    super.init(frame: .zero)
    build()
  }
  required init?(coder: NSCoder) { fatalError() }

  private func build() {
    guard let form else { return }
    subviews.forEach { $0.removeFromSuperview() }
    fields.removeAll()
    let width = form.dialog.contentWidth
    let title = style.label(form.dialog.text("Arguments"), -1, style.muted, .medium)
    put(title, 0, 0, width, 19)
    for (index, value) in entries.enumerated() {
      let label = NativeStrings.format("Argument %@", String(index + 1))
      let (frame, field) = form.multilineInput(label, value: value, width: width - 32, height: 42)
      let y = 22 + CGFloat(index) * 48
      put(frame, 0, y, width - 32, 42)
      let remove = style.button("", "minus.circle") { [weak self] in
        guard let self else { return }
        entries = values
        entries.remove(at: index)
        build()
        self.form?.resize(self, to: tall)
      }
      remove.isBordered = false
      remove.setAccessibilityLabel(NativeStrings.format("Remove %@", label))
      put(remove, width - 26, y + 8, 24, 24)
      fields.append(field)
    }
    let add = SoftButton(form.dialog.text("Add argument"), .second, style: style, height: 24) { [weak self] in
      guard let self else { return }
      entries = values + [""]
      build()
      self.form?.resize(self, to: tall)
      window?.makeFirstResponder(fields.last)
    }
    put(add, 0, 22 + CGFloat(entries.count) * 48, min(width, ceil(add.intrinsicContentSize.width)), 24)
  }
}

extension Settings {
  /// Adds a server, or changes the one named `name`.
  func editTool(_ host: HostPage, _ name: String? = nil, config: JSONValue? = nil, project: String? = nil) {
    guard let window, window.attachedSheet == nil, let computer = host.target, let server = computer.host,
      host.can("providers:manage"), host.can() else { return }
    let previous = config?["transport"]
    let original = ToolDraft(name ?? "", previous)
    var draft = original
    let style = workspace.s
    let width = max(360, min(520, window.contentView?.bounds.width ?? 520))
    let form = SettingsForm(style, title: name.map { NativeStrings.format("Edit %@", $0) } ?? "Add server",
      verb: name == nil ? "Add server" : "Save", language: workspace.p.language, width: width)
    let title = name == nil ? form.field("Name") : nil
    let kinds = ["HTTP server", "Command server"].map(form.dialog.text)
    let kind = Choice(form.dialog.text("Type"), kinds, kinds[draft.web ? 0 : 1]) { _ in }
    form.add("Type", kind, height: 28)
    let target = form.field("URL or command", value: draft.target)
    let hiddenTarget = draft.web && previous?["url"]?.string.map(ToolDraft.hasPrivateURLParts) == true
    if hiddenTarget { target.placeholderString = form.dialog.text("Address hidden") }
    let arguments = ToolArgumentList(form, style, draft.arguments)
    form.block(arguments, height: arguments.tall)
    let list = ToolVariableList(form, style, draft.variables, web: draft.web)
    form.block(list, height: list.tall)
    list.resized = { [weak list, weak form] in if let list, let form { form.resize(list, to: list.tall) } }
    var discard = false, proposedLoss = Set<String>()
    let clear = form.dialog.option(form.dialog.text("Remove saved secrets"), detail: nil, on: false) { discard = $0 }
    let signOut = form.dialog.option(form.dialog.text("Sign out"), detail: nil, on: false) { discard = $0 }
    clear.isHidden = true
    signOut.isHidden = true
    form.note(form.dialog.text("A secret stays on that computer and is not shown again. Write ${NAME} to use a variable of the computer instead.")
      .replacing("${", with: "$\u{2060}{"))
    let eagerNow = project.flatMap { _ in config?["eager"]?.bool }
      ?? (host.settings["eagerMcpServers"]?.elements.contains(.string(name ?? "")) == true)
    var eager = eagerNow
    let early = form.dialog.option(form.dialog.text("Start with every session"), detail: nil, on: eager) { eager = $0 }
    early.toolTip = form.dialog.text("For a server that watches files or opens a port. The others start when an agent first uses them.")
    let modes = ["Automatic", "Custom"].map(form.dialog.text)
    let mode = Choice(form.dialog.text("Sign-in method"), modes, modes[draft.client.isEmpty ? 0 : 1]) { _ in }
    let modeRow = form.add("Sign-in method", mode, height: 28)
    let client = form.field("Client ID", value: draft.client)
    let secret = form.field("Client secret", secure: true)
    secret.placeholderString = draft.savedSecret ? form.dialog.text("Saved") : nil
    let issuer = form.field("Issuer address, if it has one", value: draft.issuer)
    let tokens = form.field("Token address, if it has one", value: draft.tokens)
    if draft.hiddenIssuer { issuer.placeholderString = form.dialog.text("Address hidden") }
    if draft.hiddenTokens { tokens.placeholderString = form.dialog.text("Address hidden") }
    let policy = host.scope.configs[computer.id]?.managedPolicy
    let arrange = { [weak form, weak kind, weak mode, weak modeRow, weak arguments, weak client, weak secret, weak issuer, weak tokens] in
      let web = kind?.indexOfSelectedItem == 0
      arguments?.isHidden = web
      early.isHidden = web || policy?.locks("eagerMcpServers") == true
      modeRow?.isHidden = !web
      [client, secret, issuer, tokens].forEach { $0?.superview?.isHidden = !web || mode?.indexOfSelectedItem != 1 }
      form?.dialog.layout()
    }
    var otherTarget = ""
    kind.choose = { [weak list, weak kind] _ in
      guard let list, let kind else { return }
      let web = kind.indexOfSelectedItem == 0
      if list.web != web {
        let previous = target.stringValue
        target.stringValue = otherTarget
        target.placeholderString = web && hiddenTarget ? NativeStrings.text("Address hidden") : nil
        otherTarget = previous
        discard = false
        clear.state = .off
        signOut.state = .off
        clear.isHidden = true
        signOut.isHidden = true
        proposedLoss.removeAll()
        list.show(web: web)
      }
      arrange()
    }
    mode.choose = { _ in arrange() }
    let taken = Set(Self.toolConfigs(host.settings, project).keys).subtracting([name].compactMap { $0 })
    form.present(on: window, busy: "Saving…", check: {
      let clean = { (field: NSTextField) in field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }
      list.read()
      if let title { draft.name = clean(title) }
      draft.web = kind.indexOfSelectedItem == 0
      draft.target = clean(target)
      draft.arguments = arguments.values
      draft.variables = list.variables
      let custom = draft.web && mode.indexOfSelectedItem == 1
      (draft.client, draft.secret, draft.issuer, draft.tokens) = custom
        ? (clean(client), secret.stringValue, clean(issuer), clean(tokens)) : ("", "", "", "")
      if let problem = draft.problem(taken: taken) { return problem }
      if custom, draft.client.isEmpty { return "Enter the client ID." }
      let secrets = draft.secretsLost(from: original)
      let leavesAddress = previous?["type"]?.string == "http" && (!draft.web || previous?["url"]?.string != draft.target)
      let loss = leavesAddress ? secrets.union(["sign-out"]) : secrets
      if !loss.isEmpty, !discard || loss != proposedLoss {
        if loss != proposedLoss {
          discard = false
          clear.state = .off
          signOut.state = .off
        }
        proposedLoss = loss
        clear.isHidden = secrets.isEmpty
        signOut.isHidden = !secrets.isEmpty
        let projectName = computer.shell.projects.first { $0.id == project }?.name
        let object = [draft.name, projectName ?? project].compactMap { $0 }.joined(separator: ", ")
        if secrets.isEmpty { return NativeStrings.format("Sign out of %1$@ on %2$@?", object, computer.label) }
        let names = secrets.sorted().map {
          $0 == "oauth" ? NativeStrings.text("Client secret") : String($0.dropFirst("entry:".count))
        } + (leavesAddress ? [NativeStrings.text("Sign out")] : [])
        return NativeStrings.format("Remove saved secrets from %1$@ on %2$@?", object, computer.label)
          + "\n" + names.joined(separator: ", ")
      }
      return nil
    }, work: { [weak self] in
      guard let self else { return }
      try self.requireToolAccess(computer)
      let name = draft.name
      try await Self.checkToolLock(name, on: server)
      let settings = try await server.projectSettingsRequest("server.getSettings", [:]).fields
      let current = Self.toolConfigs(settings, project)[name]
      if previous != nil {
        guard let current, current["transport"] != nil else { throw FoxClientError.rejected("This server was removed on another device.") }
        guard current["transport"] == previous else { throw FoxClientError.rejected("This server changed. Reopen it to edit.") }
      } else if current != nil {
        throw FoxClientError.rejected("Fox already has a server with this name.")
      }
      try self.requireToolAccess(computer)
      try Task.checkCancellation()
      var next = current?.fields ?? ["enabled": .bool(true)]
      next["transport"] = draft.transport
      let starts = !draft.web && eager != eagerNow
      if starts, project != nil { next["eager"] = .bool(eager) }
      var patch = Self.toolPatch(name, .object(next), project: project)
      if starts, project == nil { patch["setMcpServerEager"] = .object(["name": .string(name), "eager": .bool(eager)]) }
      if previous?["type"]?.string == "http", !draft.web || previous?["url"]?.string != draft.target {
        try await Self.signOutTool(name, project: project, on: server)
      }
      _ = try await server.projectSettingsRequest("server.updateSettings", ["patch": .object(patch)])
    }, onEnd: {
      secret.stringValue = ""
      draft.secret = ""
      draft.variables.removeAll()
      list.clearValues()
    }, done: { [weak self, weak rows = host.rows] in
      if let rows { self?.loadHostPage(rows, forced: true) }
    })
    arrange()
  }
}
