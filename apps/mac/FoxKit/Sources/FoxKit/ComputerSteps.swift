import Foundation

struct WireToolIcon: Codable, Sendable {
  struct App: Codable, Sendable {
    let _tag: String?
    let appId, displayName: String?
  }
  let _tag: String?
  let pageUrl: String?
  let app: App?
}

/// What a step on the computer or in a browser did, without words.
package struct ComputerStep: Codable, Equatable, Sendable {
  package var title: String?
  package var actions = [ComputerAction]()
  package var place: ComputerPlace?
  package var places = [ComputerPlace]()
  package init(title: String? = nil, actions: [ComputerAction] = [], place: ComputerPlace? = nil, places: [ComputerPlace] = []) {
    self.title = title
    self.actions = actions
    self.place = place
    self.places = places
  }

  private static let looks: Set<ComputerAction.Kind> = [.read, .look, .wait, .list, .hover, .scroll]
  /// Whether it changed something, so that a closed group can name the last one that did.
  package var acts: Bool {
    actions.isEmpty ? title != nil : actions.contains { !Self.looks.contains($0.kind) }
  }
}

/// Reads the computer and browser steps of one chat, each with what the steps before it said.
struct ComputerStepReader: Sendable {
  private struct Context: Equatable, Sendable {
    var run: String?
    var app: ComputerPlace?
    var site: ComputerPlace?
    var variables = [String: ComputerVariable]()
    var typed = [String]()
  }
  private var context = Context()
  private var before = [String: Context]()
  private var last: String?

  mutating func read(_ item: WireItem) -> ComputerStep? {
    guard item.type == "dynamic_tool", let id = item.id else { return nil }
    var start = before[id] ?? context
    if start.run != item.runId {
      start.run = item.runId
      start.app = nil
      start.site = nil
    }
    guard let (step, after) = Self.step(item, start) else { return nil }
    if before[id] == nil || last == id {
      context = after
      last = id
    }
    before[id] = start
    return step
  }

  private static let notRecorded = "[not recorded]"

  static func isScript(_ tool: String?) -> Bool { ["js", "cua_repl.js", "node_repl.js"].contains(tool) }

  private static func isComputerScript(_ item: WireItem) -> Bool {
    guard isScript(item.toolName) else { return false }
    if item.toolName == "cua_repl.js" { return true }
    return item.input?.record?["code"]?.words?.range(of: #"\bsky\s*\.|["']@oai/sky["']"#, options: .regularExpression) != nil
  }

  private static func title(_ item: WireItem) -> String? {
    [item.input?.record?["title"]?.words, item.title].lazy.compactMap { $0?.trimmed }.first {
      let plain = $0.lowercased()
      return !plain.isEmpty && !["js", "computer use", "browser use", "run javascript"].contains(plain)
        && plain != item.toolName?.lowercased()
    }
  }

  private static func calls(_ tool: String, _ input: [String: JSONValue]) -> [(String?, JSONValue)]? {
    let whole = JSONValue.object(input)
    switch tool {
    case "computer_apps": return [(input["app"] == nil ? "listapps" : "read", whole)]
    case "computer_look": return [(input["region"] == nil && input["picture"] == nil ? "read" : "look", whole)]
    case "computer_act": return input["steps"]?.entries?.map { ($0.record?["do"]?.words, $0) } ?? []
    case "preview_act":
      return input["steps"]?.entries?.map { ($0.record?["action"]?.words, $0) } ?? [(input["action"]?.words, whole)]
    case "preview_open": return [("open", whole)]
    case "preview_navigate": return [("navigate", whole)]
    case "preview_snapshot": return [("look", whole)]
    case "preview_wait_for": return [("wait", whole)]
    default:
      let verb = String(tool.dropFirst("preview_".count))
      return tool.hasPrefix("preview_")
        && ["click", "press", "type", "hover", "select", "drag", "upload", "scroll"].contains(verb) ? [(verb, whole)] : nil
    }
  }

  private static func read(_ calls: [(String?, JSONValue)], _ given: ComputerPlace?)
    -> (actions: [ComputerAction], typed: [String], place: ComputerPlace?) {
    var actions = [ComputerAction](), typed = [String](), place = given
    for (name, input) in calls {
      guard let word = name?.plainName, !(word == "focus" && input.record?["on"] != nil),
        var done = ComputerWords.action(word == "snapshot" ? "look" : word, [input]) else { continue }
      if done.typed == notRecorded { done.action = .init(.type) } else if let text = done.typed { typed.append(text) }
      if done.action.kind == .open {
        place = done.place ?? place
        if place == nil { continue }
      }
      done.action.place = place
      actions.append(done.action)
    }
    return (actions, typed, place)
  }

  /// The window a Fox computer call ended in, when its result is at hand.
  private static func resultApp(_ output: JSONValue?, _ depth: Int = 0) -> String? {
    guard depth <= 4, let output else { return nil }
    switch output {
    case .string(let text):
      guard text.hasPrefix("{"), let value = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) else { return nil }
      return resultApp(value, depth + 1)
    case .array(let blocks): return blocks.lazy.compactMap { resultApp($0.record?["text"], depth + 1) }.first
    case .object(let fields):
      let window = fields["window"]?.record ?? fields["front"]?.record
      return ComputerWords.app(window?["app"]) ?? resultApp(fields["structuredContent"] ?? fields["content"], depth + 1)
    default: return nil
    }
  }

