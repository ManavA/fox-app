import AppKit
import FoxKit

extension Inspector {
  var expandedDiffPaths: Set<String> {
    Set(doc.subviews.compactMap { ($0 as? InspectorDiffFile).flatMap { $0.expanded ? $0.path : nil } })
  }

  func addReviewFiles(_ files: [ChatReviewFile], expanded: Bool) {
    for file in files {
      let row = InspectorDiffFile(path: file.name, sourcePatch: file.patch)
      let button = diffDisclosure(row)
      row.addSubview(button)
      doc.addSubview(row)
      setDiffExpanded(expanded, row: row)
    }
  }

  func diffDisclosure(_ row: InspectorDiffFile) -> ActionButton {
    let button = s.button(row.path) { [weak self, weak row] in
      guard let self, let row else { return }
      #if !FOX_STORE
        if let index = localIndex, [.staged, .unstaged].contains(changesScope),
          row.expanded, selectedPath != row.path {
          configureIndexActions(index, for: row)
          return
        }
      #endif
      setDiffExpanded(!row.expanded, row: row)
      #if !FOX_STORE
        if row.expanded, let index = localIndex, [.staged, .unstaged].contains(changesScope) {
          configureIndexActions(index, for: row)
        }
      #endif
    }
    button.alignment = .left
    button.lineBreakMode = .byTruncatingMiddle
    row.disclosure = button
    return button
  }

  func setDiffExpanded(_ expanded: Bool, row: InspectorDiffFile, load: Bool = true) {
    row.expanded = expanded
    row.disclosure?.setAccessibilityValue(expanded ? "Expanded" : "Collapsed")
    if expanded {
      if load { loadDiffFile(row) }
    }
    else {
      row.load?.cancel()
      if selectedPath == row.path {
        selectedPath = nil
        #if !FOX_STORE
          clearPatchControls()
        #endif
      }
    }
    needsLayout = true
  }

  func loadDiffFile(_ row: InspectorDiffFile) {
    row.load?.cancel()
    if let raw = row.sourcePatch {
      let patch = workspace?.p.diffIgnoreWhitespace != false ? DiffWhitespace.filtered(raw) : raw
      row.show(patch, sideBySide: sideBySide, style: s)
      return
    }
    let path = row.path
    row.show("Loading " + path + "…", sideBySide: false, style: s)
    #if !FOX_STORE
      if let index = localIndex, showingChanges, [.staged, .unstaged].contains(changesScope) {
        let showing = changesScope == .staged
        row.load = Task { [weak self, weak row] in
          let patch = try? await Task.detached { try index.patch(path, staged: showing) }.value
          guard let self, let row, !Task.isCancelled else { return }
          row.indexPatch = patch
          displayIndexPatch(row)
        }
        previewTask = row.load
        return
      }
    #endif
    row.load = Task { [weak self, weak row] in
      guard let self else { return }
      do {
        let patch = try await previewPatch(path)
        guard let row, !Task.isCancelled else { return }
        row.show(patch, sideBySide: sideBySide, style: s)
      } catch {
        guard let row, !Task.isCancelled else { return }
        row.show(error.localizedDescription, sideBySide: false, style: s)
      }
      needsLayout = true
    }
    previewTask = row.load
  }

  func cancelDiffFiles() {
    initialDiffLoads?.cancel()
    for case let row as InspectorDiffFile in doc.subviews { row.load?.cancel() }
  }

  func loadDiffFiles(_ rows: [InspectorDiffFile]) {
    initialDiffLoads?.cancel()
    initialDiffLoads = Task { [weak self] in
      for row in rows {
        guard let self, !Task.isCancelled else { return }
        if row.expanded, row.superview === doc {
          loadDiffFile(row)
          await row.load?.value
        }
      }
    }
  }

  func refreshInlineDiffStyle() {
    for case let row as InspectorDiffFile in doc.subviews where row.expanded {
      row.show(row.renderedPatch, sideBySide: sideBySide, style: s)
    }
  }

  func refreshDiffWhitespace() {
    let rows = doc.subviews.compactMap { $0 as? InspectorDiffFile }.filter(\.expanded)
    for row in rows where row.sourcePatch != nil { loadDiffFile(row) }
    loadDiffFiles(rows.filter { $0.sourcePatch == nil })
    #if !FOX_STORE
      if let path = selectedPath, let row = doc.subviews.compactMap({ $0 as? InspectorDiffFile })
        .first(where: { $0.path == path }), let index = localIndex {
        configureIndexActions(index, for: row)
      }
    #endif
    needsLayout = true
  }
}

