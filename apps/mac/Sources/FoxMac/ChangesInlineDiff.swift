import AppKit
import FoxKit

struct ChangesDiffOptions: Codable, Equatable {
  var wrap: Bool?
  var hideWhitespace: Bool?
  var hideTests = false
  var showFileTree = false
  var scopes: [String: String]?
  var selections: [String: Selection]?
  var defaultScope: String?

  struct Selection: Codable, Equatable {
    var turn: Int?
    var commit: String?
    var commitTitle: String?
    var gitRepository: String?
    var turnRepository: String?
  }
}

final class ChangesInlineDiff: Surface {
  struct File {
    let path: String
    let added: Int
    let removed: Int
  }
  let scroll = OverlayScroll()
  let doc = DiffDocument()
  private let treeScroll = OverlayScroll()
  private let treeDoc = Surface()
  private var foldedFolders = Set<String>()
  private var hiddenTests: Surface?
  private var targets = [String: Int]()
  private(set) var items = [Item]()
  private var tops: [CGFloat] = [0]
  var changeAt: Int?
  private let pin = Surface()
  private var pinned: DiffFileHeader?
  private(set) var pinnedPath: String?
  private var texts = [String: DiffFileRows]()
  private var headers = [String: DiffFileHeader]()
  private var live = [Slot: NSView]()
  private var spare = [DiffCell]()
  private var contentWidth: CGFloat = 0
  private var heightsBuffer = [CGFloat]()
  private var tiling = false
  private var stale = true
  private var resizing = false
  private var arrangedWidth: CGFloat = 0
  private var ahead: Task<Void, Never>?
  private lazy var cellWidth = measuredCell()
  var excluded = Set<String>()
  var picking = false { didSet { if oldValue != picking { needsLayout = true } } }
  var picked: (() -> Void)?
  var pickable = Set<String>() { didSet { if picking, oldValue != pickable { needsLayout = true } } }
  var revealPath: String? { didSet { needsLayout = true } }
  var files = [File]() { didSet { needsLayout = true } }
  var patches = [String: String]()
  var collapsed = Set<String>()
  var patchErrors = [String: String]()
  var diagnostics = [String: [Int: CapturedDiagnostic.Severity]]() {
    didSet {
      if diagnostics != oldValue {
        forgetViews()
        needsLayout = true
      }
    }
  }
  var rawPatch = ""
  var showTests: (() -> Void)?
  var discard: ((String) -> Void)?
  var canDiscard: (() -> Bool)?

  var context = [String: [Int: String]]()
  var contextErrors = [String: String]()
  var contextLoading = Set<String>()
  var loadContext: ((String) -> Void)?
  var contextOpened = [String: Set<Int>]()
  var draftAttachments: (() -> [Attachment])?
  var commentSection: (() -> (id: String, title: String))?
  var addComment: ((Attachment) -> Bool)?
  var lineComment: ((String, Bool, [Line], String) -> Bool)?
  var agentComment: ((String, Bool, [Line], String) -> Bool)?
  var accessory: ((String) -> PageFlow?)?
  var notes: ((String) -> [(anchor: String, view: any Fitted)])?
  var deleteComment: ((Attachment) -> Void)?
  var openFile: ((String) -> Void)?
  var clipboardPath: ((String) -> String)?
  var sentComments: (() -> [Attachment])?
  var removeSent: ((Attachment) -> Void)?
  var writing: Writing?
  var grip: Grip?
  var lastLine: (path: String, oldSide: Bool, line: Int)?
  var unsaved = [String: String]()
  var query = ""
  var matches = [Match]()
  var match: Int?
  var matchChanged: ((Int?, Int) -> Void)?

  var load: ((String) -> Void)?
  var options = ChangesDiffOptions() { didSet { if oldValue != options { needsLayout = true } } }
  var wraps: Bool { options.wrap ?? style.wordWrap }
  var split = false { didSet { if oldValue != split { needsLayout = true } } }
  var style: Style {
    didSet {
      cellWidth = measuredCell()
      texts.values.forEach { $0.forgetColours() }
      headers.removeAll()
      dropPin()
      forgetViews()
      needsLayout = true
    }
  }

  init(_ style: Style) {
    self.style = style
    super.init(frame: .zero)
    scroll.documentView = doc
    scroll.hasVerticalScroller = true
    scroll.drawsBackground = false
    scroll.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(self, selector: #selector(diffDidScroll),
      name: NSView.boundsDidChangeNotification, object: scroll.contentView)
    addSubview(scroll)
    treeScroll.documentView = treeDoc
    treeScroll.drawsBackground = false
    treeScroll.hasVerticalScroller = true
    addSubview(treeScroll)
    pin.isHidden = true
    pin.clipsToBounds = true
    pin.setAccessibilityElement(false)
    pin.setAccessibilityHidden(true)
    addSubview(pin)
  }

  override var acceptsFirstResponder: Bool { true }
  override func mouseDown(with event: NSEvent) { window?.makeFirstResponder(self) }
  override func keyDown(with event: NSEvent) {
    let step = event.charactersIgnoringModifiers == "]" ? 1 : event.charactersIgnoringModifiers == "[" ? -1 : 0
    guard step != 0, event.modifierFlags.intersection([.command, .option, .control]).isEmpty else { return super.keyDown(with: event) }
    moveChange(step)
  }

  private func dropPin() {
    pinned?.removeFromSuperview()
    pinned = nil
    pinnedPath = nil
    pin.isHidden = true
  }

