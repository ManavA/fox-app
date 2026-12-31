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

@Test func terminalEchoWithFixture() throws {
  let screen = Screen()
  screen.feed(Data("trail-map $ ".utf8))
  let renderer = try Renderer()
  let frame = Viewport()
  for _ in 0..<32 {
    let input = screen.key(0, base: 97, text: "a")
    #expect(input == Data("a".utf8))
    screen.feed(input)
    #expect(renderer.bitmap(screen, frame) != nil)
  }
  #expect(screen.lines.joined().contains(String(repeating: "a", count: 32)))
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_TERM_LIVE"] == "1"))
func shellEcho() throws {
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

private let bench = ProcessInfo.processInfo.environment["FOX_BENCH"] == "1"

private func diagnostic(_ i: Int) -> String {
  "\u{1b}[3\(i % 6 + 1)mBuild/File\(i % 317).swift:\(i):8: warning:\u{1b}[0m café λ 未使用の変数 \(i % 97)\r\n"
}

private func corpus() -> Data {
  var output = ""
  for i in 0..<256 {
    output += diagnostic(i)
    if i % 16 == 0 {
      output += String(repeating: "long/path/with spaces/📁/日本語/", count: 48) + "\r\n"
      output += "\u{1b}[?1049h"
      for frame in 0..<3 {
        output += "\u{1b}[H\u{1b}[2J"
        for row in 1...24 {
          output +=
            "\u{1b}[\(row);1H\u{1b}[1;36mPID \(row * 34)  CPU \(i + frame)%\u{1b}[0m  worker ┃ "
            + String(repeating: "█", count: row)
        }
      }
      output += "\u{1b}[?1049l"
    }
  }
  return Data(output.utf8)
}

@MainActor private final class Target {
  let renderer: Renderer
  let texture: MTLTexture?
  var image: CGImage?
  init() throws {
    renderer = try Renderer.shared.get()
    if let device = renderer.device {
      let d = MTLTextureDescriptor.texture2DDescriptor(
        pixelFormat: .bgra8Unorm, width: 1440, height: 912, mipmapped: false)
      d.usage = .renderTarget
      d.storageMode = .private
      texture = device.makeTexture(descriptor: d)
      try #require(texture != nil)
    } else {
      texture = nil
    }
  }
  func draw(_ frame: DisplayFrame) -> Bool {
    autoreleasepool {
      if let texture { return renderer.draw(frame, Viewport(), to: texture, scale: 2) }
      image = renderer.bitmap(frame, Viewport())
      return image != nil
    }
  }
}

@MainActor @Test(.enabled(if: bench)) func terminalMemory() async throws {
  let data = Data((0..<10_000).map(diagnostic).joined().utf8)
  let before = footprint()
  try #require(before > 0)
  let terminals = await Task.detached {
    (0..<20).map { _ in
      let engine = Engine(.init(cols: 80, rows: 24))
      engine.receive(.snapshot(data))
      engine.access {
        #expect($0.scroll(0).total >= 10000)
        for _ in 0..<1000 { if !$0.compressStep() { break } }
      }
      return engine
    }
  }.value
  let buffers = try Renderer.shared.get().device == nil ? 1 : 2
  let surfaces = try (0..<(3 * buffers)).map { index in
    let target = try Target()
    #expect(target.draw(terminals[index % 3].frame()))
    return target
  }
  withExtendedLifetime((terminals, surfaces)) {
    let delta = Double(Int64(footprint()) - Int64(before)) / 1e6
    print(
      "20 × 10,000 mixed lines, 3 visible 1440×912, buffers/view", buffers,
      "idle physical delta MB", delta,
      "goal <160, baseline bytes", before)
    #expect(delta < 160)
  }
  if buffers == 2 {
    let third = try (0..<3).map { i in
      let target = try Target()
      #expect(target.draw(terminals[i].frame()))
      return target
    }
    withExtendedLifetime((terminals, surfaces, third)) {
      print(
        "Triple-buffered active physical delta MB", Double(Int64(footprint()) - Int64(before)) / 1e6
      )
    }
  }
}

private func now() -> UInt64 { DispatchTime.now().uptimeNanoseconds }

private final class Traffic: @unchecked Sendable {
  private let lock = NSLock()
  private var sent: UInt64?
  private var times = [Double]()
  private var bytes = 0
  private var failed = false
  let total = 100_000_000
  let engine = Engine(.init(cols: 80, rows: 24))
  var complete: Bool { lock.withLock { failed || bytes >= total && sent == nil } }
  var success: Bool { lock.withLock { !failed } }
  func samples() -> [Double] { lock.withLock { times.sorted() } }
  func received() -> Int { lock.withLock { bytes } }
  func key(_ fd: Int32) {
    let ready = lock.withLock {
      guard bytes > 0, bytes < total - 1_000_000, sent == nil, times.count < 200 else {
        return false
      }
      sent = now()
      return true
    }
    if ready {
      let key = engine.access { $0.key(50, mods: 1, consumed: 1, base: 96, text: "~") }
      let n = key.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
      if n != 1 { lock.withLock { failed = true } }
    }
  }
  func consume(_ fd: Int32) {
    var buffer = [UInt8](repeating: 0, count: 32768)
    let deadline = now() + 60_000_000_000
    while !complete && now() < deadline {
      let n = Int(shell_read(fd, &buffer, buffer.count))
      guard n > 0 else { break }
      let chunk = Data(buffer.prefix(n))
      engine.receive(.output(chunk))
      let echo = chunk.contains(126)
      lock.withLock {
        bytes += n - (echo ? 1 : 0)
        if echo, let start = sent {
          times.append(Double(now() - start) / 1e6)
          sent = nil
        }
      }
    }
    lock.withLock { failed = bytes != total || sent != nil }
  }
}

@MainActor @Test(.enabled(if: bench), .timeLimit(.minutes(2))) func mixedPTY() async throws {
  var m: Int32 = -1
  var s: Int32 = -1
  try #require(echo_pty(&m, &s) == 0)
  let master = m
  let slave = s
  defer {
    close(master)
    close(slave)
  }
  let chunk = corpus()
  try #require(!chunk.contains(126))
  let traffic = Traffic()
  let target = try Target()
  let warm = await Task.detached {
    traffic.engine.receive(.snapshot(Data()))
    return traffic.engine.frame()
  }.value
  try #require(target.draw(warm))
  var last = now()
  var gap: UInt64 = 0
  let heartbeat = DispatchSource.makeTimerSource(queue: .main)
  heartbeat.schedule(deadline: .now(), repeating: .milliseconds(1), leeway: .nanoseconds(0))
  heartbeat.setEventHandler {
    let time = now()
    gap = max(gap, time - last)
    last = time
  }
  heartbeat.resume()
  defer { heartbeat.cancel() }
  let start = now()
  let reader = Task.detached { traffic.consume(master) }
  let writer = Task.detached {
    var count = 0
    while count < traffic.total && !traffic.complete {
      var key: UInt8 = 0
      if read(slave, &key, 1) == 1 {
        guard write(slave, &key, 1) == 1 else { return false }
      }
      let offset = count % chunk.count
      let n = chunk.withUnsafeBytes {
        write(
          slave, $0.baseAddress! + offset, min(chunk.count - offset, traffic.total - count, 4096))
      }
      guard n > 0 else { return false }
      count += n
    }
    return count == traffic.total
  }
  var frames = 0
  var skipped = 0
  var next = start
  let interval: UInt64 = 1_000_000_000 / 120
  var drawn = true
  repeat {
    if frames % 3 == 0 { traffic.key(master) }
    let frame = await Task.detached(priority: .userInitiated) { traffic.engine.frame() }.value
    drawn = target.draw(frame) && drawn
    frames += 1
    next += interval
    let t = now()
    if t > next {
      let late = (t - next) / interval + 1
      skipped += Int(late)
      next += late * interval
    }
    try await Task.sleep(nanoseconds: next - t)
  } while !traffic.complete
  await reader.value
  let ok = await writer.value
  let final = await Task.detached { traffic.engine.frame() }.value
  try #require(
    target.draw(final) && drawn && ok && traffic.success && traffic.received() == traffic.total)
  let duration = Double(now() - start) / 1e9
  let samples = traffic.samples()
  try #require(samples.count >= 5)
  print(
    "Mixed PTY 100 MB", target.renderer.device?.name ?? "Core Graphics", "MB/s", 100 / duration,
    "120 Hz target, actual fps", Double(frames) / duration, "missed", skipped)
  print(
    "Longest main queue gap ms (1 ms probe)", Double(gap) / 1e6, "key to parsed PTY echo ms n",
    samples.count, "p50", samples[samples.count / 2], "p95", samples[samples.count * 95 / 100],
    "max", samples.last!)
}
