import Foundation

package struct ComputerPlace: Codable, Equatable, Hashable, Sendable {
  package enum Kind: String, Codable, Sendable { case app, site }
  package let kind: Kind
  package let name: String
  package init(_ kind: Kind, _ name: String) { self.kind = kind; self.name = name }

  init?(_ value: String) {
    if value.trimmed.has(#"^https?://"#) {
      guard let host = ComputerWords.host(.string(value)) else { return nil }
      self.init(.site, host)
    } else {
      guard let app = ComputerWords.app(.string(value)) else { return nil }
      self.init(.app, app)
    }
  }
}

package struct ComputerAction: Codable, Equatable, Sendable {
  package enum Kind: String, Codable, Sendable {
    case open, click, type, key, scroll, drag, choose, look, read, hover, wait, list, upload
  }
  package var kind: Kind
  package var place: ComputerPlace?
  /// What the person sees on the button, link or menu.
  package var target: String?
  package var keys: String?
  /// How many characters were typed. Nil for a password field or when it is not known.
  package var count: Int?
  package init(_ kind: Kind, place: ComputerPlace? = nil, target: String? = nil, keys: String? = nil, count: Int? = nil) {
    self.kind = kind
    self.place = place
    self.target = target
    self.keys = keys
    self.count = count
  }
}

/// A pattern of the shared rules. ICU reads the same text as the web client does.
struct Pattern: @unchecked Sendable {
  private let expression: NSRegularExpression
  init(_ text: String, _ options: NSRegularExpression.Options = .caseInsensitive) {
    expression = try! NSRegularExpression(pattern: text, options: options)
  }
  func groups(_ text: String) -> [String?]? {
    guard let match = expression.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
    return (0..<match.numberOfRanges).map { Range(match.range(at: $0), in: text).map { String(text[$0]) } }
  }
  func matches(_ text: String) -> Bool {
    expression.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
  }
  func replace(_ text: String, _ with: String) -> String {
    expression.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: with)
  }
  func split(_ text: String) -> [String] {
    let whole = text as NSString
    var parts = [String](), start = 0
    for match in expression.matches(in: text, range: NSRange(location: 0, length: whole.length)) {
      parts.append(whole.substring(with: NSRange(location: start, length: match.range.location - start)))
      start = match.range.upperBound
    }
    return parts + [whole.substring(from: start)]
  }
}

extension String {
  var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
  func has(_ pattern: String) -> Bool { range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil }
  var plainName: String { replacingOccurrences(of: "_", with: "").replacingOccurrences(of: "-", with: "").lowercased() }
  /// Cut to the length that the web client counts.
  func cut(_ most: Int) -> String {
    guard utf16.count > most else { return self }
    var kept = ""
    var length = 0
    for sign in unicodeScalars {
      length += sign.utf16.count
      if length > most - 1 { break }
      kept.unicodeScalars.append(sign)
    }
    while kept.last?.isWhitespace == true { kept.removeLast() }
    return kept + "\u{2026}"
  }
}

extension JSONValue {
  var record: [String: JSONValue]? { if case .object(let fields) = self { fields } else { nil } }
  var words: String? { if case .string(let text) = self { text } else { nil } }
  var entries: [JSONValue]? { if case .array(let list) = self { list } else { nil } }
}

