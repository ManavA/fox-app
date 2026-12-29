import Foundation
import Testing

@testable import FoxKit

#if os(macOS)
  import Darwin

  private func availablePort() throws -> Int {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { throw FoxClientError.disconnected }
    defer { close(fd) }
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    var length = socklen_t(address.sin_len)
    let ok = withUnsafeMutablePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(fd, $0, length) == 0 && getsockname(fd, $0, &length) == 0
      }
    }
    let port = Int(UInt16(bigEndian: address.sin_port))
    guard ok, port > 15300 else { throw FoxClientError.invalidEndpoint }
    return port
  }

  @Test(
    .enabled(if: ProcessInfo.processInfo.environment["FOX_KIT_LIVE"] == "1"),
    .timeLimit(.minutes(1)))
  func liveReplay() async throws { try await isolatedServer(exercise) }

  @Test(
    .enabled(if: ProcessInfo.processInfo.environment["FOX_TERM_LIVE"] == "1"),
    .timeLimit(.minutes(1)))
  func liveTerminal() async throws {
    try await isolatedServer(terminalViewers, built: true)
  }

  private func isolatedServer(_ run: (URL) async throws -> Void, built: Bool = false) async throws {
    let mac = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let tmp = mac.appending(path: ".build/replay-" + UUID().uuidString)
    let work = tmp.appending(path: "work")
    try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let port = try availablePort()
    let base = "http://127.0.0.1:\(port)"
    let process = Process()
    process.currentDirectoryURL = mac.deletingLastPathComponent().deletingLastPathComponent()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    process.arguments = [
      "node", built ? "apps/server/dist/bin.mjs" : "apps/server/src/bin.ts", "--host", "127.0.0.1",
      "--port", String(port),
      "--dev-url", base, "--auto-bootstrap-project-from-cwd", work.path,
    ]
    process.environment = [
      "PATH": ProcessInfo.processInfo.environment["PATH"] ?? "",
      "HOME": tmp.path, "TMPDIR": tmp.path, "SHELL": "/bin/sh",
      "T3CODE_HOME": tmp.appending(path: "server").path,
      "T3CODE_NO_BROWSER": "1", "T3CODE_TELEMETRY_ENABLED": "false",
    ]
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = FileHandle.nullDevice
    try process.run()
    defer {
      if process.isRunning { process.terminate() }
      process.waitUntilExit()
    }
    for try await line in pipe.fileHandleForReading.bytes.lines {
      guard let range = line.range(of: "pairingUrl: ") else { continue }
      let raw = String(line[range.upperBound...])
      guard raw.hasPrefix(base + "/pair#token="), let link = URL(string: raw) else {
        throw FoxClientError.invalidEndpoint
      }
      try await run(link)
      return
    }
    throw FoxClientError.disconnected
  }

  private func exercise(_ link: URL) async throws {
    let server = try RemoteServer(
      pairingLink: link, model: FoxModel(instanceId: "devReplay", model: "multi-turn"))
    var states = server.connection().makeAsyncIterator()
    var shell = server.shell().makeAsyncIterator()
    let initial = try #require(try await shell.next())
    let project = try #require(initial.projects.first)
    let id = UUID().uuidString
    var mirror = server.shell().makeAsyncIterator()
    #expect(try await mirror.next() == initial)
    try await server.send(.newChat(projectID: project.id, id: id, title: "Replay"))
    while let state = try await shell.next() {
      if state.chats.contains(where: { $0.id == id }) { break }
    }
    var chat = server.chat(id).makeAsyncIterator()
    guard case .snapshot(let rows) = try await chat.next() else {
      throw FoxClientError.invalidFrame
    }
    #expect(rows.isEmpty)
    let mirrored = try #require(try await mirror.next())
    #expect(mirrored.chats.contains { $0.id == id })
    try await server.send(.message(id, text: "First sample"))
    var messages: [ChatMessage] = []
    while let update = try await chat.next() {
      if case .upsert(let row) = update, row.role == .user {
        messages.append(row)
        break
      }
    }
    try await server.send(.stop(id))

    let term = server.terminal(TerminalRef(chatID: id), size: TerminalSize(cols: 80, rows: 24))
    var events = term.events().makeAsyncIterator()
    guard case .snapshot = try await events.next() else { throw FoxClientError.invalidFrame }
    try await term.write(Data("echo $((181+322))ready\r".utf8))
    var output = ""
    while let event = try await events.next() {
      if case .exit = event { throw FoxClientError.rejected("Terminal exited before echo") }
      if case .output(let bytes) = event {
        output += String(decoding: bytes, as: UTF8.self)
        if output.contains("503ready") { break }
      }
    }
    #expect(output.contains("503ready"))
    try await term.resize(.init(cols: 94, rows: 30))

    try await server.send(.message(id, text: "Second sample"))
    await server.link.cut()
    var dropped = false
    while let state = await states.next() {
      if case .waiting = state { dropped = true }
      if case .ready = state, dropped { break }
    }
    #expect(dropped)
    try await term.write(Data("echo $((101+122))resumed\r".utf8))
    while let event = try await events.next() {
      if case .exit = event { throw FoxClientError.rejected("Terminal exited before echo") }
      if case .output(let bytes) = event {
        output += String(decoding: bytes, as: UTF8.self)
        if output.contains("223resumed") { break }
      }
    }
    #expect(output.contains("223resumed"))
    #expect(output.components(separatedBy: "503ready").count == 2)
    try await server.send(.message(id, text: "Barrier"))
    while let update = try await chat.next() {
      if case .snapshot = update {
        Issue.record("Expected cursor replay")
        break
      }
      if case .upsert(let row) = update, row.role == .user {
        messages.append(row)
        if row.text == "Barrier" { break }
      }
    }
    #expect(messages.map(\.text) == ["First sample", "Second sample", "Barrier"])
    try await server.send(.stop(id))
    try await server.send(.rename(id, title: "Reconnected"))
    while let state = try await shell.next() {
      #expect(
        initial.chats.allSatisfy { original in state.chats.contains { $0.id == original.id } })
      if state.chats.contains(where: { $0.id == id && $0.title == "Reconnected" }) { break }
    }
    var snapshot = server.chat(id).makeAsyncIterator()
    guard case .snapshot(let history) = try await snapshot.next() else {
      throw FoxClientError.invalidFrame
    }
    #expect(history.filter { $0.role == .user }.map(\.id) == messages.map(\.id))
    try await server.send(.archive(id))
    try await server.send(.unarchive(id))
  }

  private func terminalViewers(_ link: URL) async throws {
    let auth = SignIn(try Endpoint(link: link), expectedID: nil)
    let model = FoxModel(instanceId: "devReplay", model: "multi-turn")
    let a = RemoteServer(auth: auth, model: model)
    let b = RemoteServer(auth: auth, model: model)
    var states = a.connection().makeAsyncIterator()
    var shell = a.shell().makeAsyncIterator()
    let project = try #require(try await shell.next()?.projects.first)
    let id = UUID().uuidString
    try await a.send(.newChat(projectID: project.id, id: id, title: "Terminal"))
    while let state = try await shell.next() {
      if state.chats.contains(where: { $0.id == id }) { break }
    }
    var mirror = b.shell().makeAsyncIterator()
    _ = try await mirror.next()
    let ref = TerminalRef(chatID: id)
    let large = TerminalSize(cols: 94, rows: 30)
    let small = TerminalSize(cols: 60, rows: 18)
    let first = try #require(a.terminal(ref, size: .init(cols: 80, rows: 24)) as? any GridSession)
    let second = try #require(b.terminal(ref, size: small) as? any GridSession)
    var one = first.gridEvents().makeAsyncIterator()
    var text = ""
    var grid: TerminalSize?
    func read(until marker: String) async throws {
      while let event = try await one.next() {
        switch event {
        case .size(let size): grid = size
        case .terminal(.snapshot(let data)):
          text = String(decoding: data, as: UTF8.self)
          if marker.isEmpty { return }
        case .terminal(.output(let data)): text += String(decoding: data, as: UTF8.self)
        case .terminal(.exit): throw FoxClientError.disconnected
        default: continue
        }
        if text.contains(marker) { return }
      }
      throw FoxClientError.disconnected
    }
    try await read(until: "")
    try await first.resize(large)
    try await first.write(Data("stty size; echo $((100+1))ready\r".utf8))
    try await read(until: "101ready")
    #expect(grid == large && text.contains("30 94"))
    var two = second.gridEvents().makeAsyncIterator()
    guard case .size(let shared) = try await two.next() else { throw FoxClientError.invalidFrame }
    #expect(shared == large)
    try await second.resize(small)
    try await first.write(Data("stty size; echo $((100+2))shared\r".utf8))
    try await read(until: "102shared")
    #expect(text.components(separatedBy: "30 94").count == 3)
    try await second.takeOver(small)
    try await first.write(Data("stty size; echo $((100+3))small\r".utf8))
    try await read(until: "103small")
    #expect(grid == small && text.contains("18 60"))
    var otherGrid = shared
    var otherText = ""
    while let event = try await two.next() {
      switch event {
      case .size(let size): otherGrid = size
      case .terminal(.snapshot(let data)): otherText = String(decoding: data, as: UTF8.self)
      case .terminal(.output(let data)): otherText += String(decoding: data, as: UTF8.self)
      default: continue
      }
      if otherText.contains("103small") { break }
    }
    #expect(otherGrid == small && otherText.contains("18 60"))
    await a.link.cut()
    var dropped = false
    while let state = await states.next() {
      if case .waiting = state, !dropped {
        dropped = true
        try await second.write(
          Data(
            "i=0; while [ $i -lt 128 ]; do echo line-$i-end; i=$((i+1)); done; echo $((100+4))offline\r"
              .utf8))
      }
      if case .ready = state, dropped { break }
    }
    try await read(until: "104offline")
    try await first.write(Data("echo $((100+5))resumed\r".utf8))
    try await read(until: "105resumed")
    for marker in ["101ready", "102shared", "103small", "104offline", "105resumed"] {
      #expect(text.components(separatedBy: marker).count == 2)
    }
    let burst = (0..<128).map { "line-\($0)-end" }
    let lines = text.components(separatedBy: "\r\n").filter { $0.hasPrefix("line-") }
    #expect(lines == burst)
    #expect(dropped && grid == small)
    print("Live terminal: 94x30 shared, 60x18 takeover, offline output and resume checked")
  }
#endif
