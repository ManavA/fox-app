import Foundation
import FoxKit
import Testing

final class ComputerServer: @unchecked Sendable {
  static var node: String? { ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] }
  let base: URL
  private let child = Process()
  private let lifetime = Pipe()

  init(_ id: String, _ label: String, chats: Int = 3, port: Int = 0) async throws {
    let script = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "computer-server.mjs")
    let output = Pipe()
    child.executableURL = URL(filePath: try #require(Self.node))
    child.arguments = [script.path, id, label, String(chats), String(port)]
    var environment = ["PATH": "/usr/bin:/bin"]
    if id == "device-fixture", let pictures = ProcessInfo.processInfo.environment["FOX_DEVICE_PICTURES"] {
      environment["FOX_DEVICE_PICTURES"] = pictures
    }
    child.environment = environment
    child.standardInput = lifetime
    child.standardOutput = output
    child.standardError = FileHandle.standardError
    try child.run()
    var lines = output.fileHandleForReading.bytes.lines.makeAsyncIterator()
    base = URL(string: "http://127.0.0.1:\(try #require(try await lines.next().flatMap(Int.init)))")!
  }

  func stop() { try? lifetime.fileHandleForWriting.close() }
  deinit { stop() }

  func client() throws -> RemoteServer {
    try RemoteServer(base: base, credential: .bearer("fixture"),
      model: FoxModel(instanceId: "codex", model: "gpt-5.6-sol"))
  }

  @discardableResult func ask(_ path: String) async throws -> Data {
    try await URLSession.shared.data(from: base.appending(path: "test/" + path)).0
  }

  func requests(_ tag: String = "orchestration.dispatchCommand") async throws -> [[String: Any]] {
    let rows = try JSONSerialization.jsonObject(with: await ask("log")) as? [[String: Any]] ?? []
    return rows.filter { $0["tag"] as? String == tag }.compactMap { $0["payload"] as? [String: Any] }
  }
}

func ready(_ server: RemoteServer) async throws {
  for await state in server.connection() {
    if case .ready = state { return }
    if case .failed(let reason) = state { throw FoxClientError.rejected("\(reason)") }
  }
  throw FoxClientError.disconnected
}