extension JSONValue {
  private var isPicture: Bool {
    guard let block = record, block["type"]?.words == "image" else { return false }
    let source = block["source"]?.record
    guard source == nil || source?["type"]?.words == "base64" else { return false }
    let mime = (source == nil ? block["mimeType"] : source?["media_type"])?.words?.lowercased() ?? ""
    return ["image/gif", "image/jpeg", "image/png", "image/webp"].contains(mime)
  }
  private var blocks: [JSONValue] { entries ?? record?["content"]?.entries ?? [self] }
  /// Whether the result of a Fox tool says that the call failed.
  func saysFailed(_ depth: Int = 0) -> Bool {
    guard depth <= 4 else { return false }
    switch self {
    case .string(let text):
      guard let first = text.trimmed.first, "{[".contains(first),
        let value = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) else { return false }
      return value.saysFailed(depth + 1)
    case .array(let blocks):
      return blocks.contains { block in
        let text = block.record?["text"] ?? block.record?["content"]?.record?["text"]
        return (text?.record?["text"] ?? text)?.saysFailed(depth + 1) ?? false
      }
    case .object(let fields):
      let tag = fields["_tag"]?.words
      if fields["isError"] == .bool(true) || fields["is_error"] == .bool(true) || tag?.hasSuffix("Error") == true
        || tag?.hasSuffix("Failure") == true || (fields["error"] ?? .null) != .null { return true }
      return (fields["structuredContent"] ?? fields["content"])?.saysFailed(depth + 1) ?? false
    default: return false
    }
  }
  /// What a failed call says to a person, without the wrapping of its protocol.
  func failureWords(_ depth: Int = 0) -> String? {
    guard depth <= 5 else { return nil }
    switch self {
    case .string(let text):
      let text = text.trimmed
      guard let first = text.first else { return nil }
      guard "{[".contains(first), let value = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) else { return text }
      return value.failureWords(depth + 1)
    case .array(let blocks):
      let words = blocks.compactMap { block in
        block.record == nil ? block.failureWords(depth + 1) : (block.record?["text"] ?? block.record?["content"])?.failureWords(depth + 1)
      }
      return words.isEmpty ? nil : words.joined(separator: "\n")
    case .object(let fields):
      for key in ["failed", "error", "message", "detail", "reason", "structuredContent", "content", "text"] {
        if let words = fields[key]?.failureWords(depth + 1) { return words }
      }
      return nil
    default: return nil
    }
  }

  /// The result without what only the protocol reads.
  var withoutProtocol: JSONValue {
    guard var fields = record, fields["_meta"] != nil else { return self }
    fields["_meta"] = nil
    return .object(fields)
  }

  /// How many pictures a step gave back, in the order the server serves them.
  var pictures: Int { min(8, blocks.count(where: \.isPicture)) }
  /// The same result for its details, where the picture stands above.
  var withoutPictures: JSONValue {
    guard pictures > 0 else { return self }
    if let entries { return .array(entries.filter { !$0.isPicture }) }
    guard var fields = record, let content = fields["content"]?.entries else { return .null }
    fields["content"] = .array(content.filter { !$0.isPicture })
    return .object(fields)
  }
}