  /// Keeps the name of the file on screen until the next file pushes it out.
  private func placePin() {
    let view = scroll.contentView.bounds
    guard view.minY > 0, !items.isEmpty, let index = items[...row(at: view.minY)].lastIndex(where: { if case .header = $0 { true } else { false } }),
      case .header(let file) = items[index], !collapsed.contains(file.path), tops[index + 1] - 32 < view.minY
    else { dropPin(); return }
    let look = header(file).look
    if pinnedPath != file.path || pinned?.look != look {
      dropPin()
      let made = DiffFileHeader(file, look, style: style, owner: self)
      pin.addSubview(made)
      pinned = made
      pinnedPath = file.path
    }
    let next = items[(index + 1)...].firstIndex { if case .header = $0 { true } else { false } }
    let push = next.map { min(0, tops[$0] - view.minY - 24) } ?? 0
    pin.paint(style.canvas)
    pin.isHidden = push <= -32
    put(pin, 0, 0, view.width, max(0, 33 + push))
    pinned?.place(push, view.width)
  }

  func itemTop(_ index: Int) -> CGFloat { tops[index] }
  func rowsOf(_ path: String) -> DiffFileRows? { texts[path] }
  func showItem(_ index: Int) {
    if case .header = items[index] { scrollTo(tops[index]) } else { scrollTo(tops[index] - 72) }
    tile()
  }

  required init?(coder: NSCoder) { fatalError() }
  isolated deinit { ahead?.cancel() }

  override var needsLayout: Bool { didSet { if needsLayout, !resizing { stale = true } } }

  override func setFrameSize(_ size: NSSize) {
    resizing = true
    super.setFrameSize(size)
    resizing = false
  }

  func setPatch(_ patch: String) {
    var paths = [File]()
    var chunks = [String: String]()
    var path: String?
    var lines = [String]()
    func finish() {
      guard let path else { return }
      let parsed = Self.numberedLines(lines.joined(separator: "\n"), hideWhitespace: false)
      let added = parsed.filter { $0.kind == "+" }.count
      let removed = parsed.filter { $0.kind == "-" }.count
      paths.append(.init(path: path, added: added, removed: removed))
      chunks[path] = lines.joined(separator: "\n")
    }
    for line in patch.components(separatedBy: "\n") {
      if line.hasPrefix("diff --git "), let marker = line.range(of: " b/", options: .backwards) {
        finish()
        path = String(line[marker.upperBound...])
        lines.removeAll(keepingCapacity: true)
      } else {
        lines.append(line)
      }
    }
    finish()
    files = paths
    patches = chunks
    needsLayout = true
  }

  var visibleFiles: [File] {
    options.hideTests ? files.filter { !Self.isTest($0.path) } : files
  }

  static func isTest(_ path: String) -> Bool {
    path.split(separator: "/").contains { component in
      let name = component.lowercased()
      return name == "tests" || name == "test" || name == "__tests__" || name.hasPrefix("test_")
        || name.contains(".test.") || name.contains(".spec.") || name.hasSuffix("tests.swift")
    }
  }

  func toggle(_ path: String) {
    if !collapsed.insert(path).inserted {
      collapsed.remove(path)
      if patches[path] == nil { load?(path) }
    }
    needsLayout = true
  }

  func setCollapsed(_ value: Bool) {
    let shown = visibleFiles.map(\.path)
    collapsed = value ? collapsed.union(shown) : collapsed.subtracting(shown)
    needsLayout = true
  }

  func pick(_ path: String, _ taken: Bool) {
    if taken { excluded.remove(path) } else { excluded.insert(path) }
    needsLayout = true
    picked?()
  }

  @objc private func diffDidScroll() { tile() }

  enum Item {
    case header(File)
    case code(DiffFileRows, Int)
    case gap(DiffFileRows, start: Int, count: Int, open: Bool)
    case comment(Attachment, inset: CGFloat)
    case sent(Attachment, inset: CGFloat, changed: Bool)
    case editor(inset: CGFloat)
    case note(any Fitted)
    case message(String, retry: String?)
    case raw(String, CGFloat)
  }

  private enum Slot: Hashable {
    case header(String), code(ObjectIdentifier, Int, Bool), other(Int), editor
  }

  /// The row at the top of the view, named by what it shows, so it can be found again after the diff changed.
  private struct Anchor {
    let path: String
    let line: Int?
    let offset: CGFloat
  }

  private func anchor() -> Anchor? {
    let y = scroll.contentView.bounds.minY
    guard y > 0, !items.isEmpty else { return nil }
    let index = row(at: y)
    var path: String?, line: Int?
    for item in items[...index].reversed() {
      if case .code(let text, let row) = item, path == nil { path = text.path; line = text.line(row, old: false)?.new }
      if case .header(let file) = item { path = path ?? file.path; break }
    }
    return path.map { Anchor(path: $0, line: line, offset: y - tops[index]) }
  }

  private func restore(_ anchor: Anchor) {
    guard let start = targets[anchor.path] else { return }
    var index = start
    if let line = anchor.line {
      search: for (offset, item) in items[(start + 1)...].enumerated() {
        switch item {
        case .header: break search
        case .code(let text, let row):
          guard let new = text.line(row, old: false)?.new, new >= line else { continue }
          index = start + 1 + offset
          break search
        default: continue
        }
      }
    }
    scrollTo(min(tops[index] + anchor.offset, tops[index + 1]))
  }

