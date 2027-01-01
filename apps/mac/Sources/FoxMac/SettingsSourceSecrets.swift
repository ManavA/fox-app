import AppKit
import FoxKit

enum SourceSecretRules {
  static func isSaved(_ value: JSONValue?) -> Bool { value != nil && value != .null && value != .string("") }

  static func host(_ value: String) -> String {
    value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  }

  static func linkHost(_ address: String) -> Bool {
    guard !address.isEmpty,
      let parts = URLComponents(string: "https://" + address), parts.host != nil,
      parts.user == nil, parts.password == nil, parts.path.isEmpty, parts.query == nil, parts.fragment == nil
    else { return false }
    return true
  }

  static func referenceError(_ reference: String, kind: String?) -> String? {
    guard !reference.isEmpty, reference.utf16.count <= 1024 else { return "Enter a valid secret reference." }
    guard kind == "one_password" else { return nil }
    let name = #"[A-Za-z0-9._-](?:[A-Za-z0-9 ._-]*[A-Za-z0-9._-])?"#
    let pattern = "^op://\(name)(?:/\(name)){2,3}(?:\\?[a-z-]+=[A-Za-z0-9_-]+)?$"
    return reference.range(of: pattern, options: .regularExpression) == nil
      ? "Use a 1Password reference like op://vault/item/field." : nil
  }

  static var bitbucketTokenURL: URL? {
    let scopes = ["read:user", "read:workspace", "read:repository", "write:repository", "admin:repository",
      "read:pullrequest", "write:pullrequest", "read:pipeline", "write:pipeline"].map { $0 + ":bitbucket" }
    let encoded = (try? JSONEncoder().encode(scopes)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
    var url = URLComponents(string: "https://id.atlassian.com/manage-profile/security/api-tokens")
    url?.queryItems = [.init(name: "autofillToken", value: ""), .init(name: "appId", value: "bitbucket"),
      .init(name: "selectedScopes", value: encoded), .init(name: "expiryDays", value: "30")]
    return url?.url
  }
}

@MainActor
final class SourceSecretEditor: Surface, NSTextFieldDelegate {
  let password = NSSecureTextField()
  let reference = NSTextField()
  let feedback: NSTextField
  private let style: Style
  private let secrets: [String: JSONValue]
  private let ids: [String]
  private let writable: Bool
  private let inset: CGFloat
  private var selected: String?
  private var picker: Choice?
  private var saveButton: ActionButton?
  private var checkButton: ActionButton?
  var onChange: (() -> Void)?

  var controls: [NSControl] { [password, reference, picker, saveButton, checkButton].compactMap { $0 } }

  var value: JSONValue? {
    if let selected {
      let text = reference.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard SourceSecretRules.referenceError(text, kind: secrets[selected]?.fields["kind"]?.string) == nil else { return nil }
      return .object(["provider": .string(selected), "reference": .string(text)])
    }
    let text = password.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty ? nil : .string(text)
  }

