import AppKit
import FoxKit

struct AppearanceSidebarRows {
  static let lanes = ["top", "middle", "bottom", "hidden"]
  static let titles = ["Top line", "Middle line", "Bottom line", "Hidden"]
  static let items = [
    ("title", "Title"), ("projectIcon", "Project icon"), ("projectName", "Project name"),
    ("environment", "Computer"), ("branch", "Branch"), ("terminals", "Terminals"),
    ("pullRequest", "Pull request"), ("issues", "Issues"), ("agents", "Agent"),
    ("subagents", "Running subagents"), ("time", "Time"), ("spacer", "Spacer"),
  ]
  static let defaults = [
    "top": ["projectIcon", "projectName", "spacer", "time"], "middle": ["title"],
    "bottom": ["environment:wide", "spacer", "terminals", "subagents", "pullRequest", "issues", "agents"],
    "hidden": ["branch:wide"],
  ]
  static let forms = ["title": ["truncate", "wrap"], "environment": ["wide", "compact"],
    "branch": ["wide", "compact"]]

  var values: [String: [String]]
  init(_ values: [String: [String]]? = nil) { self.values = values ?? Self.defaults }

  static func id(_ token: String) -> String { String(token.prefix { $0 != ":" }) }

  static func chipFrames(widths: [CGFloat], width: CGFloat, y: CGFloat) -> [CGRect] {
    var x: CGFloat = 3
    var top = y
    return widths.map { proposed in
      let chip = min(width - 6, proposed)
      if x + chip > width - 3 {
        x = 3
        top += 28
      }
      let frame = CGRect(x: x, y: top, width: chip, height: 25)
      x += chip + 4
      return frame
    }
  }

  static func dropIndex(at point: CGPoint, frames: [CGRect]) -> Int {
    frames.firstIndex { frame in
      point.y < frame.minY || (point.y <= frame.maxY && point.x < frame.midX)
    } ?? frames.count
  }

  mutating func move(_ token: String, from: String, index: Int, to: String, offset: Int) {
    guard Self.lanes.contains(to), (to != "hidden" || !["title", "spacer"].contains(Self.id(token))),
      var old = values[from], old.indices.contains(index), old[index] == token else { return }
    old.remove(at: index)
    values[from] = old
    var next = values[to] ?? []
    next.insert(token, at: min(next.count, max(0, offset)))
    values[to] = next
  }
}

extension Settings {
  func editSidebarAppearance() {
    guard let window else { return }
    let editor = SidebarAppearanceEditor(workspace.s, layout: AppearanceSidebarRows(workspace.p.sidebarRowLayout))
    editor.show(window) { [weak self] layout in
      self?.change { $0.sidebarRowLayout = layout.values == AppearanceSidebarRows.defaults ? nil : layout.values }
    }
  }
}

@MainActor
final class SidebarAppearanceEditor: Surface {
  private let style: Style
  private var model: AppearanceSidebarRows
  private var lane = "top"
  private var index = 0
  private var changed: ((AppearanceSidebarRows) -> Void)?
  private var several = false
  private var sampleSelection: String? = "sample-0"
  private var sampleWidth = 256
  private var sampleTitles = SidebarAppearanceEditor.titles
  private static let titles = [
    "Fix the distance function", "Summarize the field notes", "Add the elevation legend",
    "Compare the two trail routes", "Organize observations by date", "Check the map scale",
  ]
  private let laneWidth: CGFloat = 500
  private var laneFrames = [String: CGRect]()
  private var placements = [String: [CGRect]]()
  private static let tokenPasteboard = NSPasteboard.PasteboardType("com.fox.appearance-sidebar-token")
  private let destinationOutline = Surface()
  private let insertionMarker = Surface()
  let dialog: GeneralDialog

  init(_ style: Style, layout: AppearanceSidebarRows) {
    self.style = style
    self.model = layout
    dialog = GeneralDialog(style, width: 930)
    super.init(frame: NSRect(x: 0, y: 0, width: 878, height: 440))
    dialog.note("Chat rows in the side list", heading: true)
    dialog.note("Choose what each chat row shows, and where.")
    dialog.add(self, height: bounds.height)
    dialog.button("Done", primary: true, footer: true) { [weak dialog] in dialog?.close() }
    registerForDraggedTypes([Self.tokenPasteboard])
    rebuild()
  }