final class InspectorDiffFile: Surface {
  let path: String
  let sourcePatch: String?
  var expanded = false
  weak var disclosure: ActionButton?
  var load: Task<Void, Never>?
  var renderedPatch = ""
  var counts: (label: NSTextField, added: Int, removed: Int)?
  #if !FOX_STORE
    var indexPatch: LocalGitIndex.Patch?
  #endif
  private let before = NSTextField(wrappingLabelWithString: "")
  private let after = NSTextField(wrappingLabelWithString: "")
  private var split = false
  private var measured: (width: CGFloat, old: CGFloat, new: CGFloat)?

  init(path: String, sourcePatch: String? = nil) {
    self.path = path
    self.sourcePatch = sourcePatch
    super.init(frame: .zero)
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ value: String, sideBySide: Bool, style: Style) {
    measured = nil
    renderedPatch = String(value.prefix(250_000))
    let numbered = style.isPatch(renderedPatch) ? style.transcriptPatch(renderedPatch, limit: 20_000) : nil
    split = sideBySide && (numbered?.length ?? 0) > 0
    for (field, label) in [(before, "Before"), (after, "After")] {
      field.isSelectable = true
      field.setAccessibilityLabel(label)
      addSubview(field)
    }
    if split {
      let columns = SplitDiff.columns(renderedPatch)
      before.attributedStringValue = style.transcriptPatch(columns.old, limit: 20_000, numberedSide: .before)
      after.attributedStringValue = style.transcriptPatch(columns.new, limit: 20_000, numberedSide: .after)
    } else {
      before.stringValue = ""
      after.attributedStringValue = numbered.flatMap { $0.length > 0 ? $0 : nil }
        ?? style.highlight(renderedPatch.isEmpty ? "No changes to show" : renderedPatch, language: "text")
    }
  }

  func layoutPatch(width: CGFloat) -> CGFloat {
    before.isHidden = !expanded || !split
    after.isHidden = !expanded
    guard expanded else { return 30 }
    let column = max(1, (width - (split ? 24 : 16)) / (split ? 2 : 1))
    func height(_ field: NSTextField) -> CGFloat {
      ceil(field.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: column, height: 250_000)).height ?? 0)
    }
    if measured?.width != column {
      measured = (column, split ? height(before) : 0, height(after))
    }
    let old = measured?.old ?? 0
    let new = measured?.new ?? 0
    if split { put(before, 8, 34, column, old) }
    put(after, split ? 16 + column : 8, 34, column, new)
    return 42 + max(old, new)
  }
}

enum DiffWhitespace {
  static func filtered(_ patch: String) -> String {
    let lines = patch.components(separatedBy: "\n")
    var result = [String]()
    var index = 0
    var inHunk = false
    func normalized(_ line: String) -> String {
      String(line.dropFirst().filter { $0 != " " && $0 != "\t" && $0 != "\r" })
    }
    func consume(_ prefix: Character) -> [[String]] {
      var changes = [[String]]()
      while index < lines.count, lines[index].first == prefix {
        var change = [lines[index]]
        index += 1
        if index < lines.count, lines[index] == #"\ No newline at end of file"# {
          change.append(lines[index])
          index += 1
        }
        changes.append(change)
      }
      return changes
    }
    func context(_ change: [String]) -> [String] {
      [" " + change[0].dropFirst()] + change.dropFirst()
    }
    while index < lines.count {
      let line = lines[index]
      if line.hasPrefix("diff --git ") { inHunk = false }
      if line.hasPrefix("@@ ") { inHunk = true }
      if inHunk && line.hasPrefix("-") {
        let old = consume("-"), new = consume("+")
        let oldText = old.map { normalized($0[0]) }, newText = new.map { normalized($0[0]) }
        if oldText == newText {
          result += new.flatMap(context)
        } else if !new.isEmpty, old.count + new.count <= 400 {
          let changes = newText.difference(from: oldText)
          let removed = Set(changes.removals.compactMap { change in
            if case .remove(let offset, _, _) = change { return offset }
            return nil
          })
          let added = Set(changes.insertions.compactMap { change in
            if case .insert(let offset, _, _) = change { return offset }
            return nil
          })
          var left = 0, right = 0
          while left < old.count || right < new.count {
            if removed.contains(left) {
              result += old[left]
              left += 1
            } else if added.contains(right) {
              result += new[right]
              right += 1
            } else {
              result += context(new[right])
              left += 1
              right += 1
            }
          }
        } else {
          result += (old + new).flatMap { $0 }
        }
      } else {
        result.append(line)
        index += 1
      }
    }
    return result.joined(separator: "\n")
  }
}
