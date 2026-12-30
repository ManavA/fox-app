import CGhostty
import Foundation
import FoxKit

struct Cell {
  var text = " "
  var width = 1
  var fg: UInt32 = 0xdae1ea
  var bg: UInt32 = 0x14171d
  var underline: UInt32 = 0
  var flags: UInt16 = 0
  var linked = false

  // Match the web terminal's dimColor contrast floor.
  static func dim(_ fg: UInt32, over bg: UInt32) -> UInt32 {
    func luminance(_ rgb: UInt32) -> Double {
      func linear(_ shift: Int) -> Double {
        let c = Double((rgb >> shift) & 255) / 255
        return c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
      }
      return 0.2126 * linear(16) + 0.7152 * linear(8) + 0.0722 * linear(0) + 0.05
    }
    let back = luminance(bg)
    func contrast(_ rgb: UInt32) -> Double {
      let front = luminance(rgb)
      return max(front, back) / min(front, back)
    }
    let minimum = min(3, contrast(fg))
    for percent in stride(from: 60, to: 100, by: 5) {
      var mixed: UInt32 = 0
      for shift in [0, 8, 16] {
        let a = (fg >> shift) & 255
        let b = (bg >> shift) & 255
        let channel = (a * UInt32(percent) + b * UInt32(100 - percent) + 50) / 100
        mixed |= channel << shift
      }
      if contrast(mixed) >= minimum { return mixed }
    }
    return fg
  }
}

final class Screen {
  private(set) var vt: OpaquePointer
  private(set) var size: TerminalSize
  private(set) var frame = FoxFrame()
  private(set) var cells = [[Cell]]()
  private(set) var wrapped = [Bool]()
  private(set) var above = [Cell]()
  private(set) var images = [InlineImage]()
  var dirty = true
  private(set) var theme = TerminalTheme()
  var reply: ((Data) -> Void)?
  private var receivedSnapshot = false
  init(cols: Int = 80, rows: Int = 24) {
    size = TerminalSize(cols: cols, rows: rows)
    vt = ft_new(UInt16(cols), UInt16(rows))!
    configure()
  }
  deinit { ft_free(vt) }

  private func configure() {
    apply(theme)
    cells = Array(repeating: Array(repeating: Cell(), count: size.cols), count: size.rows)
    wrapped = Array(repeating: false, count: size.rows)
    let t = ft_terminal(vt)
    ghostty_terminal_set(
      t, GHOSTTY_TERMINAL_OPT_USERDATA, Unmanaged.passUnretained(self).toOpaque())
    let write: GhosttyTerminalWritePtyFn = { _, context, p, n in
      guard let context, let p else { return }
      Unmanaged<Screen>.fromOpaque(context).takeUnretainedValue().reply?(Data(bytes: p, count: n))
    }
    ghostty_terminal_set(
      t, GHOSTTY_TERMINAL_OPT_WRITE_PTY, unsafeBitCast(write, to: UnsafeRawPointer.self))
    dirty = true
  }
  func resize(_ next: TerminalSize) {
    guard size != next,
      ghostty_terminal_resize(ft_terminal(vt), UInt16(next.cols), UInt16(next.rows), 9, 19)
        == GHOSTTY_SUCCESS
    else { return }
    size = next
    configure()
  }
  func feed(_ data: Data) {
    data.withUnsafeBytes { raw in
      if let p = raw.bindMemory(to: UInt8.self).baseAddress {
        ghostty_terminal_vt_write(ft_terminal(vt), p, raw.count)
      }
    }
    dirty = true
  }
  func receive(_ event: TerminalEvent) {
    switch event {
    case .snapshot(let data): replace(data)
    case .output(let data) where receivedSnapshot: feed(data)
    default: break
    }
  }
  func replace(_ data: Data) {
    let send = reply
    reply = nil
    ft_free(vt)
    vt = ft_new(UInt16(size.cols), UInt16(size.rows))!
    configure()
    feed(data)
    receivedSnapshot = true
    reply = send
  }
  @discardableResult func scroll(_ lines: Int) -> GhosttyTerminalScrollbar {
    if lines != 0 { dirty = true }
    return ft_scroll(vt, Int32(clamping: lines))
  }
  private(set) var revision: UInt64 = 0
  @discardableResult func update() -> Bool {
    guard dirty else { return false }
    let last = frame
    frame = ft_frame(vt)
    var changed =
      last.x != frame.x || last.y != frame.y || last.shape != frame.shape
      || last.cursor != frame.cursor || last.background != frame.background || !images.isEmpty
    var y: Int32 = 0
    var raw = FoxCell()
    while ft_row(vt, &y) {
      changed = true
      var row = [Cell]()
      row.reserveCapacity(size.cols)
      while ft_cell(vt, &raw) {
        let text =
          raw.count == 0
          ? (raw.width == 0 ? "" : " ")
          : withUnsafeBytes(of: raw.text) { String(decoding: $0.prefix(raw.count), as: UTF8.self) }
        if raw.flags & 4 != 0 { raw.fg = Cell.dim(raw.fg, over: raw.bg) }
        row.append(
          Cell(
            text: text, width: Int(raw.width), fg: raw.fg, bg: raw.bg, underline: raw.underline,
            flags: raw.flags, linked: raw.linked))
      }
      if y < 0 {
        above = row
        continue
      }
      cells[Int(y)] = row
      wrapped[Int(y)] = raw.wrapped
    }
    images.removeAll(keepingCapacity: true)
    var placement = FoxImage()
    var budget = 16_000_000
    while images.count < 256 && ft_image(vt, &placement) {
      guard UInt64(placement.sw) * UInt64(placement.sh) <= UInt64(budget / 4) else { continue }
      if let image = InlineImage(placement) {
        images.append(image)
        budget -= image.bytes.count
      }
    }
    ft_clean(vt)
    dirty = false
    changed = changed || !images.isEmpty
    if changed { revision &+= 1 }
    return changed
  }
  var lines: [String] {
    update()
    return cells.map { row in
      String(row.map(\.text).joined().reversed().drop(while: { $0 == " " }).reversed())
    }
  }
}