  private func scrollTo(_ y: CGFloat) {
    let top = min(max(0, y), max(0, doc.bounds.height - scroll.contentView.bounds.height))
    guard scroll.contentView.bounds.minY != top else { return }
    scroll.contentView.scroll(to: NSPoint(x: scroll.contentView.bounds.minX, y: top))
    scroll.reflectScrolledClipView(scroll.contentView)
  }

  private func row(at y: CGFloat) -> Int {
    var low = 0, high = max(0, items.count - 1)
    while low < high {
      let middle = (low + high + 1) / 2
      if tops[middle] <= y { low = middle } else { high = middle - 1 }
    }
    return low
  }

  override func layout() {
    super.layout()
    let treeWidth = options.showFileTree && !visibleFiles.isEmpty ? min(235, bounds.width * 0.4) : 0
    let width = max(0, bounds.width - treeWidth)
    let place = anchor()
    tiling = true
    put(scroll, 0, 0, width, bounds.height)
    put(treeScroll, width, 0, treeWidth, bounds.height)
    treeScroll.isHidden = treeWidth == 0
    scroll.hasHorizontalScroller = !wraps
    tiling = false
    guard width > 0 else { return }
    if stale || items.isEmpty || !rawPatch.isEmpty { arrange(width) } else if arrangedWidth != width { rewrap(width) }
    stale = false
    arrangedWidth = width
    tiling = true
    doc.frame = NSRect(x: 0, y: 0, width: contentWidth, height: tops.last ?? 0)
    if let place { restore(place) }
    tiling = false
    tile(prunes: true)
    if treeWidth > 0 { layOutTree(treeWidth) }
    if let revealPath, targets[revealPath] != nil {
      reveal(revealPath)
      self.revealPath = nil
    }
  }

  private func widen(_ width: CGFloat) {
    let longest = wraps ? 0 : texts.values.map(\.longest).max() ?? 0
    contentWidth = max(width, longest == 0 ? 0 : (55 + CGFloat(longest) * cellWidth) * (split ? 2 : 1))
  }

  /// A new width changes heights only.
  private func rewrap(_ width: CGFloat) {
    for case .other(let key) in live.keys { live.removeValue(forKey: .other(key))?.removeFromSuperview() }
    widen(width)
    let lane = split ? contentWidth / 2 : contentWidth
    for (index, item) in items.enumerated() {
      let height: CGFloat = switch item {
      case .code(let text, let row): text.height(row, fitting: fits(lane, text))
      case .note(let view): view.height(for: min(contentWidth - 28, 760)) + 12
      case .comment(let note, let inset): DiffCommentCard.height(note.terminalContext?.text ?? "", width: cardWidth(inset), style: style)
      case .editor(let inset): writing?.view.height(for: cardWidth(inset)) ?? 0
      case .raw(let patch, _): rawHeight(patch, contentWidth)
      default: tops[index + 1] - tops[index]
      }
      heightsBuffer.append(height)
    }
    for (index, height) in heightsBuffer.enumerated() { tops[index + 1] = tops[index] + height }
    heightsBuffer.removeAll(keepingCapacity: true)
  }

  private func cardWidth(_ inset: CGFloat) -> CGFloat {
    max(80, min(scroll.contentView.bounds.width - inset - 14, 640))
  }

  private func fits(_ lane: CGFloat, _ text: DiffFileRows) -> Int {
    wraps ? max(1, Int((lane - text.gutter - 16) / cellWidth)) : .max
  }

