import Foundation

extension RemoteServer {
  func read<I: Encodable & Sendable, O: Decodable & Sendable>(_ tag: String, _ input: I)
    async throws -> O
  {
    let data = try await link.response(tag, input)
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
  public func asset(_ resource: [String: String]) async throws -> Data {
    struct Asset: Decodable { let relativeUrl: String }
    let asset: Asset = try await read("assets.createUrl", ["resource": resource])
    return try await link.transfer(asset.relativeUrl)
  }
}