extension Screen {
  @discardableResult func compressStep() -> Bool {
    var result = GHOSTTY_TERMINAL_COMPRESSION_RESULT_UNSUPPORTED
    ghostty_terminal_compress(
      ft_terminal(vt), GHOSTTY_TERMINAL_COMPRESSION_MODE_INCREMENTAL,
      &result)
    return result == GHOSTTY_TERMINAL_COMPRESSION_RESULT_PENDING
  }
}

public struct TerminalTheme: Sendable {
  public let foreground, background, cursor: UInt32
  package let selection: UInt32
  package let ansi: [UInt32]?
  public init(
    foreground: UInt32 = 0xdae1ea, background: UInt32 = 0x14171d, cursor: UInt32 = 0xb0cffd
  ) {
    self.foreground = foreground
    self.background = background
    self.cursor = cursor
    selection = 0x315785
    ansi = nil
  }

  package init(
    foreground: UInt32, background: UInt32, cursor: UInt32, ansi: [UInt32],
    selection: UInt32 = 0x315785
  ) {
    self.foreground = foreground
    self.background = background
    self.cursor = cursor
    self.selection = selection
    self.ansi = ansi.count == 16 ? ansi : nil
  }
}

extension Screen {
  func apply(_ colors: TerminalTheme) {
    let previous = theme
    theme = colors
    func rgb(_ n: UInt32) -> GhosttyColorRgb {
      .init(
        r: UInt8(truncatingIfNeeded: n >> 16), g: UInt8(truncatingIfNeeded: n >> 8),
        b: UInt8(truncatingIfNeeded: n))
    }
    var fg = rgb(colors.foreground)
    var bg = rgb(colors.background)
    var cursor = rgb(colors.cursor)
    ghostty_terminal_set(ft_terminal(vt), GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND, &fg)
    ghostty_terminal_set(ft_terminal(vt), GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND, &bg)
    ghostty_terminal_set(ft_terminal(vt), GHOSTTY_TERMINAL_OPT_COLOR_CURSOR, &cursor)
    if let ansi = colors.ansi {
      var values = [GhosttyColorRgb](repeating: rgb(0), count: 256)
      values.withUnsafeMutableBufferPointer { buffer in
        ghostty_color_palette_default(buffer.baseAddress)
        for (index, color) in ansi.enumerated() { buffer[index] = rgb(color) }
        ghostty_terminal_set(ft_terminal(vt), GHOSTTY_TERMINAL_OPT_COLOR_PALETTE, buffer.baseAddress)
      }
    } else if previous.ansi != nil {
      ghostty_terminal_set(ft_terminal(vt), GHOSTTY_TERMINAL_OPT_COLOR_PALETTE, nil)
    }
    dirty = true
  }
}
