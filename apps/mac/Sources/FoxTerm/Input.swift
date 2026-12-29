import CGhostty
import Foundation

extension Screen {
  func paste(_ text: String) -> Data {
    var input = Array(text.utf8CString)
    let n = input.count - 1
    var output = [UInt8](repeating: 0, count: n + 12)
    var written = 0
    guard
      ghostty_paste_encode(&input, n, ft_bracketed(vt), &output, n + 12, &written)
        == GHOSTTY_SUCCESS
    else { return Data() }
    return Data(output.prefix(written))
  }
  func key(
    _ code: UInt16, action: Int32 = 1, mods: Int32 = 0, consumed: Int32 = 0, base: UInt32 = 0,
    text: String = ""
  ) -> Data {
    let input = Array(text.utf8)
    let capacity = 128 + input.count * 12
    var output = [UInt8](repeating: 0, count: capacity)
    let n = ft_key(vt, code, action, mods, consumed, base, input, input.count, &output, capacity)
    return Data(output.prefix(n))
  }
  func link(_ index: Int) -> URL? {
    update()
    let x = index % size.cols
    let y = index / size.cols
    var bytes = [UInt8](repeating: 0, count: 8192)
    let count = ft_link(vt, Int32(x), Int32(y), &bytes, 8192)
    if count > 0 { return URL(string: String(decoding: bytes.prefix(count), as: UTF8.self)) }
    return Viewport().highlights(cells[y]).links[x]
  }
  func selected(_ range: ClosedRange<Int>) -> String {
    update()
    var result = ""
    let width = size.cols
    for y in range.lowerBound / width...range.upperBound / width where cells.indices.contains(y) {
      let l = max(0, range.lowerBound - y * width)
      let h = min(width - 1, range.upperBound - y * width)
      let start = l > 0 && cells[y][l].width == 0 ? l - 1 : l
      let line = cells[y][start...h].map(\.text).joined()
      result += String(line.reversed().drop(while: { $0 == " " }).reversed())
      if !wrapped[y] && y < range.upperBound / width { result += "\n" }
    }
    return result
  }
}
