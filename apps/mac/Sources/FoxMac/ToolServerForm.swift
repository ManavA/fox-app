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
    value = json["value"]?.string ?? ""
    secret = json["sensitive"]?.bool == true
    if json["valueRedacted"]?.bool == true { savedAs = name }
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
  var name = "", web = true, target = "", arguments = "", variables = [ToolVariable]()
  var client = "", secret = "", issuer = "", tokens = "", savedSecret = false
  private var savedArguments: [JSONValue]?

  init(_ name: String = "", _ transport: JSONValue? = nil) {
    self.name = name
    guard let transport else { return }
    web = transport["type"]?.string == "http"
    target = transport[web ? "url" : "command"]?.string ?? ""
    savedArguments = transport["args"]?.elements
    arguments = Self.lines(savedArguments)
    variables = transport[web ? "headers" : "env"]?.elements.map(ToolVariable.init) ?? []
    let sign = transport["oauth"]
    client = sign?["clientId"]?.string ?? ""
    issuer = sign?["issuer"]?.string ?? ""
    tokens = sign?["tokenEndpoint"]?.string ?? ""
    savedSecret = sign?["clientSecret"]?["valueRedacted"]?.bool == true
  }

  private static func lines(_ arguments: [JSONValue]?) -> String { (arguments ?? []).compactMap(\.string).joined(separator: "\n") }
  private static func isWeb(_ address: String) -> Bool {
    if address.hasPrefix("${") { return true }
    let filled = address.replacing(#/\$\{[^}]*\}/#, with: "0")
    guard let parts = URLComponents(string: filled) else { return false }
    return ["http", "https"].contains(parts.scheme?.lowercased()) && parts.host?.isEmpty == false
  }

  func problem(taken: Set<String>) -> String? {
    guard name.range(of: #"^[a-z][a-z0-9_-]*$"#, options: .regularExpression) != nil, name.count <= 48,
      name != "t3-code", name != "t3-code-direct"
    else { return "Start the name with a lowercase letter. Use up to 48 letters, numbers, hyphens or underscores." }
    if taken.contains(name) { return "Fox already has a server with this name." }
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
      let kept = savedArguments.flatMap { arguments == Self.lines($0) ? $0 : nil }
      return .object(["type": .string("stdio"), "command": .string(target), "env": list,
        "args": .array(kept ?? arguments.split(separator: "\n").map { .string(String($0)) })])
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
  private let form: SettingsForm
  private let style: Style
  private(set) var variables: [ToolVariable]
  var web: Bool {
    didSet {
      read()
      build()
    }
  }
  var resized: () -> Void = {}
  var tall: CGFloat { CGFloat(variables.count) * 34 + 30 }
  private var fields: [(name: NSTextField, value: NSTextField)] = []

  init(_ form: SettingsForm, _ style: Style, _ variables: [ToolVariable], web: Bool) {
    (self.form, self.style, self.variables, self.web) = (form, style, variables, web)
    super.init(frame: .zero)
    build()
  }
  required init?(coder: NSCoder) { fatalError() }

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
      put(name, 0, y, 146, 28)
      put(value, 152, y, width - 152 - 124, 28)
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

extension Settings {
  /// Adds a server, or changes the one named `name`.
  func editTool(_ host: HostPage, _ name: String? = nil, config: JSONValue? = nil, project: String? = nil) {
    guard let window, window.attachedSheet == nil, let server = host.target?.host else { return }
    var draft = ToolDraft(name ?? "", config?["transport"])
    let style = workspace.s
    let form = SettingsForm(style, title: name.map { NativeStrings.format("Edit %@", $0) } ?? "Add server",
      verb: name == nil ? "Add server" : "Save", language: workspace.p.language)
    let title = name == nil ? form.field("Name") : nil
    let kinds = ["HTTP server", "Command server"].map { form.dialog.text($0) }
    let kind = Choice("Type", kinds, kinds[draft.web ? 0 : 1]) { _ in }
    form.add("Type", kind, height: 28)
    let target = form.field("URL or command", value: draft.target)
    let arguments = form.multiline("Arguments, one per line", value: draft.arguments)
    let argumentRow = arguments.enclosingScrollView?.superview?.superview
    let list = ToolVariableList(form, style, draft.variables, web: draft.web)
    form.block(list, height: list.tall)
    list.resized = { [weak list, weak form] in if let list, let form { form.resize(list, to: list.tall) } }
    form.note(form.dialog.text("A secret stays on that computer and is not shown again. Write ${NAME} to use a variable of the computer instead.")
      .replacing("${", with: "$\u{2060}{"))
    let eagerNow = project.flatMap { _ in config?["eager"]?.bool }
      ?? (host.settings["eagerMcpServers"]?.elements.contains(.string(name ?? "")) == true)
    var eager = eagerNow
    let early = form.dialog.option(form.dialog.text("Start with every session"), detail: nil, on: eager) { eager = $0 }
    early.toolTip = form.dialog.text("For a server that watches files or opens a port. The others start when an agent first uses them.")
    let more = form.dialog.button("Use your own sign-in client") {}
    let client = form.field("Client ID", value: draft.client)
    let secret = form.field("Client secret", secure: true)
    secret.placeholderString = draft.savedSecret ? form.dialog.text("Saved") : nil
    let issuer = form.field("Issuer address, if it has one", value: draft.issuer)
    let tokens = form.field("Token address, if it has one", value: draft.tokens)
    let clientRows = [client, secret, issuer, tokens].compactMap(\.superview)
    var ownClient = !draft.client.isEmpty
    let policy = host.target.flatMap { host.scope.configs[$0.id]?.managedPolicy }
    let arrange = { [weak form, weak list] in
      let web = kind.indexOfSelectedItem == 0
      argumentRow?.isHidden = web
      early.isHidden = web || policy?.locks("eagerMcpServers") == true
      more.isHidden = !web || ownClient
      clientRows.forEach { $0.isHidden = !web || !ownClient }
      if let list, list.web != web { list.web = web }
      form?.dialog.layout()
    }
    kind.choose = { _ in arrange() }
    more.run = { ownClient = true; arrange() }
    let taken = Set((project.map { host.settings["projectSettingsOverrides"]?[$0]?["mcpServers"] } ?? host.settings["mcpServers"])?
      .fields.keys.map { $0 } ?? []).subtracting([name].compactMap { $0 })
    form.present(on: window, busy: "Saving…", check: {
      let clean = { (field: NSTextField) in field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }
      list.read()
      if let title { draft.name = clean(title) }
      draft.web = kind.indexOfSelectedItem == 0
      draft.target = clean(target)
      draft.arguments = arguments.string
      draft.variables = list.variables
      (draft.client, draft.secret, draft.issuer, draft.tokens) = (clean(client), clean(secret), clean(issuer), clean(tokens))
      return draft.problem(taken: taken)
    }, work: {
      let previous = config?["transport"]
      if let name {
        _ = try await Self.storedTool(name, project: project, on: server)
        if previous?["type"]?.string == "http", !draft.web || previous?["url"]?.string != draft.target {
          do {
            _ = try await server.projectSettingsRequest("mcpGateway.signOut", ["server": .string(name)]
              .merging(project.map { ["removingFrom": .string($0)] } ?? [:]) { $1 })
          } catch FoxClientError.unknownRequest {}
        }
      }
      let current = name == nil ? [:] : try await Self.storedTool(draft.name, project: project, on: server)
      var next: [String: JSONValue] = ["enabled": current["enabled"] ?? .bool(true), "transport": draft.transport]
      let starts = !draft.web && eager != eagerNow
      if let own = project == nil ? nil : current["eager"] { next["eager"] = own }
      if starts, project != nil { next["eager"] = .bool(eager) }
      var patch = Self.toolPatch(draft.name, .object(next), project: project)
      if starts, project == nil { patch["setMcpServerEager"] = .object(["name": .string(draft.name), "eager": .bool(eager)]) }
      _ = try await server.projectSettingsRequest("server.updateSettings", ["patch": .object(patch)])
    }, done: { [weak self] in self?.loadHostPage(host.rows, forced: true) })
    arrange()
  }
}
