import AppKit

struct ScreenLink: Equatable {
  enum Target: Equatable {
    case web(URL)
    case file([String])

    var words: String {
      switch self {
      case .web(let url): url.absoluteString
      case .file(let paths): paths[0]
      }
    }
  }
  let target: Target
  let row: Int
  let columns: ClosedRange<Int>
}

extension Screen {
  /// The link under a cell of the visible screen, with all the cells it covers in that row.
  func screenLink(row: Int, column: Int) -> ScreenLink? {
    guard (0..<size.rows).contains(row), (0..<size.cols).contains(column) else { return nil }
    let start = row * size.cols
    if let url = link(start + column) {
      var low = column, high = column
      while low > 0, link(start + low - 1) == url { low -= 1 }
      while high < size.cols - 1, link(start + high + 1) == url { high += 1 }
      return ScreenLink(target: .web(url), row: row, columns: low...high)
    }
    guard let file = fileLink(at: (top + row) * size.cols + column) else { return nil }
    return ScreenLink(target: .file(file.paths), row: row, columns: file.columns)
  }
}

/// The line under a link, the hand, and after a short rest the full target.
@MainActor final class LinkHover {
  private(set) var link: ScreenLink?
  let line = CALayer()
  let words = NSTextField(labelWithString: "")
  private var rest: Timer?

  func show(_ next: ScreenLink?, in view: TerminalView, cell: CGSize, origin: CGPoint) {
    guard next != link else { return }
    clear()
    guard let next, let layer = view.layer else { return }
    link = next
    let ink = NSColor(rgb: view.theme.cursor)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    line.backgroundColor = ink.cgColor
    line.zPosition = 2
    line.frame = CGRect(x: origin.x + CGFloat(next.columns.lowerBound) * cell.width,
      y: origin.y + CGFloat(next.row + 1) * cell.height - 2,
      width: CGFloat(next.columns.count) * cell.width, height: 1.5)
    layer.addSublayer(line)
    CATransaction.commit()
    NSCursor.pointingHand.set()
    rest = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: false) { [weak self, weak view] _ in
      MainActor.assumeIsolated {
        guard let self, let view else { return }
        self.tell(in: view)
      }
    }
  }

  func tell(in view: TerminalView) {
    guard let link else { return }
    words.stringValue = " " + link.target.words + " "
    words.font = .systemFont(ofSize: 11)
    words.lineBreakMode = .byTruncatingMiddle
    words.textColor = NSColor(rgb: view.theme.foreground)
    words.drawsBackground = true
    words.backgroundColor = NSColor(rgb: view.theme.background).blended(withFraction: 0.14, of: NSColor(rgb: view.theme.foreground))
    words.setAccessibilityElement(false)
    let size = words.intrinsicContentSize
    let width = min(ceil(size.width), view.bounds.width - 8)
    let bottom = view.bounds.height - size.height - 4
    let y = line.frame.maxY > bottom - 2 ? 4 : bottom
    words.frame = NSRect(x: 4, y: y, width: width, height: ceil(size.height))
    view.addSubview(words)
  }

  func clear() {
    rest?.invalidate()
    rest = nil
    guard link != nil else { return }
    link = nil
    line.removeFromSuperlayer()
    words.removeFromSuperview()
    NSCursor.arrow.set()
  }
}

extension NSColor {
  fileprivate convenience init(rgb: UInt32) {
    self.init(srgbRed: CGFloat(rgb >> 16 & 255) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
      blue: CGFloat(rgb & 255) / 255, alpha: 1)
  }
}
