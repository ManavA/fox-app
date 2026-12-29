import AppKit
import TestShell
import Testing

@testable import FoxTerm

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_CASES"] != nil)) func replay() throws {
  let input = try #require(ProcessInfo.processInfo.environment["FOX_CASES"])
  let output = try #require(ProcessInfo.processInfo.environment["FOX_PICTURES"])
  let renderer = try Renderer()
  print("Renderer", renderer.device?.name ?? "Core Graphics")
  struct Web: Decodable {
    let lines: [String]
    let x, y: Int32
    let visible: Bool
    let cells: [[UInt32]]
    let style: Int32
  }
  for name in ["vim", "git", "monitor", "codex", "claude", "glyphs", "styles", "find"] {
    let screen = Screen(cols: 72, rows: 16)
    let url = URL(fileURLWithPath: input).appendingPathComponent(name + ".vt")
    let web = try JSONDecoder().decode(
      Web.self, from: Data(contentsOf: url.appendingPathExtension("json")))
    screen.replace(try Data(contentsOf: url))
    var view = Viewport()
    if name == "find" {
      view.search = "terminal"
      view.selection = 72 * 3 + 2...72 * 3 + 21
    }
    let image = try #require(renderer.bitmap(screen, view))
    let png = try #require(
      NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
    try png.write(to: URL(fileURLWithPath: output).appendingPathComponent(name + ".png"))
    let cells = screen.cells.flatMap { $0 }
    try #require(cells.count == web.cells.count)
    var differences = 0
    for (c, expected) in zip(cells, web.cells) {
      let f = UInt32(c.flags)
      var bits = f & 3
      if f & 0x700 != 0 { bits |= 4 }
      if f & 64 != 0 { bits |= 8 }
      if f & 32 != 0 { bits |= 16 }
      if f & 128 != 0 { bits |= 32 }
      let actual: [UInt32] = [c.fg, c.bg, bits, c.width == 0 ? 1 : 0]
      if actual != expected {
        if differences == 0 { print(name, "cell", c.text, actual, expected) }
        differences += 1
      }
    }
    #expect(differences == 0, "\(name)")
    if web.visible { #expect(web.style == screen.frame.shape, "\(name)") }
    #expect(web.lines == screen.lines, "\(name)")
    #expect(web.x == screen.frame.x && web.y == screen.frame.y, "\(name)")
    #expect(web.visible == (screen.frame.shape >= 0), "\(name)")
  }
}

@Test func shellEcho() throws {
  var fd: Int32 = -1
  let pid = shell_start(&fd)
  try #require(pid > 0)
  defer { shell_stop(pid, fd) }
  let screen = Screen()
  func readUntil(_ marker: UInt8) throws {
    var buffer = [UInt8](repeating: 0, count: 4096)
    for _ in 0..<16 {
      let n = shell_read(fd, &buffer, 4096)
      try #require(n > 0)
      let bytes = buffer.prefix(Int(n))
      screen.feed(Data(bytes))
      if bytes.contains(marker) { return }
    }
    Issue.record("No echo from test shell")
  }
  try readUntil(36)
  let renderer = try Renderer()
  let frame = Viewport()
  _ = renderer.bitmap(screen, frame)
  var times = [Double]()
  for _ in 0..<32 {
    let start = DispatchTime.now().uptimeNanoseconds
    let bytes = screen.key(0, base: 97, text: "a")
    let n = bytes.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
    try #require(n == 1)
    try readUntil(97)
    let image = renderer.bitmap(screen, frame)
    times.append(Double(DispatchTime.now().uptimeNanoseconds - start) / 1e6)
    #expect(image != nil)
  }
  #expect(screen.lines.joined().contains(String(repeating: "a", count: 32)))
  print("Key to bitmap ms p50", times.sorted()[15], "p95", times.sorted()[30])
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_BENCH"] != nil)) func loadTest() throws
{
  let line = String(repeating: "1234567890", count: 6) + "\r\n"
  let chunk = Data(String(repeating: line, count: 1000).utf8)
  let screen = Screen()
  let start = DispatchTime.now().uptimeNanoseconds
  for _ in 0..<(100_000_000 / chunk.count) { screen.feed(chunk) }
  screen.feed(chunk.prefix(100_000_000 % chunk.count))
  screen.update()
  print("100 MB seconds", Double(DispatchTime.now().uptimeNanoseconds - start) / 1e9)
  #expect(screen.lines.last == "12345678901234")
  #expect(screen.scroll(0).total >= 10000)
  let before = footprint()
  try #require(before > 0)
  let terminals = try (0..<20).map { _ in
    let vt = Screen()
    let renderer = try Renderer()
    for _ in 0..<10 { vt.feed(chunk) }
    _ = renderer.bitmap(vt, Viewport())
    #expect(vt.scroll(0).total >= 10000)
    return (vt, renderer)
  }
  withExtendedLifetime(terminals) {
    print("20 terminals bytes delta", Int64(footprint()) - Int64(before), "baseline", before)
  }
}
