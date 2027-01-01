import Foundation

extension RemoteServer {
  func read<I: Encodable & Sendable, O: Decodable & Sendable>(_ tag: String, _ input: I, marking: Bool = true)
    async throws -> O
  {
    let data = try await link.response(tag, input, marking: marking)
    return try JSONDecoder().decode(ResultFrame<O>.self, from: data).exit.value
  }
  public func upload(name: String, mime: String, data: Data) async throws -> Attachment {
    struct Input: Encodable {
      let type: Attachment.Kind
      let name, mimeType: String
      let sizeBytes: Int
    }
    struct Slot: Decodable { let attachmentId, relativeUrl: String }
    let type: Attachment.Kind =
      ["image/png", "image/jpeg", "image/webp", "image/gif"].contains(mime) ? .image : .file
    let slot: Slot = try await read(
      "attachments.createUploadUrl",
      Input(type: type, name: name, mimeType: mime, sizeBytes: data.count))
    do {
      _ = try await link.transfer(slot.relativeUrl, bytes: data, mime: mime)
    } catch {
      try? await link.call("attachments.delete", ["attachmentId": slot.attachmentId])
      throw error
    }
    return Attachment(
      type: type, id: slot.attachmentId, name: name, mimeType: mime, sizeBytes: data.count)
  }
  package func uploadTerminalFile(_ url: URL, threadID: ChatID,
    progress: (@Sendable (Double) -> Void)? = nil
  ) async throws -> String {
    struct Input: Encodable {
      let type = "file"
      let terminalThreadId, name, mimeType: String
      let sizeBytes: Int
    }
    struct Slot: Decodable { let attachmentId, relativeUrl: String; let terminalPath: String? }
    let maximum = 50 * 1024 * 1024
    let attributes = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
    guard attributes.isRegularFile == true else {
      throw FoxClientError.rejected("Folders cannot be uploaded.")
    }
    guard let size = attributes.fileSize, size <= maximum else {
      throw FoxClientError.rejected("The file is too large to upload.")
    }
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    let data = try handle.read(upToCount: maximum + 1) ?? Data()
    guard data.count <= maximum else { throw FoxClientError.rejected("The file is too large to upload.") }
    try Task.checkCancellation()
    let mime = "application/octet-stream"
    let slot: Slot = try await read("attachments.createUploadUrl",
      Input(terminalThreadId: threadID, name: url.lastPathComponent, mimeType: mime, sizeBytes: data.count))
    do {
      guard let path = slot.terminalPath else {
        throw FoxClientError.rejected("Update the terminal server to upload files.")
      }
      _ = try await link.transfer(slot.relativeUrl, bytes: data, mime: mime, uploadProgress: progress)
      try Task.checkCancellation()
      return path
    } catch {
      let link = link
      Task.detached { try? await link.call("attachments.delete", ["attachmentId": slot.attachmentId]) }
      throw error
    }
  }

  public func asset(_ resource: [String: String]) async throws -> Data {
    struct Asset: Decodable { let relativeUrl: String }
    let asset: Asset = try await read("assets.createUrl", ["resource": resource])
    return try await link.transfer(asset.relativeUrl)
  }
}
