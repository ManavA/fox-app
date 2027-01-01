import Foundation

package struct FileFetchProgress: Sendable {
  package let loaded: Int64
  /// `nil` while the server has not said how large the file is.
  package let size: Int64?
}

extension ProjectFilesReader {
  package func filePage(_ path: String, chat: String) async throws -> String { throw FoxClientError.disconnected }

  package func fetchFile(_ path: String, cwd: String, chat: String, to file: URL,
    progress: @escaping @Sendable (FileFetchProgress) -> Void) async throws
  {
    try await asset(["_tag": "workspace-file", "threadId": chat, "path": path]).write(to: file)
  }
}

extension RemoteServer {
  /// The server does not know a new chat before its first message, only its folder.
  package func pageResource(_ path: String, chat: String) async -> [String: String] {
    if let folder = draftFolders.withLock({ $0[chat] }), await link.directory(chat) == nil {
      return ["_tag": "draft-workspace-file", "cwd": folder, "path": path]
    }
    return ["_tag": "workspace-file", "threadId": chat, "path": path]
  }

  package func filePage(_ path: String, chat: String) async throws -> String {
    struct Asset: Decodable, Sendable { let relativeUrl: String }
    let asset: Asset = try await read("assets.createUrl", ["resource": pageResource(path, chat: chat)])
    return asset.relativeUrl
  }

  /// Writes a file of the chat's folder to this computer. Ending the task ends the transfer.
  package func fetchFile(_ path: String, cwd: String, chat: String, to file: URL,
    progress: @escaping @Sendable (FileFetchProgress) -> Void) async throws
  {
    struct Asset: Decodable, Sendable { let relativeUrl: String }
    let separator = cwd.hasPrefix("/") ? "/" : "\\"
    let full = cwd + (cwd.hasSuffix(separator) ? "" : separator) + path.replacingOccurrences(of: "/", with: separator)
    let asset: Asset = try await read("assets.createUrl", ["resource": [
      "_tag": "media-file", "threadId": chat, "path": full, "disposition": "attachment",
    ]])
    try await link.download(asset.relativeUrl, to: file, progress: progress)
  }
}

extension URLSession {
  func save(_ request: URLRequest, to file: URL, progress: @Sendable (FileFetchProgress) -> Void) async throws {
    let (stream, response) = try await bytes(for: request)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      throw FoxClientError.rejected("File transfer")
    }
    let size = response.expectedContentLength > 0 ? response.expectedContentLength : nil
    guard FileManager.default.createFile(atPath: file.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
    let handle = try FileHandle(forWritingTo: file)
    defer { try? handle.close() }
    var part = Data(), loaded: Int64 = 0
    let step = 262_144
    part.reserveCapacity(step)
    progress(.init(loaded: 0, size: size))
    for try await byte in stream {
      part.append(byte)
      guard part.count == step else { continue }
      try Task.checkCancellation()
      try handle.write(contentsOf: part)
      loaded += Int64(step)
      part.removeAll(keepingCapacity: true)
      progress(.init(loaded: loaded, size: size))
    }
    try handle.write(contentsOf: part)
    loaded += Int64(part.count)
    if let size, loaded != size { throw FoxClientError.disconnected }
    progress(.init(loaded: loaded, size: size))
  }
}