enum ComputerWords {
  private static let apps = [
    "com.apple.finder": "Finder", "com.apple.dt.xcode": "Xcode", "com.apple.ical": "Calendar",
    "com.apple.mobilesms": "Messages", "com.apple.addressbook": "Contacts",
    "com.apple.systempreferences": "System Settings", "com.apple.activitymonitor": "Activity Monitor",
    "com.apple.textedit": "TextEdit", "com.apple.appstore": "App Store", "com.apple.ibooksx": "Books",
    "com.apple.iwork.pages": "Pages", "com.apple.iwork.numbers": "Numbers", "com.apple.iwork.keynote": "Keynote",
    "com.apple.quicktimeplayerx": "QuickTime Player", "com.apple.voicememos": "Voice Memos", "com.apple.tv": "TV",
    "com.google.chrome": "Chrome", "com.microsoft.edgemac": "Microsoft Edge", "com.microsoft.vscode": "VS Code",
    "com.microsoft.teams2": "Microsoft Teams", "com.tinyspeck.slackmacgap": "Slack", "com.hnc.discord": "Discord",
    "com.mitchellh.ghostty": "Ghostty", "com.googlecode.iterm2": "iTerm", "org.mozilla.firefox": "Firefox",
    "company.thebrowser.browser": "Arc", "us.zoom.xos": "Zoom",
  ]
  private static let noApp = Pattern(#"^(?:computer[ _-]?use|codex|browser|cdp|iab|desktop|screen[0-9]*|menu ?bar)$"#)
  private static let ending = Pattern(#"\.(?:app|exe|desktop)$"#)
  private static let bundle = Pattern(#"^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2,}$"#)
  private static let dashes = Pattern("[-_]+")
  private static let humps = Pattern("(?<=[a-z])(?=[A-Z][a-z])", [])
  private static let letter = Pattern(#"\p{L}"#)
  private static let lastWords: Set = ["app", "desktop", "mac", "macos", "client", "electron", "helper"]

  /// The name a person knows an app by, from its name, its id or its path.
  static func app(_ value: JSONValue?) -> String? {
    guard var name = value?.words?.trimmed, name.utf16.count <= 512 else { return nil }
    if name.contains("/") || name.contains("\\") {
      name = name.split { $0 == "/" || $0 == "\\" }.last.map(String.init) ?? ""
    }
    name = ending.replace(name, "")
    if let known = apps[name.lowercased()] { return known }
    if bundle.matches(name) {
      let parts = name.split(separator: ".").dropFirst().map(String.init)
      name = humps.replace(dashes.replace(parts.last { !lastWords.contains($0.lowercased()) } ?? parts.last!, " "), " ")
      name = name.prefix(1).uppercased() + name.dropFirst()
    }
    return name.isEmpty || name.utf16.count > 60 || noApp.matches(name) || !letter.matches(name) ? nil : name
  }

  private static let address = Pattern(#"^(?:localhost|[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+)(?::[0-9]+)?(?:[/?#]|$)"#)

  /// Only the host of an address: the rest can hold names and tokens.
  static func host(_ value: JSONValue?) -> String? {
    guard let text = value?.words?.trimmed else { return nil }
    let full: String
    if text.has("^https?://") { full = text } else if address.matches(text) { full = "http://" + text } else { return nil }
    guard let parts = URLComponents(string: full) ?? URLComponents(string: String(full.prefix { !" ?#".contains($0) })),
      var host = parts.host?.lowercased(), !host.isEmpty else { return nil }
    if let port = parts.port, port != (parts.scheme?.lowercased() == "https" ? 443 : 80) { host += ":\(port)" }
    if host.hasPrefix("www.") { host.removeFirst(4) }
    return host.isEmpty ? nil : host
  }

  private static let quoted = Pattern(
    #"(?:^text=|has-text\(|\[?(?:name|aria-label|title|placeholder|alt)[*^~$]?=)\s*["']?([^"'\])]+)"#)
  private static let selector = Pattern(#"^(?:[#.\[/*:]|//)|>>|::|\s>\s|=|^[a-z][A-Za-z0-9_-]*[.#\[:][A-Za-z0-9_-]"#, [])
  private static let tags = Pattern(
    #"^(?:a|button|input|textarea|select|div|span|form|body|main|nav|li|ul|p|img|svg|label|h[0-9]|tr|td|link|textbox|checkbox|menuitem|option|row|cell|tab|heading|searchbox|combobox)$"#, [])
  private static let index = Pattern(#"^[a-z]{0,3}[-_:]?[0-9]+$"#)
  private static let roles = Pattern(
    #"^(?:button|link|checkbox|radio|tab|menu ?item|row|cell|text ?field|text ?box|image|icon|heading|option|switch|combo ?box|pop ?up ?button)\s+(?=\S)"#)
  private static let marks = Pattern(#"^(["'“])(.+)["'”]$"#)
  private static let spaces = Pattern(#"\s+"#)
  private static let coordinate = Pattern(#"^\(?\s*x\s*[:=]"#)

  /// The words on what was pressed. Ids, numbers, coordinates and selectors are no name.
  static func label(_ value: JSONValue?) -> String? {
    guard let given = value?.words else { return nil }
    var text = spaces.replace(given, " ").trimmed
    if let name = quoted.groups(text)?[1] { text = name.trimmed } else if selector.matches(text) || tags.matches(text)
      || index.matches(text) { return nil }
    text = marks.replace(roles.replace(text, ""), "$2")
    guard letter.matches(text), !coordinate.matches(text) else { return nil }
    return text.cut(40)
  }

  private static let privateField = Pattern(
    #"pass(?:word|code|phrase|wort)|kennwort|contrase|mot de passe|senha|hasło|lösenord|пароль|密码|パスワード|비밀번호|secure|secret|\bpin\b|\botp\b|2fa|token|api.?key|cvc|cvv"#)
  static func isPrivate(_ value: String?) -> Bool { value.map(privateField.matches) ?? false }

  private static let keyNames = [
    "cmd": "Command", "command": "Command", "meta": "Command", "super": "Super", "win": "Windows",
    "mod": "Ctrl/Cmd", "controlormeta": "Ctrl/Cmd", "ctrl": "Control", "control": "Control", "alt": "Alt",
    "opt": "Option", "option": "Option", "shift": "Shift", "fn": "Fn", "enter": "Return", "return": "Return",
    "esc": "Escape", "escape": "Escape", "del": "Delete", "delete": "Delete", "backspace": "Backspace",
    "tab": "Tab", "space": "Space", "up": "Up", "down": "Down", "left": "Left", "right": "Right",
    "arrowup": "Up", "arrowdown": "Down", "arrowleft": "Left", "arrowright": "Right", "home": "Home", "end": "End",
    "pageup": "Page Up", "pagedown": "Page Down",
  ]
  private static let modifiers: Set = ["Command", "Super", "Windows", "Ctrl/Cmd", "Control", "Alt", "Option"]
  private static let keyBreaks = Pattern(#"[+\s]+|(?<=[A-Za-z0-9_][A-Za-z0-9_])-(?=.)"#)
  private static let keyPrefix = Pattern("^(?:key|digit)(?=.$)", [])
  private static let keySide = Pattern("^(control|alt|shift|super|meta)[lr]$", [])
  private static let functionKey = Pattern("^f[0-9]{1,2}$", [])

  /// A shortcut as words. One typed sign says nothing: a password can be pressed key by key.
  static func keys(_ value: JSONValue?, _ held: JSONValue? = nil) -> String? {
    let given = value?.entries ?? (value?.words == nil ? [] : [value!])
    let parts = ((held?.entries ?? []) + given).compactMap(\.words)
      .flatMap { $0.utf16.count > 1 ? keyBreaks.split($0) : [$0] }.map(\.trimmed).filter { !$0.isEmpty }
    guard (1...5).contains(parts.count) else { return nil }
    var names = [String]()
    for part in parts {
      let plain = keySide.replace(keyPrefix.replace(part.plainName, ""), "$1")
      if let known = keyNames[plain] { names.append(known) } else if functionKey.matches(plain)
        || plain.unicodeScalars.count == 1 { names.append(plain.uppercased()) } else { return nil }
    }
    if !names.contains(where: modifiers.contains), names.contains(where: { $0.unicodeScalars.count == 1 }) { return nil }
    return names.joined(separator: "-")
  }

  static let kinds: [String: ComputerAction.Kind] = {
    let groups: [(ComputerAction.Kind, String)] = [
      (.click, "click leftclick rightclick middleclick doubleclick dblclick tripleclick tap check uncheck performsecondaryaction performaction"),
      (.type, "type typetext inserttext presssequentially fill setvalue settext set paste"),
      (.key, "key press presskey presskeys keypress hotkey sendkeys shortcut"),
      (.scroll, "scroll scrollby scrollto scrollintoview scrollintoviewifneeded wheel"),
      (.drag, "drag dragto draganddrop"),
      (.choose, "select selectoption selectmenuitem menu selecttext"),
      (.look, "screenshot getscreenshot takescreenshot capturescreenshot look zoom"),
      (.read, "read getappstate getstate getwindowstate getaccessibilitytree accessibilitysnapshot snapshot ariasnapshot domsnapshot innertext textcontent gettext readtext"),
      (.open, "open launch activate focus goto navigate createbrowsertab createtab newtab openurl"),
      (.hover, "hover move mousemove movemouse"),
      (.wait, "wait waitfor waitfortext waitforselector waitforloadstate waitfortimeout"),
      (.list, "listapps apps"),
      (.upload, "upload setinputfiles"),
    ]
    var all = [String: ComputerAction.Kind]()
    for (kind, names) in groups { for name in names.split(separator: " ") { all[String(name)] = kind } }
    return all
  }()

  struct Result {
    var action: ComputerAction
    var place: ComputerPlace?
    var typed: String?
  }
  private static let labelKeys = ["on", "label", "name", "title", "element", "description", "locator", "selector"]

  /// What one call did, from its name and the arguments that are known.
  static func action(_ name: String, _ args: [JSONValue?], finder: String? = nil, secret: Bool = false) -> Result? {
    guard let kind = kinds[name] else { return nil }
    let record = args.lazy.compactMap { $0?.record }.first
    let texts = args.compactMap { $0?.words }
    let target = labelKeys.lazy.compactMap { label(record?[$0]) }.first ?? finder
    var action = ComputerAction(kind)
    switch kind {
    case .type:
      let given = ["text", "value", "content"].lazy.compactMap { record?[$0]?.words }.first
      let text = given ?? texts.last
      if name == "fill", text == nil, case .number = args.first ?? nil { return nil }
      let hidden = secret || (labelKeys + ["role", "field", "placeholder"]).contains { isPrivate(record?[$0]?.words) }
        || (given == nil && texts.count > 1 && texts.dropLast().contains(where: isPrivate))
      guard let text, !text.isEmpty else { return Result(action: action) }
      if !hidden { action.count = text.unicodeScalars.count }
      return Result(action: action, typed: text)
    case .key:
      let value = Self.present(record?["keys"]) ?? Self.present(record?["key"])
        ?? (texts.isEmpty ? args.first ?? nil : .array(texts.map(JSONValue.string)))
      action.keys = keys(value, record?["modifiers"])
    case .click:
      action.target = target ?? label(record?["text"]) ?? texts.lazy.compactMap { label(.string($0)) }.first
    case .choose:
      let path = record?["path"]?.entries
        ?? (name == "menu" ? args.compactMap { $0 }.flatMap { $0.entries ?? [$0] } : [])
      let shown = path.compactMap(label)
      if !shown.isEmpty { action.target = shown.joined(separator: " > ") }
    case .open:
      let inner = record?["target"]?.record
      var host = ([record?["url"], inner?["url"]] + texts.map { JSONValue.string($0) }).lazy.compactMap(self.host).first
      if host == nil, case .number(let port)? = inner?["port"] { host = "localhost:\(Int(port))" }
      if let host { return Result(action: action, place: .init(.site, host)) }
      if ["focus", "goto", "navigate"].contains(name) {
        return name == "focus" && args.isEmpty ? Result(action: action) : nil
      }
      return Result(action: action,
        place: app(Self.present(record?["app"]) ?? texts.first.map(JSONValue.string)).map { .init(.app, $0) })
    default: break
    }
    return Result(action: action)
  }

  private static func present(_ value: JSONValue?) -> JSONValue? { value == .null ? nil : value }
}