  private func arrange(_ width: CGFloat) {
    for case .other(let key) in live.keys { live.removeValue(forKey: .other(key))?.removeFromSuperview() }
    let shown = visibleFiles
    let section = commentSection?().id ?? "branch"
    let comments = Dictionary(grouping: (draftAttachments?() ?? []).filter {
      $0.terminalContext?.sectionId == section && $0.terminalContext?.filePath != nil
    }) { $0.terminalContext?.filePath ?? "" }
    changeAt = nil
    items.removeAll(keepingCapacity: true)
    targets.removeAll(keepingCapacity: true)
    tops.removeAll(keepingCapacity: true)
    tops.append(0)
    let paths = Set(shown.map(\.path))
    texts = texts.filter { paths.contains($0.key) && patches[$0.key] != nil }
    headers = headers.filter { paths.contains($0.key) }
    for file in shown where !collapsed.contains(file.path) {
      if let patch = patches[file.path] { rows(file.path, patch) }
    }
    widen(width)
    func add(_ item: Item, _ height: CGFloat) {
      items.append(item)
      tops.append(tops[tops.count - 1] + height)
    }
    let sent = Dictionary(grouping: (sentComments?() ?? []).filter { $0.terminalContext?.sectionId == section }) {
      $0.terminalContext?.filePath ?? ""
    }
    func addEditor(_ inset: CGFloat) { add(.editor(inset: inset), writing?.view.height(for: cardWidth(inset)) ?? 0) }
    if let writing, !paths.contains(writing.path) { addEditor(14) }
    if !rawPatch.isEmpty { add(.raw(rawPatch, width), rawHeight(rawPatch, width)) }
    for file in shown {
      let path = file.path
      targets[path] = items.count
      add(.header(file), items.isEmpty ? 32 : 40)
      if writing?.path == path, collapsed.contains(path) || texts[path] == nil { addEditor(14) }
      guard !collapsed.contains(path) else { continue }
      guard let patch = patches[path] else {
        add(.message(patchErrors[path] ?? NativeStrings.text("Loading changes…"), retry: patchErrors[path] == nil ? nil : path), 24)
        continue
      }
      guard let text = texts[path], !text.rows.isEmpty else {
        add(.raw(patch, contentWidth), rawHeight(patch, contentWidth))
        continue
      }
      let lane = split ? contentWidth / 2 : contentWidth
      let fitting = fits(lane, text)
      let cards = Dictionary(grouping: comments[path] ?? []) {
        $0.terminalContext?.rangeLabel?.components(separatedBy: " to ").last ?? ""
      }
      let inset = text.gutter + 8
      var gone = Dictionary(grouping: sent[path] ?? []) {
        $0.terminalContext?.rangeLabel?.components(separatedBy: " to ").last ?? ""
      }
      let present = gone.isEmpty ? [] : Set(text.excerpt.map { String($0.kind) + $0.text })
      func addSent(_ notes: [Attachment]) {
        for note in notes {
          let lines = note.terminalContext?.diff?.components(separatedBy: "\n") ?? []
          add(.sent(note, inset: inset, changed: lines.contains { !present.contains($0) }), 24)
        }
      }
      var known = Set<String>()
      if writing?.path == path || !gone.isEmpty { known = Set(text.rows.flatMap(Self.anchors)) }
      if let writing, writing.path == path, !known.contains(writing.anchor) { addEditor(inset) }
      for (anchor, notes) in gone where !known.contains(anchor) { addSent(notes); gone[anchor] = nil }
      let marginal = Dictionary(grouping: notes?(path) ?? [], by: \.anchor)
      for part in text.parts {
        switch part {
        case .gap(let start, let count, let open):
          add(.gap(text, start: start, count: count, open: open), 20)
        case .row(let row):
          add(.code(text, row), text.height(row, fitting: fitting))
          guard !cards.isEmpty || !marginal.isEmpty || !gone.isEmpty || writing?.path == path else { continue }
          for anchor in Self.anchors(text.rows[row]) {
            addSent(gone[anchor] ?? [])
            for card in cards[anchor] ?? [] where card != writing?.editing {
              add(.comment(card, inset: inset), DiffCommentCard.height(card.terminalContext?.text ?? "", width: cardWidth(inset), style: style))
            }
            if writing?.path == path, writing?.anchor == anchor { addEditor(inset) }
            for note in marginal[anchor] ?? [] {
              add(.note(note.view), note.view.height(for: min(contentWidth - 28, 760)) + 12)
            }
          }
        }
      }
      if patch.contains("[truncated]") || patch.contains("… truncated") {
        add(.message(NativeStrings.text("This preview exceeds the size limit. Changes shown are incomplete."), retry: nil), 24)
      }
    }
    if !query.isEmpty { refreshMatches() }
    if shown.isEmpty, options.hideTests, !files.isEmpty { addHiddenTests(width) } else { hiddenTests?.isHidden = true }
  }

  private static func anchors(_ row: DiffFileRows.Row) -> [String] {
    [row.old?.old.map { "-\($0)" }, row.new?.new.map { "+\($0)" }].compactMap { $0 }
  }

  @discardableResult func rows(_ path: String, _ patch: String) -> DiffFileRows {
    let created = patch.contains("new file mode") || patch.contains("deleted file mode") || patch.contains("--- /dev/null")
    let key = DiffFileRows.Key(patch: patch, hidesWhitespace: options.hideWhitespace == true, split: split,
      gaps: loadContext != nil && !created, opened: contextOpened[path] ?? [], source: context[path]?.count ?? -1)
    if let known = texts[path], known.key == key { return known }
    let made = DiffFileRows(path: path, key: key, source: context[path])
    texts[path] = made
    return made
  }

  private func addHiddenTests(_ width: CGFloat) {
    let row = hiddenTests ?? Surface()
    if hiddenTests == nil {
      let count = files.count
      let words = style.label(count == 1 ? "1 test file hidden" : "\(count) test files hidden", -2, style.muted)
      row.put(words, 0, 0, 125, 28)
      row.put(style.button("Show test files") { [weak self] in self?.showTests?() }, 125, 0, 92, 28)
      hiddenTests = row
    }
    row.isHidden = false
    put(row, max(0, width / 2 - 112), max(0, (bounds.height - 28) / 2), 217, 28)
  }

  /// Puts the rows on screen into place. The rows one screen above and below follow in small steps.
  private func tile(prunes: Bool = false) {
    guard !tiling, !items.isEmpty else {
      if items.isEmpty { forgetViews(); dropPin() }
      return
    }
    tiling = true
    defer { tiling = false }
    defer { placePin() }
    let view = scroll.contentView.bounds
    var first = row(at: view.minY), last = row(at: view.maxY)
    while wraps, settleHeights(first, last) {
      let settled = scroll.contentView.bounds
      let next = (row(at: settled.minY), row(at: settled.maxY))
      if next == (first, last) { break }
      (first, last) = next
    }
    let now = scroll.contentView.bounds
    let low = prunes ? first : row(at: now.minY - now.height), high = prunes ? last : row(at: now.maxY + now.height)
    var wanted = Set<Slot>()
    for index in min(low, first)...max(high, last) {
      switch items[index] {
      case .header(let file): wanted.insert(.header(file.path))
      case .code(let text, let row):
        wanted.insert(.code(ObjectIdentifier(text), row, false))
        if split { wanted.insert(.code(ObjectIdentifier(text), row, true)) }
      case .editor: wanted.insert(.editor)
      default: wanted.insert(.other(index))
      }
    }
    for (slot, view) in live where !wanted.contains(slot) {
      if slot == .editor, writing?.view === view { continue }
      live[slot] = nil
      if let cell = view as? DiffCell { cell.isHidden = true; spare.append(cell) } else { view.removeFromSuperview() }
    }
    for index in first...last { place(index) }
    for view in spare.dropFirst(120) { view.removeFromSuperview() }
    spare = Array(spare.prefix(120))
    for index in first...last {
      if case .header(let file) = items[index], patches[file.path] == nil, patchErrors[file.path] == nil,
        !collapsed.contains(file.path) { load?(file.path) }
    }
    ahead?.cancel()
    ahead = Task { [weak self] in
      while !Task.isCancelled, self?.tileAhead() == true { await Task.yield() }
    }
  }

