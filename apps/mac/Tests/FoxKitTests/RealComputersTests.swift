import Foundation
import Testing

@testable import FoxKit

#if os(macOS)
  /// Two real servers with empty data and one short agent turn on each. FOX_REAL_SERVER names the built server.
  @Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_REAL_SERVER"] != nil)) struct RealComputersTests {
    final class Host {
      let folder: URL
      let process = Process()
      let link: URL

      init(_ name: String, port: Int) async throws {
        let environment = ProcessInfo.processInfo.environment
        folder = FileManager.default.temporaryDirectory.appending(path: "fox-real-" + UUID().uuidString)
        let work = folder.appending(path: "trail-map")
        try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
        try Data("# Trail map\nThis copy lives on \(name).\n".utf8).write(to: work.appending(path: "README.md"))
        process.executableURL = URL(filePath: try #require(environment["FOX_SETUP_TEST_NODE"]))
        process.arguments = [try #require(environment["FOX_REAL_SERVER"]), "--host", "127.0.0.1", "--port", String(port),
          "--auto-bootstrap-project-from-cwd", work.path]
        process.currentDirectoryURL = work
        process.environment = [
          "PATH": environment["PATH"] ?? "", "HOME": folder.path, "TMPDIR": folder.path, "SHELL": "/bin/sh",
          "CODEX_HOME": environment["FOX_REAL_CODEX"] ?? "", "FOXDB_HOME": folder.appending(path: "db").path,
          "T3CODE_HOME": folder.appending(path: "server").path,
          "T3CODE_NO_BROWSER": "1", "T3CODE_TELEMETRY_ENABLED": "false",
        ]
        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        for try await line in output.fileHandleForReading.bytes.lines {
          guard let range = line.range(of: "pairingUrl: ") else { continue }
          link = try #require(URL(string: String(line[range.upperBound...])))
          return
        }
        throw FoxClientError.disconnected
      }

      func stop() {
        if process.isRunning { process.terminate(); process.waitUntilExit() }
      }
      deinit {
        stop()
        try? FileManager.default.removeItem(at: folder)
      }
    }

    func ready(_ server: RemoteServer) async throws -> ServerInfo {
      for await state in server.connection() { if case .ready(let info) = state { return info } }
      throw FoxClientError.disconnected
    }

    func ask(_ server: RemoteServer, through sender: RemoteServer, project: String, mark: String?, word: String) async throws -> String {
      var provider: Provider?
      for _ in 0..<60 {
        provider = try await server.providers().first { $0.driver == "codex" && $0.acceptsMessages && !$0.models.isEmpty }
        if provider != nil { break }
        try await Task.sleep(for: .seconds(1))
      }
      let codex = try #require(provider)
      let model = try #require(codex.models.first { $0.slug.contains("sol") })
      let effort = model.options.first { $0.role == "reasoning" || $0.id.lowercased().contains("effort") }
      let id = ComputerID.join(mark, UUID().uuidString)
      try await sender.send(.firstMessage(FirstMessage(commandID: UUID().uuidString, chat: id, project: project,
        model: FoxModel(instanceId: codex.instanceId, model: model.slug, options: effort.map { [.init($0.id, .choice("low"))] } ?? []),
        permission: "approval-required", workspace: .init(worktree: false, branch: nil), messageID: UUID().uuidString,
        text: "Do not use tools. Reply with only this word: " + word, attachments: [])))
      var answer = ""
      for try await update in server.chat(id) {
        switch update {
        case .snapshot(let rows): answer = rows.last { $0.role == .assistant }?.text ?? answer
        case .upsert(let row) where row.role == .assistant: answer = row.text
        default: continue
        }
        if answer.contains(word) { break }
      }
      print("real answer \(word): \(answer)")
      return id
    }

    func chats(_ server: RemoteServer, until id: String) async throws -> [String] {
      for try await shell in server.shell() where shell.chats.contains(where: { $0.id == id }) { return shell.chats.map(\.id) }
      return []
    }

    @Test(.timeLimit(.minutes(4))) func oneRealChatOnEach() async throws {
      let first = try await Host("Studio", port: 15871), second = try await Host("Laptop", port: 15872)
      defer { first.stop(); second.stop() }
      let model = FoxModel(instanceId: "codex", model: "default")
      let home = try RemoteServer(pairingLink: first.link, model: model)
      let raw = try RemoteServer(pairingLink: second.link, model: model)
      _ = try await ready(home)
      let info = try await ready(raw)
      let peer = raw.marked(as: info.environmentID)
      home.reach(info.environmentID, through: raw)
      var homeShell = home.shell().makeAsyncIterator(), peerShell = peer.shell().makeAsyncIterator()
      let here = try #require(try await homeShell.next()?.projects.first), there = try #require(try await peerShell.next()?.projects.first)
      #expect(ComputerID.computer(there.id) == info.environmentID && ComputerID.computer(here.id) == nil)

      let near: String, far: String
      if ProcessInfo.processInfo.environment["FOX_REAL_TURN"] != nil {
        near = try await ask(home, through: home, project: here.id, mark: nil, word: "Studio")
        far = try await ask(peer, through: home, project: there.id, mark: info.environmentID, word: "Laptop")
      } else {
        near = UUID().uuidString
        far = ComputerID.join(info.environmentID, UUID().uuidString)
        try await home.send(.newChat(projectID: here.id, id: near, title: "Studio"))
        try await home.send(.newChat(projectID: there.id, id: far, title: "Laptop"))
      }
      let own = try await chats(home, until: near), others = try await chats(peer, until: far)
      print("real chats", own.count, others.count, Set(own.map(ComputerID.local)).intersection(others.map(ComputerID.local)).count)
      #expect(own.contains(near) && own.allSatisfy { ComputerID.computer($0) == nil })
      #expect(others.contains(far) && others.allSatisfy { ComputerID.computer($0) == info.environmentID })
      #expect(!own.contains(ComputerID.local(far)) && !others.contains(ComputerID.join(info.environmentID, near)))

      second.stop()
      for await state in raw.connection() { if case .waiting = state { break } }
      try await home.send(.markRead(near, true))
      await #expect(throws: (any Error).self) { try await home.send(.markRead(far, true)) }
    }
  }
#endif
