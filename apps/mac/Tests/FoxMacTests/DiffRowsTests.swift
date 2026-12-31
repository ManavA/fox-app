import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct DiffRowsTests {
  private func patch(_ count: Int, change: Int? = nil) -> String {
    var lines = ["--- a/map.ts", "+++ b/map.ts", "@@ -1,\(count / 2) +1,\(count) @@"]
    for index in 0..<count {
      let words = index % 9 == 0 ? String(repeating: "let distance = ridge.length + valley.length; ", count: 4) : "let point\(index) = \(index);"
      lines.append((index % 2 == 0 ? "+" : " ") + (index == change ? "changed" : words))
    }
    return lines.joined(separator: "\n")
  }
  private func view(_ width: CGFloat = 700, _ height: CGFloat = 800) -> (NSWindow, ChangesInlineDiff) {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: height), styleMask: .borderless,
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let view = ChangesInlineDiff(Style(Preferences(), offscreen: true))
    view.options.wrap = true
    view.addComment = { _ in true }
    window.contentView = view
    return (window, view)
  }
  private func fill(_ view: ChangesInlineDiff, _ files: [String: String]) {
    view.patches = files
    view.files = files.keys.sorted().map { .init(path: $0, added: 1, removed: 0) }
    view.layoutSubtreeIfNeeded()
  }
  private func shown(_ view: ChangesInlineDiff) -> [NSView] { view.doc.subviews.filter { !$0.isHidden } }

  @Test func aLongDiffKeepsOnlyTheRowsAroundTheScreen() throws {
    let (_, view) = view()
    fill(view, ["map.ts": patch(20_000)])
    #expect(view.items.count == 20_001)
    while view.tileAhead() {}
    #expect(shown(view).count > 60 && shown(view).count < 200)
    #expect(view.doc.frame.height > 400_000)
    view.scroll.contentView.scroll(to: NSPoint(x: 0, y: 200_000))
    while view.tileAhead() {}
    #expect(shown(view).count > 60 && shown(view).count < 260)
    #expect(view.doc.subviews.count < 500)
    let bounds = view.scroll.contentView.bounds
    let rows = shown(view).filter { $0.frame.intersects(bounds) }.sorted { $0.frame.minY < $1.frame.minY }
    #expect(rows.reduce(0) { $0 + $1.frame.intersection(bounds).height } == bounds.height)
    for (above, below) in zip(rows, rows.dropFirst()) { #expect(above.frame.maxY == below.frame.minY) }
  }

  @Test func theLineAtTheTopStaysWhenTheWidthOrThePatchChanges() throws {
    let (window, view) = view()
    fill(view, ["map.ts": patch(4_000), "trail.ts": patch(40)])
    view.scroll.contentView.scroll(to: NSPoint(x: 0, y: 30_010))
    func top() -> String? {
      let y = view.scroll.contentView.bounds.minY
      return shown(view).first { $0.frame.minY <= y && $0.frame.maxY > y }?.subviews
        .compactMap { ($0 as? ActionButton)?.identifier?.rawValue }.first
    }
    let line = try #require(top())
    window.setContentSize(NSSize(width: 430, height: 800))
    view.layoutSubtreeIfNeeded()
    #expect(top() == line)
    view.patches["map.ts"] = patch(4_000, change: 6)
    view.needsLayout = true
    view.layoutSubtreeIfNeeded()
    #expect(top() == line)
  }

  @Test func hiddenLinesAreCountedAndOpenOneByOne() throws {
    let text = """
      @@ -5,3 +5,4 @@
       five
      +added
       six
       seven
      @@ -20,2 +21,2 @@
      -old
      +new
       last
      """
    func rows(_ opened: Set<Int>, _ source: [Int: String]?) -> DiffFileRows {
      DiffFileRows(path: "map.ts", key: .init(patch: text, hidesWhitespace: false, split: false, gaps: true,
        opened: opened, source: source?.count ?? -1), source: source)
    }
    func gaps(_ value: DiffFileRows) -> [[Int]] {
      value.parts.compactMap { if case .gap(let start, let count, _) = $0 { [start, count] } else { nil } }
    }
    #expect(gaps(rows([], nil)) == [[1, 4], [9, 12]])
    let source = Dictionary(uniqueKeysWithValues: (1...25).map { ($0, "line \($0)") })
    let open = rows([9], source)
    #expect(gaps(open) == [[1, 4], [9, 12], [23, 3]])
    #expect(open.rows.count == 7 + 12 - 0)
    #expect(open.rows.first { $0.new?.new == 9 }?.new?.old == 8)
    #expect(gaps(rows([], Dictionary(uniqueKeysWithValues: (1...22).map { ($0, "") }))) == [[1, 4], [9, 12]])
  }

  @Test func theBoxInTheHeaderTakesAFileOut() throws {
    let (_, view) = view()
    fill(view, ["map.ts": patch(4), "trail.ts": patch(4)])
    func boxes() -> [NSButton] { shown(view).compactMap { $0 as? DiffFileHeader }.flatMap(\.subviews).compactMap { $0 as? NSButton }.filter { !($0 is ActionButton) } }
    #expect(boxes().isEmpty)
    view.pickable = ["map.ts", "trail.ts"]
    view.picking = true
    view.layoutSubtreeIfNeeded()
    #expect(boxes().count == 2)
    boxes()[0].performClick(nil)
    #expect(view.excluded.count == 1)
    view.picking = false
    view.layoutSubtreeIfNeeded()
    #expect(boxes().isEmpty && view.excluded.count == 1)
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SPEED"] != nil)) func measureALongDiff() throws {
    let (window, view) = view(900, 1000)
    let clock = ContinuousClock()
    func time(_ work: () -> Void) -> Double {
      let spent = clock.measure { work(); view.layoutSubtreeIfNeeded(); window.displayIfNeeded(); CATransaction.flush() }.components
      return Double(spent.seconds) * 1000 + Double(spent.attoseconds) / 1e15
    }
    let text = patch(20_000)
    print("LAND open \(time { view.patches = ["map.ts": text]; view.files = [.init(path: "map.ts", added: 10_000, removed: 0)] })")
    for split in [false, true] {
      view.split = split
      view.layoutSubtreeIfNeeded()
      var scroll = [Double](), jump = [Double](), size = [Double]()
      for step in 0..<200 { scroll.append(time { view.scroll.contentView.scroll(to: NSPoint(x: 0, y: 90_000 + CGFloat(step) * 60)) }) }
      for step in 0..<40 { jump.append(time { view.scroll.contentView.scroll(to: NSPoint(x: 0, y: 5_000 + CGFloat(step) * 9_000)) }) }
      for step in 0..<60 { size.append(time { window.setContentSize(NSSize(width: 900 - CGFloat(step) * 5, height: 1000)) }) }
      for (name, values) in [("scroll", scroll), ("jump", jump), ("resize", size)] {
        let sorted = values.sorted()
        print("LAND \(split ? "split" : "unified") \(name) median \(sorted[sorted.count / 2]) p95 \(sorted[sorted.count * 95 / 100]) worst \(sorted[sorted.count - 1])")
      }
    }
  }
}