  /// Adds a few rows near the screen. Returns `false` when one screen is ready on both sides.
  @discardableResult func tileAhead(_ limit: Int = 8) -> Bool {
    guard !tiling, !items.isEmpty else { return false }
    tiling = true
    defer { tiling = false }
    let view = scroll.contentView.bounds
    var left = limit
    func add(_ index: Int) {
      if case .code(let text, let row) = items[index] {
        if live[.code(ObjectIdentifier(text), row, false)] != nil { return }
        if wraps { _ = settleHeights(index, index) }
        left -= split ? 2 : 1
      } else if case .header(let file) = items[index] {
        if live[.header(file.path)] != nil { return }
        left -= 2
      } else {
        if isLive(index) { return }
        left -= 1
      }
      place(index)
    }
    var below = row(at: view.maxY) + 1
    while left > 0, below < items.count, tops[below] < scroll.contentView.bounds.maxY + view.height { add(below); below += 1 }
    var above = row(at: view.minY) - 1
    while left > 0, above >= 0, tops[above + 1] > scroll.contentView.bounds.minY - view.height { add(above); above -= 1 }
    return left <= 0
  }

  /// Long lines wrap where the text system says so. The place on screen stays the same.
  private func settleHeights(_ first: Int, _ last: Int) -> Bool {
    let y = scroll.contentView.bounds.minY
    let top = row(at: y), offset = y - tops[top]
    var changed: Int?
    for index in first...last {
      guard case .code(let text, let row) = items[index] else { continue }
      let lane = split ? contentWidth / 2 : contentWidth
      guard text.isEstimate(row, fitting: fits(lane, text)) else { continue }
      let height = split
        ? max(cell(text, row, old: true).measured(lane), cell(text, row, old: false).measured(lane))
        : cell(text, row, old: false).measured(lane)
      text.setHeight(height, of: row)
      let guess = tops[index + 1] - tops[index]
      guard guess != height else { continue }
      for later in (index + 1)..<tops.count { tops[later] += height - guess }
      changed = changed ?? index
    }
    guard let changed else { return false }
    for index in (changed + 1)..<items.count {
      guard tops[index] < scroll.contentView.bounds.maxY + 3 * scroll.contentView.bounds.height else { break }
      if isLive(index) { place(index) }
    }
    doc.frame.size.height = tops.last ?? 0
    if y > 0 { scrollTo(tops[top] + offset) }
    return true
  }

  private func measuredCell() -> CGFloat { ("0" as NSString).size(withAttributes: [.font: style.font(-2, mono: true)]).width }

  private func cell(_ text: DiffFileRows, _ row: Int, old: Bool) -> DiffCell {
    let slot = Slot.code(ObjectIdentifier(text), row, old)
    if let known = live[slot] as? DiffCell { return known }
    let cell = spare.popLast() ?? DiffCell()
    cell.isHidden = false
    live[slot] = cell
    if cell.superview !== doc { doc.addSubview(cell) }
    let line = text.line(row, old: old)
    let side = split ? old : text.rows[row].oldSide
    cell.show(line, oldSide: side, text: found(text, row, old: old), gutter: text.gutter,
      wraps: wraps, style: style,
      problem: side ? nil : line?.new.flatMap { diagnostics[text.path]?[$0] })
    if let number = side ? line?.old : line?.new, addComment != nil || lineComment != nil {
      let path = text.path
      cell.comments(style: style, id: "diff-comment:\(path):\(side ? "-" : "+")\(number)",
        title: "Add comment on line \(number)")
      { [weak self] in
        guard let self else { return }
        beginRange(path, oldSide: side, line: number, extends: NSEvent.modifierFlags.contains(.shift))
        endRange()
      }
      cell.grab = { [weak self] in self?.beginRange(path, oldSide: side, line: number, extends: $0) }
      cell.owner = self
    }
    mark(cell, text, row, old: old)
    return cell
  }

  private func mark(_ cell: DiffCell, _ text: DiffFileRows, _ row: Int, old: Bool) {
    let side = split ? old : text.rows[row].oldSide, line = text.line(row, old: old)
    cell.marked = isMarked(text.path, oldSide: side, side ? line?.old : line?.new) || isCurrentChange(text.path, line) ? style.accent.withAlphaComponent(0.16) : nil
  }

  func markCells() {
    for (slot, view) in live {
      guard case .code(let id, let row, let old) = slot, let cell = view as? DiffCell,
        let text = texts.values.first(where: { ObjectIdentifier($0) == id }) else { continue }
      mark(cell, text, row, old: old)
    }
  }

  func excerpt(_ path: String) -> [Line]? { texts[path]?.excerpt }
  func rowIndex(at y: CGFloat) -> Int { row(at: y) }

  /// Brings the open comment field into view.
  func showWriting() {
    guard let index = items.firstIndex(where: { if case .editor = $0 { true } else { false } }) else { return }
    let view = scroll.contentView.bounds
    if tops[index + 1] > view.maxY { scrollTo(tops[index + 1] - view.height + 8) } else if tops[index] < view.minY { scrollTo(tops[index] - 40) }
  }