  private static func namedPlace(_ item: WireItem) -> ComputerPlace? {
    let icons = [item.toolIcon, item.toolSource?.icon].compactMap { $0 }
    for icon in icons where icon._tag == "website" {
      if let host = ComputerWords.host(icon.pageUrl.map(JSONValue.string)) { return .init(.site, host) }
    }
    if item.toolSurface == "browser" { return nil }
    for icon in icons where icon._tag == "native-app" {
      let name = icon.app?._tag == "app-id" ? icon.app?.appId : icon.app?.displayName
      if let app = ComputerWords.app(name.map(JSONValue.string)) { return .init(.app, app) }
    }
    guard item.toolSource?.kind == "computer" else { return nil }
    return ComputerWords.app(item.toolSource?.name.map(JSONValue.string)).map { .init(.app, $0) }
  }

  private static func holds(_ shown: String, _ text: String, _ least: Int) -> Bool {
    if shown == text { return true }
    let wanted = text.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    guard wanted.utf16.count >= least else { return false }
    let all = shown.lowercased()
    var from = all.startIndex
    while let found = all.range(of: wanted, range: from..<all.endIndex) {
      let left = found.lowerBound == all.startIndex ? nil : all[all.index(before: found.lowerBound)]
      let right = found.upperBound == all.endIndex ? nil : all[found.upperBound]
      if left.map({ $0.isLetter || $0.isNumber }) != true, right.map({ $0.isLetter || $0.isNumber }) != true { return true }
      from = all.index(after: found.lowerBound)
    }
    return false
  }

