import CryptoKit
import Foundation

package struct EditableFile: Sendable, Equatable {
  package let text: String
  package let truncated, readOnly, exists: Bool

  package init(text: String, truncated: Bool = false, readOnly: Bool = false, exists: Bool = true) {
    self.text = text
    self.truncated = truncated
    self.readOnly = readOnly
    self.exists = exists
  }
}

package enum FileSave: Sendable { case saved, changedOnDisk }

package protocol ProjectFileWriter: Sendable {
  func editableFile(_ path: String, chat: String) async throws -> EditableFile
  /// Writes only while the file still holds `known`. Without `known` the file is written as it is.
  func saveFile(_ path: String, chat: String, text: String, over known: String?) async throws -> FileSave
}

/// The name a server gives to a text: its UTF-16 length and the hash of its UTF-8 bytes.
package func fileRevision(_ text: String) -> String {
  "\(text.utf16.count):" + SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}

let changedOnDisk = "changed_on_disk"

extension RemoteServer: ProjectFileWriter {
  package func editableFile(_ path: String, chat: String) async throws -> EditableFile {
    struct Input: Encodable {
      let cwd, relativePath: String
      let allowMissing = true
    }
    struct File: Decodable, Sendable {
      let contents: String
      let truncated: Bool
      let readOnly, exists: Bool?
    }
    guard let cwd = await directory(chat) else { throw FoxClientError.disconnected }
    let file: File = try await read("projects.readFile", Input(cwd: cwd, relativePath: path))
    return EditableFile(text: file.contents, truncated: file.truncated, readOnly: file.readOnly ?? false,
      exists: file.exists ?? true)
  }

  package func saveFile(_ path: String, chat: String, text: String, over known: String?) async throws -> FileSave {
    struct Input: Encodable, Sendable {
      let cwd, relativePath, contents: String
      let ifRevisions: [String]?
    }
    guard let cwd = await directory(chat) else { throw FoxClientError.disconnected }
    do {
      try await link.call("projects.writeFile", Input(cwd: cwd, relativePath: path, contents: text,
        ifRevisions: known.map { [fileRevision($0)] }))
      return .saved
    } catch FoxClientError.rejected(changedOnDisk) { return .changedOnDisk }
  }
}