  func show(_ window: NSWindow, change: @escaping (AppearanceSidebarRows) -> Void) {
    changed = change
    dialog.present(on: window) { [self] in changed = nil }
  }

  private func rebuild(focusChip: Bool = false) {
    subviews = []
    var selectedChip: SidebarDragToken?
    placements.removeAll()
    laneFrames.removeAll()
    func button(_ title: String, _ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ run: @escaping () -> Void) -> ActionButton {
      let view = SoftButton(NativeStrings.text(title), .second, style: style, height: 24, action: run)
      put(view, x, y, w, 26)
      return view
    }
    put(style.label(NativeStrings.text("Layout · drag items to move them"), -3, style.muted), 3, 4, 310, 21)
    let spacer = button("+ Spacer", 426, 1, 75) { [weak self] in
      guard let self else { return }
      model.values["bottom", default: []].append("spacer")
      lane = "bottom"
      index = (model.values["bottom"]?.count ?? 1) - 1
      save()
    }
    spacer.isEnabled = model.values.values.joined().filter { $0 == "spacer" }.count < 6
    defer {
      if focusChip, let selectedChip { window?.makeFirstResponder(selectedChip) }
    }
    var y: CGFloat = 35
    for (row, location) in AppearanceSidebarRows.lanes.enumerated() {
      put(style.label(NativeStrings.text(AppearanceSidebarRows.titles[row]), -2, style.muted), 3, y, 120, 20)
      let values = model.values[location] ?? []
      let names = values.map { token in
        let id = AppearanceSidebarRows.id(token)
        return NativeStrings.text(AppearanceSidebarRows.items.first { $0.0 == id }?.1 ?? id)
      }
      let font = style.font(-3, .medium)
      let widths = names.map { max(30, ceil(($0 as NSString).size(withAttributes: [.font: font]).width) + 17) }
      let frames = AppearanceSidebarRows.chipFrames(widths: widths, width: laneWidth, y: y + 22)
      let bottom = (frames.last?.maxY ?? y + 47) + 2
      let laneFrame = CGRect(x: 0, y: y + 20, width: laneWidth, height: bottom - y - 20)
      laneFrames[location] = laneFrame
      placements[location] = frames
      let background = Surface()
      background.paint(style.text.withAlphaComponent(0.05), style.corner(8))
      put(background, laneFrame.minX, laneFrame.minY, laneFrame.width, laneFrame.height)
      if values.isEmpty && location == "hidden" {
        put(style.label(NativeStrings.text("Drop an item here to hide it."), -3, style.muted), 7, y + 24, 280, 19)
      }
      for (item, token) in values.enumerated() {
        let name = names[item]
        let view = SidebarDragToken(title: name, target: nil, action: nil)
        view.isBordered = false
        view.font = style.font(-3, .medium)
        view.contentTintColor = style.text
        view.setAccessibilityLabel(NativeStrings.format("Move %@", NativeStrings.text(name)))
        view.payload = "\(location):\(item)"
        view.run = { [weak self] in
          self?.lane = location
          self?.index = item
          self?.rebuild(focusChip: true)
        }
        view.move = { [weak self] key in self?.keyboardMove(token, from: location, at: item, key: key) }
        view.paint(style.text.withAlphaComponent(0.09), style.corner(7))
        let frame = frames[item]
        put(view, frame.minX, frame.minY, frame.width, frame.height)
        if location == lane && item == index {
          view.paint(style.hover, style.corner(7), style.accent)
          selectedChip = view
        }
      }
      y = bottom + 8
    }
    put(style.label(NativeStrings.text("A chat's status, such as Working or Done, shows in place of its time."),
      -3, style.muted), 3, y + 49, 499, 21)
    put(style.label(NativeStrings.text("Preview"), -3, style.muted), 521, 4, 151, 20)
    let mode = Choice("Preview computers", ["One computer", "Multiple computers"],
      several ? "Multiple computers" : "One computer") { [weak self] value in
      self?.several = value == "Multiple computers"
      self?.rebuild()
    }
    mode.useSettingsStyle(style)
    put(mode, 520, 27, 170, 26)
    _ = button("Randomize", 699, 27, 100) { [weak self] in
      guard let self else { return }
      sampleTitles = Array(sampleTitles.dropFirst()) + sampleTitles.prefix(1)
      sampleTitles.replaceSubrange(1..., with: sampleTitles.dropFirst().shuffled())
      rebuild()
    }
    insertPreview()
    let width = AppearanceSlider("Preview width", value: sampleWidth, range: 208...352,
      step: 1, unit: " px", style: style, preview: { [weak self] value in
        self?.updatePreviewWidth(value)
      }) { [weak self] value in self?.updatePreviewWidth(value) }
    put(style.label(NativeStrings.text("Preview width"), -2, style.muted), 520, 393, 114, 28)
    put(width, 638, 393, 225, 28)
    let fixed = model.values["keep"]?.isEmpty == false
    let height = Choice("Row height", ["Fit each chat", "Same height"], fixed ? "Same height" : "Fit each chat") {
      [weak self] choice in
      self?.model.values["keep"] = choice == "Same height" ? ["middle", "bottom"] : nil
      self?.save()
    }
    height.useSettingsStyle(style)
    put(style.label(NativeStrings.text("Row height"), -2, style.muted), 3, y + 83, 85, 26)
    put(height, 90, y + 83, 155, 27)
    _ = button("Reset", 426, y + 83, 75) { [weak self] in
      self?.model = AppearanceSidebarRows()
      self?.save()
    }
    guard let values = model.values[lane], values.indices.contains(index) else { return }
    let token = values[index]
    let id = AppearanceSidebarRows.id(token)
    let locations = AppearanceSidebarRows.lanes.filter { $0 != "hidden" || !["title", "spacer"].contains(id) }
    let labels = locations.compactMap { location in
      AppearanceSidebarRows.lanes.firstIndex(of: location).map { AppearanceSidebarRows.titles[$0] }
    }
    let position = Choice("Move to", labels, labels[locations.firstIndex(of: lane) ?? 0]) { [weak self] label in
      guard let self, let next = labels.firstIndex(of: label) else { return }
      let location = locations[next]
      guard location != lane else { return }
      let offset = model.values[location]?.count ?? 0
      model.move(token, from: lane, index: index, to: location, offset: offset)
      lane = location
      index = offset
      save()
    }
    position.useSettingsStyle(style)
    put(position, 3, y + 9, 140, 26)
    for (delta, label, x) in [(-1, "Earlier", 151.0), (1, "Later", 224.0)] {
      let action = button(label, x, y + 9, 65) { [weak self] in
        guard let self else { return }
        model.move(token, from: lane, index: index, to: lane, offset: index + delta)
        index += delta
        save()
      }
      action.isEnabled = values.indices.contains(index + delta)
    }
    if let forms = AppearanceSidebarRows.forms[id] {
      let names = ["wide": "Icon and name", "compact": "Icon only", "truncate": "One line", "wrap": "Wrap to two lines"]
      let labels = forms.map { names[$0] ?? $0 }
      let form = token.split(separator: ":").dropFirst().first.map(String.init) ?? forms[0]
      let control = Choice("Show as", labels, names[form] ?? labels[0]) {
        [weak self] value in
        guard let self else { return }
        guard let form = forms.first(where: { names[$0] == value }) else { return }
        model.values[lane]?[index] = id + ":" + form
        save()
      }
      control.useSettingsStyle(style)
      put(control, 300, y + 9, 115, 26)
    }
    if id == "spacer" {
      _ = button("Remove", 424, y + 9, 77) { [weak self] in
        guard let self else { return }
        model.values[lane]?.remove(at: index)
        index = max(0, index - 1)
        save()
      }
    }
  }

