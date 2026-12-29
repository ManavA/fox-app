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
  func liveReplay() async throws {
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
      "node", "apps/server/src/bin.ts", "--host", "127.0.0.1", "--port", String(port),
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
      try await exercise(link)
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
    #expect(try await server.providers().contains { $0.instanceId == "devReplay" })
    _ = try await server.folders(project.path + "/")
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
    await server.notify(.sleep)
    await server.notify(.wake)
    while let state = await states.next() { if case .ready = state { break } }
    await server.notify(.networkChanged)
    let base = try Endpoint(link: link).base
    let store = MemoryStore()
    let token = try await server.pairingToken()
    let model = FoxModel(instanceId: "devReplay", model: "multi-turn")
    let other = try RemoteServer(
      base: base, credential: .pairing(token), model: model, store: store)
    var second = other.connection().makeAsyncIterator()
    var info: ServerInfo?
    while let state = await second.next() {
      if case .ready(let value) = state {
        info = value
        break
      }
    }
    let session = try #require(info?.sessionID)
    try await other.refresh()
    let restored = try RemoteServer(
      base: base, credential: .stored, model: model, expectedEnvironmentID: info?.environmentID,
      store: store)
    var third = restored.shell().makeAsyncIterator()
    #expect(try await third.next() != nil)
    try await server.revoke(sessionID: session)
    let expired = try RemoteServer(
      base: base, credential: .stored, model: model, expectedEnvironmentID: info?.environmentID,
      store: store)
    var last = ConnectionState.connecting
    for await state in expired.connection() {
      last = state
      if case .ready = state { break }
    }
    #expect(last == .needsPairing)
    #expect(await store.data == nil)
  }
#endif

private actor MemoryStore: SessionStore {
  var data: Data?
  func load(base: URL, environmentID: String) -> Data? { data }
  func save(_ value: Data?, base: URL, environmentID: String) { data = value }
}
