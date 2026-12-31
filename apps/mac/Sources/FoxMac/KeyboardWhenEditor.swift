import AppKit
import FoxKit

struct KeyboardWhenExpression {
  typealias Condition = SettingsKeybindings.Condition

  private var tokens: [String]
  private var index = 0
  private var token: String? { tokens.indices.contains(index) ? tokens[index] : nil }

  static func isValid(_ source: String) -> Bool {
    source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || parse(source) != nil
  }

  static func parse(_ source: String) -> Condition? {
    let tokenizer = /\s+|&&|\|\||[!()]|[A-Za-z_][A-Za-z0-9_.:-]*|./
    let tokens = source.matches(of: tokenizer).map { String($0.output) }.filter { !$0.allSatisfy(\.isWhitespace) }
    guard tokens.count <= 256 else { return nil }
    var parser = Self(tokens: tokens)
    guard let result = parser.disjunction(), parser.token == nil else { return nil }
    return result
  }

  private mutating func take(_ expected: String) -> Bool {
    guard token == expected else { return false }
    index += 1
    return true
  }

  private mutating func disjunction() -> Condition? {
    guard var result = conjunction() else { return nil }
    while take("||") {
      guard let right = conjunction() else { return nil }
      result = .or(result, right)
    }
    return result
  }

  private mutating func conjunction() -> Condition? {
    guard var result = unary() else { return nil }
    while take("&&") {
      guard let right = unary() else { return nil }
      result = .and(result, right)
    }
    return result
  }

  private mutating func unary() -> Condition? {
    if take("!") { return unary().map(Condition.not) }
    if take("(") {
      guard let result = disjunction(), take(")") else { return nil }
      return result
    }
    guard let token, token.wholeMatch(of: /[A-Za-z_][A-Za-z0-9_.:-]*/) != nil else { return nil }
    index += 1
    return .identifier(token)
  }
}

private extension SettingsKeybindings.Condition {
  var identifiers: [String] {
    switch self {
    case .identifier(let name): [name]
    case .not(let child): child.identifiers
    case .and(let left, let right), .or(let left, let right): left.identifiers + right.identifiers
    }
  }
}

final class KeyboardWhenEditor: Surface, NSTextFieldDelegate {
  typealias Condition = SettingsKeybindings.Condition
  let style: Style
  let expression: NSTextField
  let status: NSTextField
  let tree = Surface()
  let scroll = OverlayScroll()
  var changed: ((String) -> Void)?
  var resized: ((NSSize) -> Void)?
  private let width: CGFloat = 525
  private let defaultCondition: Condition = .identifier("terminalFocus")

  init(style: Style, expression: String) {
    self.style = style
    self.expression = NSTextField(string: expression)
    status = style.label("", -2, style.muted)
    super.init(frame: NSRect(x: 0, y: 0, width: 525, height: 160))
    paint(style.panel)
    let input = self.expression
    input.delegate = self
    input.font = style.font(-2, .regular, mono: true)
    input.placeholderString = "Always"
    input.isBezeled = false
    input.drawsBackground = false
    input.focusRingType = .none
    input.textColor = style.text
    input.paint(style.settingsControlFill, style.corner(6), style.settingsContrastEdge)
    input.setAccessibilityLabel("When expression")
    put(style.label("When", 0, style.text, .medium), 14, 10, 150, 27)
    put(input, 14, 47, width - 28, 27)
    put(status, 14, 77, width - 28, 20)
    scroll.documentView = tree
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    addSubview(scroll)
    refresh()
  }

  required init?(coder: NSCoder) { fatalError() }

  func controlTextDidChange(_ notification: Notification) {
    changed?(expression.stringValue)
    refresh()
  }

  private func update(_ node: Condition?) {
    expression.stringValue = node?.expression ?? ""
    changed?(expression.stringValue)
    refresh()
  }