  private weak var previewView: SourceList?

  private func updatePreviewWidth(_ value: Int) {
    sampleWidth = value
    previewView?.frame.size.width = CGFloat(value)
    previewView?.needsLayout = true
  }

  private func insertPreview() {
    var previewStyle = style
    previewStyle.sidebarRowLayout = model.values
    let preview = SourceList(previewStyle)
    let decoder = JSONDecoder()
    let chats: [[String: Any]] = sampleTitles.enumerated().map { index, title in
      let isTrail = index.isMultiple(of: 2)
      return ["id": "sample-\(index)", "projectID": index.isMultiple(of: 2) ? "trail-map" : "field-notes",
        "title": title, "status": ["idle", "working", "idle"][index % 3],
        "updatedAt": 0, "unread": index == 4,
        "branch": isTrail ? "feat/distance" : "docs/observations",
        "sidebarPullRequests": [["number": 12 + index, "url": "https://example.com/pull/\(12 + index)"]],
        "sidebarIssues": [["displayKey": "MAP-\(24 + index)", "title": title,
          "url": "https://example.com/issues/\(24 + index)"]],
        "model": ["instanceId": index.isMultiple(of: 2) ? "codex" : "claude",
          "model": index.isMultiple(of: 2) ? "gpt-5.4" : "claude-sonnet"]]
    }
    let fixtures: [String: Any] = [
      "projects": [
        ["id": "trail-map", "name": "trail-map", "path": "/sample/trail-map"],
        ["id": "field-notes", "name": "field-notes", "path": "/sample/field-notes"],
      ],
      "chats": chats + [
        ["id": "sample-worker", "parentID": "sample-0", "projectID": "trail-map",
          "title": "Check the route", "status": "working", "updatedAt": 0, "unread": false],
      ], "groups": [], "stale": false,
    ]
    let logos = """
      [{"instanceId":"codex","displayName":"Codex","driver":"codex","models":[]},
       {"instanceId":"claude","displayName":"Claude","driver":"claudeAgent","models":[]}]
      """
    guard let data = try? JSONSerialization.data(withJSONObject: fixtures),
      let shell = try? decoder.decode(ShellState.self, from: data),
      let providers = try? decoder.decode([Provider].self, from: Data(logos.utf8))
    else { return }
    preview.isAppearanceSample = true
    preview.providers = Dictionary(uniqueKeysWithValues: providers.map { ($0.instanceId, $0) })
    preview.terminalCounts = ["sample-0": 2, "sample-1": 1]
    if several {
      preview.environmentNamesByChat = Dictionary(uniqueKeysWithValues: sampleTitles.indices.map {
        ("sample-\($0)", $0.isMultiple(of: 2) ? "trail-map" : "field-notes")
      })
    }
    preview.choose = { [weak self, weak preview] chat in
      guard let self else { return }
      sampleSelection = sampleSelection == chat.id ? nil : chat.id
      preview?.update(shell, sampleSelection)
    }
    preview.update(shell, sampleSelection)
    preview.paint(style.sidebar, style.corner(8), style.line)
    put(preview, 520, 62, CGFloat(sampleWidth), 322)
    previewView = preview
  }