  private func found(_ text: DiffFileRows, _ row: Int, old: Bool) -> NSAttributedString {
    let value = text.text(row, old: old, style: style, wraps: wraps)
    guard !query.isEmpty, value.length > 0 else { return value }
    let ranges = ChatFind.ranges(in: value.string, query: query)
    guard !ranges.isEmpty else { return value }
    let current = match.map { matches[$0] }
    let marked = NSMutableAttributedString(attributedString: value)
    for range in ranges {
      let active = current == Match(path: text.path, row: row, old: split && old && text.rows[row].new?.kind != " ", range: range)
      let color = active ? style.accent : style.amber
      marked.addAttributes([.backgroundColor: color,
        .foregroundColor: active ? style.onAccent : NSColor(rgb: 0).readable(on: [color])], range: range)
    }
    return marked
  }

  func repaintCells() {
    for (slot, view) in live {
      guard case .code = slot, let cell = view as? DiffCell else { continue }
      live[slot] = nil
      cell.isHidden = true
      spare.append(cell)
    }
    tile()
  }

  func isBelowTop(_ match: Match) -> Bool {
    guard let start = targets[match.path], tops.count > start else { return false }
    let place = items.firstIndex { if case .code(let text, let row) = $0 { text.path == match.path && row == match.row } else { false } } ?? start
    return tops[place] >= scroll.contentView.bounds.minY
  }

  private func refreshMatches() {
    let before = match.map { matches[$0] }
    collectMatches()
    match = matches.isEmpty ? nil : before.flatMap { old in
      matches.firstIndex(of: old) ?? matches.firstIndex { $0.path == old.path && $0.row >= old.row }
    } ?? 0
    matchChanged?(match, matches.count)
  }

  func showMatch() {
    guard let match, matches.indices.contains(match) else { return }
    let wanted = matches[match]
    if collapsed.remove(wanted.path) != nil { needsLayout = true }
    layoutSubtreeIfNeeded()
    guard let index = items.firstIndex(where: {
      if case .code(let text, let row) = $0 { text.path == wanted.path && row == wanted.row } else { false }
    }) else { return }
    let view = scroll.contentView.bounds
    if tops[index] < view.minY + 40 || tops[index + 1] > view.maxY - 20 { scrollTo(tops[index] - floor(view.height / 3)) }
  }

  private func place(_ index: Int) {
    let y = tops[index], height = tops[index + 1] - y
    let width = scroll.contentView.bounds.width
    switch items[index] {
    case .code(let text, let row):
      let lane = split ? contentWidth / 2 : contentWidth
      cell(text, row, old: false).place(split ? lane : 0, y, lane, height)
      if split { cell(text, row, old: true).place(0, y, lane, height) }
    case .header(let file):
      let view = header(file)
      if view.superview !== doc { doc.addSubview(view) }
      live[.header(file.path)] = view
      view.place(y + height - 32, width)
    case .editor(let inset):
      guard let view = writing?.view else { return }
      if view.superview !== doc { doc.addSubview(view) }
      live[.editor] = view
      doc.put(view, inset, y + 4, cardWidth(inset), height - 8)
    default:
      let slot = Slot.other(index)
      let view = live[slot] ?? other(items[index], index)
      live[slot] = view
      switch items[index] {
      case .note: doc.put(view, 14, y + 6, min(contentWidth - 28, 760), height - 12)
      case .gap: doc.put(view, 0, y, max(width, contentWidth), height)
      case .comment(_, let inset): doc.put(view, inset, y + 4, cardWidth(inset), height - 8)
      case .sent(_, let inset, _): doc.put(view, inset, y, cardWidth(inset), height)
      default: doc.put(view, 0, y, width, height)
      }
    }
  }

  private func isLive(_ index: Int) -> Bool {
    switch items[index] {
    case .header(let file): live[.header(file.path)] != nil
    case .code(let text, let row): live[.code(ObjectIdentifier(text), row, false)] != nil
    case .editor: live[.editor] != nil
    default: live[.other(index)] != nil
    }
  }

  private func header(_ file: File) -> DiffFileHeader {
    let patch = patches[file.path] ?? ""
    let head = patch.prefix(600)
    let marker = head.contains("new file mode") || (file.added > 0 && file.removed == 0 && head.contains("--- /dev/null"))
      ? "plus.square" : head.contains("deleted file mode") ? "minus.square"
      : head.contains("rename from ") ? "arrow.right.square" : "dot.square"
    let look = DiffFileHeader.Look(open: !collapsed.contains(file.path), picking: picking && pickable.contains(file.path),
      taken: !excluded.contains(file.path), discards: canDiscard?() ?? false, added: file.added, removed: file.removed, marker: marker)
    let known = headers[file.path]
    let view = known?.look == look ? known! : DiffFileHeader(file, look, style: style, owner: self)
    if view !== known { known?.removeFromSuperview() }
    view.accessory = accessory?(file.path)
    headers[file.path] = view
    return view
  }

