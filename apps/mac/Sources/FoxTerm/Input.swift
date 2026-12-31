import CGhostty
import Foundation

extension Screen {
  var acceptsPasteAsBlock: Bool { ft_bracketed(vt) }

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
    guard index >= 0, index < size.rows * size.cols else { return nil }
    update()
    let x = index % size.cols
    let y = index / size.cols
    var bytes = [UInt8](repeating: 0, count: 8192)
    let count = ft_link(vt, Int32(x), Int32(y), &bytes, 8192)
    if count > 0 { return URL(string: String(decoding: bytes.prefix(count), as: UTF8.self)) }
    return Viewport().highlights(cells[y]).links[x]
  }
  func fileLinkCandidates(at index: Int) -> [String] {
    update()
    let row = index / size.cols - top
    let column = index % size.cols
    guard cells.indices.contains(row), cells[row].indices.contains(column) else { return [] }
    let cells = cells[row]
    let prefix = cells.prefix(column).map(\.text).joined()
    let line = cells.map(\.text).joined()
    let offset = prefix.utf16.count
    let matches = line.matches(of: /"[^"]+"|'[^']+'|`[^`]+`|[^\s<>"'`()\[\]{}|,;]+/)
    guard let match = matches.first(where: { NSLocationInRange(offset, NSRange($0.range, in: line)) })
    else { return [] }
    let raw = String(match.output)
    let quoted = raw.first == "'" || raw.first == "\"" || raw.first == "`"
    let path = quoted ? String(raw.dropFirst().dropLast()) : raw
    guard path != "Node.js", !path.contains("://") || path.hasPrefix("file:///"),
      path.contains("/") || path.contains(".") else { return [] }
    let clean = String(path.reversed().drop(while: { ".,;".contains($0) }).reversed())
    let positions = line[match.range.upperBound...].prefixMatch(of: /(?:\(([1-9][0-9]*)(?:[,:] ?([1-9][0-9]*))?\)|[,:]?(?: on)? line ([1-9][0-9]*)\b)/)
    if let position = positions, let row = position.1 ?? position.3 {
      return [clean + ":" + row + (position.2.map { ":" + $0 } ?? "")]
    }
    if path == clean || clean.isEmpty || path == ".." { return [path] }
    return [path, clean]
  }

  var top: Int { Int(scroll(0).offset) }
  var count: Int { Int(scroll(0).total) * size.cols }

  func selected(_ range: ClosedRange<Int>, block: Bool = false) -> String {
    guard range.lowerBound >= 0, range.upperBound < count else { return "" }
    let bytes = ft_selection(
      vt, Int32(size.cols), Int32(range.lowerBound), Int32(range.upperBound), block)
    guard let p = bytes.ptr else { return "" }
    defer { ghostty_free(nil, UnsafeMutablePointer(mutating: p), bytes.len) }
    return String(decoding: UnsafeBufferPointer(start: p, count: bytes.len), as: UTF8.self)
  }

  func find(_ text: String, older: Bool = true) -> ClosedRange<Int>? {
    var a: Int32 = 0
    var b: Int32 = 0
    let found = Array(text.utf8).withUnsafeBufferPointer {
      ft_find(
        vt, GhosttyString(ptr: $0.baseAddress, len: $0.count), older, Int32(size.cols), &a, &b)
    }
    guard found, b >= a else { return nil }
    dirty = true
    return Int(a)...Int(b)
  }
  var findStatus: (selected: Int, total: Int) {
    var selected = 0
    let total = ft_find_status(vt, &selected)
    return (selected, total)
  }

  func command(at index: Int) -> (input: String, output: String, line: Int)? {
    var first: Int32 = 0
    var last: Int32 = 0
    var end: Int32 = 0
    guard index >= 0, index < count,
      ft_command_region(vt, Int32(size.cols), Int32(count), Int32(index), &first, &last, &end)
    else { return nil }
    let input = selected(Int(first)...Int(last)).trimmingCharacters(in: .whitespacesAndNewlines)
    let outputStart = (Int(last) / size.cols + 1) * size.cols
    let output = outputStart <= Int(end)
      ? selected(outputStart...Int(end)).trimmingCharacters(in: .whitespacesAndNewlines) : ""
    return input.isEmpty ? nil : (input, output, Int(first) / size.cols + 1)
  }

}