  init(style: Style, label: String, saved: JSONValue?, secrets: [String: JSONValue], writable: Bool,
    check: ((JSONValue) async -> String)?, commit: ((JSONValue, [NSControl], NSTextField) -> Void)? = nil
  ) {
    self.style = style
    self.secrets = secrets
    ids = secrets.keys.sorted()
    self.writable = writable
    inset = commit == nil ? 0 : 16
    feedback = style.label("", -2, style.muted)
    super.init(frame: .zero)
    for input in [password, reference] as [NSTextField] {
      input.font = style.font(-1)
      input.textColor = style.text
      input.backgroundColor = style.panel
      input.isEnabled = writable
      input.delegate = self
      addSubview(input)
    }
    password.setAccessibilityLabel(label)
    reference.setAccessibilityLabel(label + " reference")
    if !ids.isEmpty {
      let sourceLabels = distinctDisplayNames(["Enter manually"] + ids.map { secrets[$0]?.fields["label"]?.string ?? $0 })
      let picker = Choice("Secret source", sourceLabels, sourceLabels[0]) { [weak self] choice in
        guard let self, let index = sourceLabels.firstIndex(of: choice) else { return }
        selected = index == 0 ? nil : ids[index - 1]
        password.stringValue = ""
        reference.stringValue = ""
        changed()
      }
      picker.useSettingsStyle(style)
      picker.isEnabled = writable
      self.picker = picker
      addSubview(picker)
    }
    if let check {
      let button = style.button("Check", nil) { [weak self] in
        guard let self, let value, selected != nil else { return }
        feedback.stringValue = NativeStrings.text("Checking the secret")
        Task { [weak self] in
          let result = await check(value)
          guard let self, self.value == value else { return }
          feedback.stringValue = NativeStrings.text(result)
        }
      }
      button.isBordered = false
      button.paint(style.panel, style.corner(8), style.line)
      button.setAccessibilityLabel(NativeStrings.format("Check %@", NativeStrings.text(label)))
      checkButton = button
      addSubview(button)
    }
    if let commit {
      let button = style.button("Save", nil) { [weak self] in
        guard let self, let value else { return }
        commit(value, controls, feedback)
      }
      button.isBordered = false
      button.paint(style.panel, style.corner(8), style.line)
      button.setAccessibilityLabel(NativeStrings.format("Save %@", NativeStrings.text(label)))
      saveButton = button
      for input in [password, reference] as [NSTextField] {
        input.target = button
        input.action = #selector(ActionButton.invoke)
      }
      addSubview(button)
    }
    addSubview(feedback)
    load(saved)
  }

  required init?(coder: NSCoder) { fatalError() }

  func load(_ saved: JSONValue?) {
    selected = saved?.fields["provider"]?.string.flatMap { ids.contains($0) ? $0 : nil }
    picker?.selectItem(at: selected.flatMap { ids.firstIndex(of: $0) }.map { $0 + 1 } ?? 0)
    password.stringValue = ""
    password.placeholderString = SourceSecretRules.isSaved(saved) && selected == nil ? "Saved, type to replace" : "Not set"
    reference.stringValue = saved?.fields["reference"]?.string ?? ""
    changed()
  }

  func controlTextDidChange(_ notification: Notification) { changed() }

  private func changed() {
    password.isHidden = selected != nil
    reference.isHidden = selected == nil
    let kind = selected.flatMap { secrets[$0]?.fields["kind"]?.string }
    reference.placeholderString = kind == "one_password" ? "op://vault/item/field" : nil
    let text = reference.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    feedback.stringValue = selected != nil && !text.isEmpty ? SourceSecretRules.referenceError(text, kind: kind) ?? "" : ""
    checkButton?.isHidden = selected == nil
    checkButton?.isEnabled = writable && value != nil
    saveButton?.isEnabled = writable && value != nil
    needsLayout = true
    onChange?()
  }

  override func layout() {
    super.layout()
    var right = bounds.width - inset
    for button in [saveButton, checkButton].compactMap({ $0 }) where !button.isHidden {
      let width = max(52, button.intrinsicContentSize.width + 8)
      right -= width
      put(button, right, 0, width, 28)
      right -= 8
    }
    if let picker {
      right -= 140
      put(picker, right, 0, 140, 28)
      right -= 8
    }
    put(password, inset, 0, max(1, right - inset), 28)
    put(reference, inset, 0, max(1, right - inset), 28)
    put(feedback, inset, 32, max(1, bounds.width - 2 * inset), 18)
  }
}

@MainActor
final class SourceHostTokenEditor: Surface, NSTextFieldDelegate {
  let host = NSTextField()
  private let token: SourceSecretEditor
  private let descriptionLabel: NSTextField
  private let summary: NSTextField
  private let status: NSTextField
  private let hostLabel: NSTextField
  private let tokenLabel: NSTextField
  private let create: ActionButton
  private let remove: ActionButton
  private let save: ActionButton
  private let tokens: [String: JSONValue]
  private let writable: Bool
  private let login: SourceHostLogin
  private var address: String
  var onHostChange: ((String) -> Void)?