  private func keyboardMove(_ token: String, from location: String, at item: Int, key: UInt16) {
    let lanes = AppearanceSidebarRows.lanes
    guard let current = lanes.firstIndex(of: location) else { return }
    let next = key == 126 ? current - 1 : key == 125 ? current + 1 : current
    guard lanes.indices.contains(next) else { return }
    let target = lanes[next]
    let offset = max(0, item + (key == 123 ? -1 : key == 124 ? 1 : 0))
    move(token, from: location, item: item, to: target, offset: offset, focusChip: true)
  }

  private func move(_ token: String, from: String, item: Int, to: String, offset: Int, focusChip: Bool = false) {
    let before = model.values
    if to == "hidden" && token == "spacer" {
      model.values[from]?.remove(at: item)
    } else {
      model.move(token, from: from, index: item, to: to, offset: offset)
    }
    guard before != model.values else { return }
    lane = to
    index = min(offset, max(0, (model.values[to]?.count ?? 1) - 1))
    save(focusChip: focusChip)
  }

  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    draggingUpdated(sender)
  }

  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
    guard (sender.draggingSource as? SidebarDragToken)?.superview === self else { return [] }
    return markDropTarget(at: convert(sender.draggingLocation, from: nil)) ? .move : []
  }

  @discardableResult
  func markDropTarget(at point: CGPoint) -> Bool {
    clearDropTarget()
    guard let (lane, rect) = laneFrames.first(where: { $0.value.contains(point) }) else { return false }
    let frames = placements[lane] ?? []
    let index = AppearanceSidebarRows.dropIndex(at: point, frames: frames)
    let anchor = frames.indices.contains(index) ? frames[index] : frames.last
    let x = anchor.map { index == frames.count ? $0.maxX + 2 : max(2, $0.minX - 3) } ?? 5
    destinationOutline.paint(.clear, style.corner(7), style.accent)
    insertionMarker.paint(style.accent, style.corner(1))
    insertionMarker.setAccessibilityLabel("Sidebar item insertion point")
    put(destinationOutline, rect.minX, rect.minY, rect.width, rect.height)
    put(insertionMarker, min(x, rect.maxX - 3), anchor?.minY ?? rect.minY + 3, 2, anchor?.height ?? 19)
    return true
  }

  private func clearDropTarget() {
    destinationOutline.removeFromSuperview()
    insertionMarker.removeFromSuperview()
  }

  override func draggingExited(_ sender: NSDraggingInfo?) { clearDropTarget() }
  override func draggingEnded(_ sender: NSDraggingInfo) { clearDropTarget() }

  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    clearDropTarget()
    guard (sender.draggingSource as? SidebarDragToken)?.superview === self,
      let payload = sender.draggingPasteboard.string(forType: Self.tokenPasteboard) else { return false }
    let parts = payload.split(separator: ":")
    guard parts.count == 2, let item = Int(parts[1]),
      let values = model.values[String(parts[0])], values.indices.contains(item) else { return false }
    let point = convert(sender.draggingLocation, from: nil)
    guard let target = AppearanceSidebarRows.lanes.first(where: {
      laneFrames[$0]?.contains(point) == true
    }) else { return false }
    let source = String(parts[0])
    let candidate = AppearanceSidebarRows.dropIndex(at: point, frames: placements[target] ?? [])
    let offset = source == target && candidate > item ? candidate - 1 : candidate
    move(values[item], from: source, item: item, to: target, offset: offset)
    return true
  }

  private func save(focusChip: Bool = false) {
    changed?(model)
    rebuild(focusChip: focusChip)
  }

  required init?(coder: NSCoder) { fatalError() }
}