  private func refresh() {
    tree.subviews = []
    let source = expression.stringValue
    let valid = KeyboardWhenExpression.isValid(source)
    let node = KeyboardWhenExpression.parse(source)
    let unknown = Set(node?.identifiers ?? []).subtracting(KeyboardShortcutDefaults.variables).sorted()
    status.stringValue = valid
      ? (unknown.isEmpty ? "" : NativeStrings.format("Unknown name: %@", unknown.joined(separator: ", ")))
      : "Use variables with !, &&, ||, and parentheses."
    status.textColor = valid ? style.amber : style.red
    var height: CGFloat = 37
    if !valid {
      tree.put(style.label("Fix the expression above to continue editing visually.", -2, style.muted), 2, 0, width - 32, 28)
    } else {
      let add = style.button("Condition", "plus") { [weak self] in
        guard let self else { return }
        update(node.map { .and($0, defaultCondition) } ?? defaultCondition)
      }
      let group = style.button("Group", "plus") { [weak self] in
        guard let self else { return }
        let next = Condition.or(defaultCondition, .identifier("composerFocus"))
        update(node.map { .and($0, next) } ?? next)
      }
      tree.put(add, 0, 0, 100, 26)
      tree.put(group, 104, 0, 86, 26)
      if let node {
        let clear = style.button("Clear all conditions") { [weak self] in self?.update(nil) }
        tree.put(clear, 200, 0, 140, 26)
        height += render(node, x: 0, y: height, available: width - 29, root: true) { [weak self] in self?.update($0) }
      }
    }
    tree.frame.size = NSSize(width: width - 28, height: height)
    let visible = min(370, height)
    put(scroll, 14, 101, width - 28, visible)
    let size = NSSize(width: width, height: visible + 114)
    frame.size = size
    resized?(size)
  }

  private func render(_ node: Condition, x: CGFloat, y: CGFloat, available: CGFloat, root: Bool,
    change: @escaping (Condition?) -> Void
  ) -> CGFloat {
    let parts: (Condition, Bool)
    if case .not(let child) = node { parts = (child, true) }
    else { parts = (node, false) }
    let (value, negated) = parts
    func set(_ next: Condition, negated: Bool) { change(negated ? .not(next) : next) }
    let name: String
    if case .identifier(let identifier) = value {
      name = identifier
      let options = KeyboardShortcutDefaults.variables
      let picker = Choice("When variable", options.contains(name) ? options : [name] + options, name) {
        set(.identifier($0), negated: negated)
      }
      picker.shownTitle = name
      picker.useSettingsStyle(style)
      let kind = Choice("Condition", ["Is", "Is not"], negated ? "Is not" : "Is") {
        set(value, negated: $0 == "Is not")
      }
      kind.useSettingsStyle(style)
      let controlWidth = max(105, available - 126)
      tree.put(picker, x, y, controlWidth, 26)
      tree.put(kind, x + controlWidth + 5, y, 70, 26)
      let remove = style.button("", "xmark") { change(nil) }
      remove.setAccessibilityLabel(root ? "Clear all conditions" : "Remove condition")
      tree.put(remove, x + controlWidth + 80, y, 25, 26)
      return 32
    }
    let lhs: Condition
    let rhs: Condition
    let all: Bool
    switch value {
    case .and(let left, let right): (lhs, rhs, all) = (left, right, true)
    case .or(let left, let right): (lhs, rhs, all) = (left, right, false)
    case .not(let child):
      return render(child, x: x, y: y, available: available, root: root) { change($0.map(Condition.not)) }
    case .identifier: return 0
    }
    let mode = Choice("Group operator", ["All", "Any"], all ? "All" : "Any") {
      set($0 == "All" ? .and(lhs, rhs) : .or(lhs, rhs), negated: negated)
    }
    mode.useSettingsStyle(style)
    tree.put(mode, x, y, 60, 26)
    let invert = style.button("Negate group") { set(value, negated: !negated) }
    invert.state = negated ? .on : .off
    tree.put(invert, x + 64, y, 97, 26)
    let remove = style.button("", "xmark") { change(nil) }
    remove.setAccessibilityLabel(root ? "Clear all conditions" : "Remove group and its conditions")
    tree.put(remove, x + 165, y, 25, 26)
    let inset: CGFloat = available > 215 ? 14 : 0
    let first = render(lhs, x: x + inset, y: y + 29, available: available - inset, root: false) {
      guard let left = $0 else { set(rhs, negated: negated); return }
      set(all ? .and(left, rhs) : .or(left, rhs), negated: negated)
    }
    let second = render(rhs, x: x + inset, y: y + 29 + first, available: available - inset, root: false) {
      guard let right = $0 else { set(lhs, negated: negated); return }
      set(all ? .and(lhs, right) : .or(lhs, right), negated: negated)
    }
    return 29 + first + second
  }
}