  init(style: Style, login: SourceHostLogin, tokens: [String: JSONValue], secrets: [String: JSONValue],
    instructions: String, summary: String, writable: Bool, initialHost: String? = nil, check: ((JSONValue) async -> String)?,
    open: @escaping (String) -> Void, save submit: @escaping (String, JSONValue, [NSControl], NSTextField) -> Void
  ) {
    self.tokens = tokens
    self.writable = writable
    self.login = login
    let initial = initialHost ?? login.domain
    address = initial
    token = SourceSecretEditor(style: style, label: "Token", saved: tokens[initial], secrets: secrets, writable: writable, check: check)
    descriptionLabel = MaskingLabel(wrappingLabelWithString: instructions)
    descriptionLabel.font = style.font(-2)
    descriptionLabel.textColor = style.muted
    self.summary = style.label(summary, -2, style.muted)
    status = style.label("", -2, style.muted)
    hostLabel = style.label("Host", -1)
    tokenLabel = style.label("Token", -1)
    create = style.button("Create a token", "arrow.up.right") {}
    remove = style.button("Remove") {}
    save = style.button("Save") {}
    super.init(frame: .zero)
    host.stringValue = initial
    host.placeholderString = login.domain
    host.delegate = self
    host.font = style.font(-1)
    host.textColor = style.text
    host.backgroundColor = style.panel
    host.isEnabled = writable
    host.setAccessibilityLabel("Host")
    create.isBordered = false
    create.settingsImageInsets = true
    create.alignment = .left
    create.setAccessibilityLabel("Create a token")
    create.run = { [weak self] in
      guard let self else { return }
      open(address.isEmpty ? login.domain : address)
    }
    for button in [remove, save] {
      button.isBordered = false
      button.paint(style.panel, style.corner(8), style.line)
    }
    save.run = { [weak self] in
      guard let self, let value = token.value, !address.isEmpty else { return }
      submit(address, value, token.controls + [host, remove, save], status)
    }
    remove.run = { [weak self] in
      guard let self, SourceSecretRules.isSaved(tokens[address]) else { return }
      submit(address, .string(""), token.controls + [host, remove, save], status)
    }
    for input in [token.password, token.reference] as [NSTextField] {
      input.target = save
      input.action = #selector(ActionButton.invoke)
    }
    for view in [descriptionLabel, create, hostLabel, tokenLabel, host, token, self.summary, status, remove, save] { addSubview(view) }
    token.onChange = { [weak self] in self?.updateButtons() }
    updateButtons()
  }

  required init?(coder: NSCoder) { fatalError() }

  func controlTextDidChange(_ notification: Notification) {
    let next = SourceSecretRules.host(host.stringValue)
    guard address != next else { return }
    address = next
    onHostChange?(next)
    status.stringValue = ""
    token.load(tokens[next])
    updateButtons()
  }

  private func updateButtons() {
    create.isEnabled = SourceSecretRules.linkHost(address.isEmpty ? login.domain : address)
    remove.isHidden = !SourceSecretRules.isSaved(tokens[address])
    remove.isEnabled = writable && !remove.isHidden
    save.isEnabled = writable && !address.isEmpty && token.value != nil
  }

  override func layout() {
    super.layout()
    let width = max(1, bounds.width - 32)
    let hostWidth = min(192, width * 0.30)
    let tokenX = 28 + hostWidth
    put(descriptionLabel, 16, 8, width, 33)
    put(create, 8, 38, 130, 23)
    put(hostLabel, 16, 62, hostWidth, 18)
    put(tokenLabel, tokenX, 62, width - hostWidth - 12, 18)
    put(host, 16, 84, hostWidth, 28)
    put(token, tokenX, 84, width - hostWidth - 12, 50)
    put(summary, 16, 128, max(1, width - 150), 18)
    put(status, 16, 147, max(1, width - 150), 18)
    put(save, bounds.width - 70, 127, 54, 26)
    put(remove, bounds.width - 143, 127, 66, 26)
  }
}