private final class SidebarDragToken: ActionButton, NSDraggingSource {
  var payload = ""
  var move: ((UInt16) -> Void)?
  override var acceptsFirstResponder: Bool { true }

  override func mouseDown(with event: NSEvent) {
    window?.makeFirstResponder(self)
    guard let next = window?.nextEvent(matching: [.leftMouseDragged, .leftMouseUp]) else { return }
    if next.type == .leftMouseUp { run?(); return }
    let item = NSPasteboardItem()
    item.setString(payload, forType: NSPasteboard.PasteboardType("com.fox.appearance-sidebar-token"))
    let drag = NSDraggingItem(pasteboardWriter: item)
    let image = NSImage(size: bounds.size)
    if let bitmap = bitmapImageRepForCachingDisplay(in: bounds) {
      cacheDisplay(in: bounds, to: bitmap)
      image.addRepresentation(bitmap)
    }
    drag.setDraggingFrame(bounds, contents: image)
    beginDraggingSession(with: [drag], event: next, source: self)
  }

  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext)
    -> NSDragOperation
  { context == .withinApplication ? .move : [] }

  override func keyDown(with event: NSEvent) {
    if [123, 124, 125, 126].contains(event.keyCode) { move?(event.keyCode) }
    else { super.keyDown(with: event) }
  }
}