  private func other(_ item: Item, _ index: Int) -> NSView {
    let width = scroll.contentView.bounds.width
    let row = Surface()
    switch item {
    case .note(let view): return view
    case .gap(let text, let start, let count, let open):
      let path = text.path
      row.paint(style.canvas.mixed(toward: style.text, amount: 0.026))
      let words = contextErrors[path] ?? (open && context[path] == nil ? NativeStrings.text("Loading…")
        : NativeStrings.text(open ? "Hide unchanged lines" : count == 1 ? "1 unchanged line" : "%@ unchanged lines")
          .replacingOccurrences(of: "%@", with: String(count)))
      let button = style.button(words, open ? "chevron.up" : "chevron.down") { [weak self] in self?.toggleGap(path, start) }
      button.imagePosition = .imageLeading
      button.alignment = .left
      button.font = style.font(-3)
      button.contentTintColor = style.muted
      button.isEnabled = !contextLoading.contains(path)
      row.put(button, 8, 0, max(0, width - 16), 20)
    case .comment(let note, _):
      return DiffCommentCard(note.terminalContext?.text ?? "", style: style, edit: { [weak self] in self?.edit(note) }) { [weak self] in
        self?.deleteComment?(note)
        self?.needsLayout = true
      }
    case .sent(let note, let inset, let changed):
      let words = NativeStrings.text(changed ? "Changed" : "Sent") + " · "
        + (note.terminalContext?.text ?? "").replacingOccurrences(of: "\n", with: " ")
      let line = style.button(words, changed ? "checkmark" : "paperplane") { [weak self] in
        self?.removeSent?(note)
        self?.needsLayout = true
      }
      line.toolTip = NativeStrings.text("Remove from here")
      line.setAccessibilityHelp(NativeStrings.text("Remove from here"))
      line.imagePosition = .imageLeading
      line.alignment = .left
      line.lineBreakMode = .byTruncatingTail
      line.font = style.font(-2)
      line.contentTintColor = changed ? style.green : style.muted
      row.put(line, 0, 0, cardWidth(inset), 24)
    case .message(let words, let retry):
      row.put(style.label(words, -2, style.muted), 12, 0, max(0, width - (retry == nil ? 24 : 76)), 24)
      if let retry {
        row.put(style.button("Retry") { [weak self] in self?.patchErrors[retry] = nil; self?.load?(retry) }, width - 62, 0, 54, 24)
      }
    case .raw(let patch, let wide):
      let label = rawLabel(patch)
      row.put(label, 12, 4, wide - 24, tops[index + 1] - tops[index] - 8)
    case .header, .code, .editor: break
    }
    return row
  }

  private func toggleGap(_ path: String, _ start: Int) {
    contextErrors[path] = nil
    if contextOpened[path]?.remove(start) == nil {
      contextOpened[path, default: []].insert(start)
      if context[path] == nil { loadContext?(path) }
    }
    needsLayout = true
  }

  private func rawLabel(_ patch: String) -> NSTextField {
    let visible = patch.trimmingCharacters(in: .whitespacesAndNewlines)
    let text = style.label(visible.isEmpty ? "No patch available for this selection." : visible, -2, style.muted)
    text.maximumNumberOfLines = 0
    text.lineBreakMode = .byCharWrapping
    return text
  }

  private func rawHeight(_ patch: String, _ width: CGFloat) -> CGFloat {
    8 + max(28, rawLabel(patch).cell?.cellSize(forBounds: NSRect(x: 0, y: 0,
      width: max(1, width - 24), height: .greatestFiniteMagnitude)).height ?? 28)
  }

  private func forgetViews() {
    live.values.forEach { $0.removeFromSuperview() }
    spare.forEach { $0.removeFromSuperview() }
    live.removeAll()
    spare.removeAll()
    hiddenTests?.removeFromSuperview()
    hiddenTests = nil
  }

  private func reveal(_ path: String) {
    if collapsed.remove(path) != nil { needsLayout = true }
    guard let index = targets[path] else { return }
    scrollTo(tops[index])
    tile()
  }

  private func layOutTree(_ width: CGFloat) {
    treeDoc.subviews = []
    treeDoc.paint(style.panel)
    var folders = Set<String>()
    var y: CGFloat = 0
    let title = style.label("Changes files", -2, style.muted, .medium)
    treeDoc.put(title, 10, y, width - 14, 30)
    y += 30
    for file in visibleFiles.sorted(by: { $0.path.localizedStandardCompare($1.path) == .orderedAscending }) {
      let components = file.path.split(separator: "/").map(String.init)
      var parent = ""
      var level = 0
      for folder in components.dropLast() {
        parent = parent.isEmpty ? folder : parent + "/" + folder
        let path = parent
        let folded = foldedFolders.contains(path)
        if folders.insert(path).inserted {
          let row = style.button(folder, folded ? "chevron.right" : "chevron.down") { [weak self] in
            guard let self else { return }
            if !foldedFolders.insert(path).inserted { foldedFolders.remove(path) }
            needsLayout = true
          }
          row.alignment = .left
          row.imagePosition = .imageLeading
          let inset = 8 + CGFloat(level) * 12
          treeDoc.put(row, inset, y, width - inset - 4, 24)
          y += 24
        }
        if folded { break }
        level += 1
      }
      guard level == components.count - 1 else { continue }
      let row = style.button(components.last ?? file.path, "doc") { [weak self] in
        self?.reveal(file.path)
      }
      row.alignment = .left
      row.imagePosition = .imageLeading
      row.setAccessibilityLabel(file.path)
      let inset = 8 + CGFloat(level) * 12
      treeDoc.put(row, inset, y, width - inset - 4, 24)
      y += 24
    }
    let rule = Surface()
    rule.paint(style.line)
    treeDoc.put(rule, 0, 0, 0.5, max(y, bounds.height))
    treeDoc.frame = NSRect(x: 0, y: 0, width: width, height: max(y, bounds.height))
  }