  private static func step(_ item: WireItem, _ start: Context) -> (ComputerStep, Context)? {
    let tool = FoxTool.id(item.toolName)
    let input = item.input?.record ?? [:]
    let surface = item.toolSurface ?? (item.toolSource?.kind == "integration" ? nil : item.toolSource?.kind)
    var browser = surface == "browser"
    var title: String?
    var actions: [ComputerAction], typed: [String], places: [ComputerPlace]
    var variables = start.variables
    if let tool, let calls = calls(tool, input) {
      browser = tool.hasPrefix("preview_")
      let found = read(calls, browser ? nil : ComputerWords.app(input["app"]).map { .init(.app, $0) })
      let ended = browser ? nil : resultApp(item.output)
      let end = ended.map { ComputerPlace(.app, $0) } ?? found.place
      typed = found.typed
      places = end.map { [$0] } ?? []
      actions = found.actions.map { action in
        var action = action
        action.place = action.place ?? end
        return action
      }
    } else if isScript(item.toolName) {
      guard surface != nil || isComputerScript(item) else { return nil }
      title = Self.title(item)
      let found = ComputerCodeReader.read(input["code"]?.words ?? "", start.variables)
      (actions, typed, places, variables) = (found.actions, found.typed, found.places, found.variables)
    } else {
      guard tool == nil, surface != nil else { return nil }
      var name = (item.toolName?.replacingOccurrences(of: "__", with: "/").split { "./".contains($0) }.last).map(String.init)?.plainName ?? ""
      if name.hasPrefix("browser") { name.removeFirst("browser".count) }
      let given = ["app", "appName", "application", "bundleId"].lazy.compactMap { ComputerWords.app(input[$0]) }.first
      let found = read(ComputerWords.kinds[name] == nil ? [] : [(name, .object(input))], given.map { .init(.app, $0) })
      (actions, typed, places) = (found.actions, found.typed, found.place.map { [$0] } ?? [])
    }
    let same = browser ? start.site ?? start.app : start.app ?? start.site
    let fallback = places.last ?? namedPlace(item) ?? same
    func hidden(_ text: String?) -> Bool {
      guard let text else { return false }
      return typed.contains { holds(text, $0, 3) } || start.typed.contains { holds(text, $0, 8) }
    }
    for index in actions.indices {
      if hidden(actions[index].target) { actions[index].target = nil }
      if actions[index].place == nil, actions[index].kind != .list { actions[index].place = fallback }
    }
    var used = [ComputerPlace]()
    for place in actions.compactMap(\.place) where !used.contains(where: { $0.name == place.name }) { used.append(place) }
    if used.isEmpty, let fallback { used = [fallback] }
    var after = start
    after.variables = variables
    after.typed = Array((start.typed + typed).suffix(50))
    if let place = used.last { if place.kind == .app { after.app = place } else { after.site = place } }
    return (ComputerStep(title: hidden(title) ? nil : title, actions: actions, place: used.last, places: used), after)
  }

  // MARK: Details without typed text

  private static func note(_ count: Int) -> String { "[\(count) characters]" }

  static func withoutTyped(_ item: WireItem) -> (input: JSONValue?, output: JSONValue?) {
    guard var fields = item.input?.record else { return (item.input, item.output) }
    if isScript(item.toolName), let code = fields["code"]?.words {
      let found = ComputerCodeReader.read(code)
      guard !found.spans.isEmpty || !found.typed.isEmpty else { return (item.input, item.output) }
      let signs = Array(code.unicodeScalars)
      var shown = String.UnicodeScalarView(), done = 0
      for span in found.spans.sorted(by: { $0.lowerBound < $1.lowerBound }) where span.lowerBound >= done {
        shown.append(contentsOf: signs[done..<span.lowerBound])
        shown.append(contentsOf: "\"\(note(span.count - 2))\"".unicodeScalars)
        done = span.upperBound
      }
      shown.append(contentsOf: signs[done...])
      fields["code"] = .string(String(shown))
      if let title = fields["title"]?.words { fields["title"] = .string(mask(title, found.typed)) }
      return (.object(fields), item.output.map { mask($0, found.typed) })
    }
    guard item.toolName?.has(#"(?:^|[._])(?:type|type_text|set_value|fill|preview_act|computer_act)$"#) == true else {
      return (item.input, item.output)
    }
    func hide(_ value: JSONValue) -> JSONValue {
      guard var part = value.record else { return value }
      if let verb = (part["do"] ?? part["action"])?.words, !["type", "set", "fill"].contains(verb) { return value }
      for key in ["text", "value"] {
        if let text = part[key]?.words, text != notRecorded { part[key] = .string(note(text.unicodeScalars.count)) }
      }
      return .object(part)
    }
    guard let steps = fields["steps"]?.entries else { return (hide(.object(fields)), item.output) }
    fields["steps"] = .array(steps.map(hide))
    return (.object(fields), item.output)
  }

  private static func mask(_ text: String, _ typed: [String]) -> String {
    typed.filter { $0.trimmed.utf16.count >= 3 }.sorted { $0.utf16.count > $1.utf16.count }.reduce(text) {
      $0.replacingOccurrences(of: $1, with: note($1.unicodeScalars.count))
    }
  }
  private static func mask(_ value: JSONValue, _ typed: [String]) -> JSONValue {
    switch value {
    case .string(let text): .string(mask(text, typed))
    case .array(let list): .array(list.map { mask($0, typed) })
    case .object(let fields): .object(fields.mapValues { mask($0, typed) })
    default: value
    }
  }
}