  struct Line {
    let kind: Character
    let old, new: Int?
    let text: String
    var hunk = 0
    var position = 0
  }

  struct Row {
    let old, new: Line?
  }

  static func wordMarks(_ old: String, _ new: String) -> (old: NSRange, new: NSRange)? {
    guard old != new else { return nil }
    let prefix = zip(old, new).prefix(while: ==).count
    let suffix = zip(old.dropFirst(prefix).reversed(), new.dropFirst(prefix).reversed())
      .prefix(while: ==).count
    guard prefix + suffix > 0 else { return nil }
    func range(_ text: String) -> NSRange {
      NSRange(text.index(text.startIndex, offsetBy: prefix)..<text.index(text.endIndex, offsetBy: -suffix), in: text)
    }
    return (range(old), range(new))
  }

  private static func pairs(_ removed: [Line], _ added: [Line]) -> [Row] {
    var remaining = added[...]
    let trimmed = added.map { $0.text.trimmingCharacters(in: .whitespaces) }
    var rows = [Row]()
    for line in removed {
      let before = line.text.trimmingCharacters(in: .whitespaces)
      var best: Int?
      var affinity = -1
      for index in remaining.indices.prefix(16) {
        let after = trimmed[index]
        let shared = zip(before, after).prefix(while: ==).count
        if shared > affinity {
          best = index
          affinity = shared
        }
        if before == after { break }
      }
      if let best {
        rows += remaining[..<best].map { Row(old: nil, new: $0) }
        rows.append(Row(old: line, new: remaining[best]))
        remaining = remaining[remaining.index(after: best)...]
      } else {
        rows.append(Row(old: line, new: nil))
      }
    }
    return rows + remaining.map { Row(old: nil, new: $0) }
  }

  static func splitRows(_ lines: [Line]) -> [Row] {
    var rows = [Row]()
    var removed = [Line](), added = [Line]()
    var hunk: Int?
    func flush() {
      rows += pairs(removed, added)
      removed.removeAll(keepingCapacity: true)
      added.removeAll(keepingCapacity: true)
    }
    for line in lines {
      if line.hunk != hunk { flush(); hunk = line.hunk }
      switch line.kind {
      case "-": removed.append(line)
      case "+": added.append(line)
      default:
        flush()
        rows.append(Row(old: line, new: line))
      }
    }
    flush()
    return rows
  }

  static func numberedLines(_ patch: String, hideWhitespace: Bool) -> [Line] {
    var lines = [Line]()
    var old = 0, new = 0, hunk = 0
    var inHunk = false
    for row in patch.split(separator: "\n", omittingEmptySubsequences: false) {
      if row.hasPrefix("@@ ") {
        inHunk = false
        let ranges = row.split(separator: " ")
        guard ranges.count > 2,
          let oldStart = ranges[1].dropFirst().split(separator: ",").first.flatMap({ Int($0) }),
          let newStart = ranges[2].dropFirst().split(separator: ",").first.flatMap({ Int($0) })
        else { continue }
        old = oldStart
        new = newStart
        hunk += 1
        inHunk = true
        continue
      }
      if row.hasPrefix("diff --git ") { inHunk = false }
      guard inHunk, let kind = row.first, " +-".contains(kind) else { continue }
      lines.append(Line(kind: kind, old: kind == "+" ? nil : old, new: kind == "-" ? nil : new,
        text: String(row.dropFirst()), hunk: hunk, position: lines.count))
      if kind != "+" { old += 1 }
      if kind != "-" { new += 1 }
    }
    guard hideWhitespace else { return lines }
    var ignoredOld = Set<Int>(), ignoredNew = Set<Int>()
    for pair in splitRows(lines) {
      guard let old = pair.old, old.kind == "-", let new = pair.new, new.kind == "+",
        old.text.filter({ !$0.isWhitespace }) == new.text.filter({ !$0.isWhitespace }),
        let before = old.old, let after = new.new
      else { continue }
      ignoredOld.insert(before)
      ignoredNew.insert(after)
    }
    return lines.filter { line in
      switch line.kind {
      case "-": return !ignoredOld.contains(line.old ?? -1)
      case "+": return !ignoredNew.contains(line.new ?? -1)
      default: return true
      }
    }
  }
}

extension ChangesInlineDiff {
  static func commentAttachment(path: String, oldSide: Bool, range: ClosedRange<Int>,
    text: String, lines: [Line], section: (id: String, title: String) = ("branch", "Branch")) -> Attachment?
  {
    let comment = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !comment.isEmpty else { return nil }
    let excerpt = lines.map { String($0.kind) + $0.text }.joined(separator: "\n")
    let side = oldSide ? "-" : "+"
    let line = range.lowerBound == range.upperBound
      ? "L\(range.lowerBound)" : "L\(range.lowerBound) to L\(range.upperBound)"
    let rangeLabel = range.lowerBound == range.upperBound
      ? "\(side)\(range.lowerBound)" : "\(side)\(range.lowerBound) to \(side)\(range.upperBound)"
    let label = "\((path as NSString).lastPathComponent) \(line)"
    let start = lines.first?.position ?? max(0, range.lowerBound - 1)
    let end = max(start, lines.last?.position ?? max(0, range.upperBound - 1))
    let record = TerminalMessageContext.Record(reviewSection: section.id, title: section.title,
      path: path, indices: start...end, rangeLabel: rangeLabel, label: label, text: comment, diff: excerpt)
    return Attachment(name: record.label, terminalContext: record)
  }
}
