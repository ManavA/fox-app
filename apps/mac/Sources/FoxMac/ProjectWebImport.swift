import AppKit
import FoxKit
import UniformTypeIdentifiers

enum ProjectWebImport {
  static func chats(_ data: Data) throws -> [JSONValue] {
    let root = try JSONDecoder().decode(JSONValue.self, from: data)
    let records = root.fields["conversations"]?.elements ?? root.elements
    return records.compactMap { record in
      let fields = record.fields
      let claude = fields["chat_messages"] != nil
      guard let id = (fields["uuid"] ?? fields["id"] ?? fields["conversation_id"])?.string,
        id.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil
      else { return nil }
      let created = date(fields[claude ? "created_at" : "create_time"]) ?? Date(timeIntervalSince1970: 0)
      let updated = date(fields[claude ? "updated_at" : "update_time"]) ?? created
      var messages: [[String: JSONValue]] = []
      if claude {
        messages = (fields["chat_messages"]?.elements ?? []).compactMap {
          let item = $0.fields
          let text = item["text"]?.string ?? (item["content"]?.elements ?? [])
            .compactMap { $0.fields["text"]?.string }.joined(separator: "\n")
          guard let sender = item["sender"]?.string, ["human", "assistant"].contains(sender), !text.isEmpty else { return nil }
          return message(sender == "human" ? "user" : sender, text: text, at: date(item["created_at"]) ?? created)
        }
      } else {
        let nodes = fields["mapping"]?.fields ?? [:]
        var next = fields["current_node"]?.string
        var visited = Set<String>()
        while let key = next, visited.insert(key).inserted, let node = nodes[key]?.fields {
          next = node["parent"]?.string
          guard let item = node["message"]?.fields, let role = item["author"]?.fields["role"]?.string,
            ["user", "assistant"].contains(role) else { continue }
          let parts = item["content"]?.fields["parts"]?.elements ?? []
          let text = parts.compactMap(\.string).joined(separator: "\n")
          if !text.isEmpty { messages.append(message(role, text: text, at: date(item["create_time"]) ?? created)) }
        }
        messages.reverse()
      }
      guard !messages.isEmpty else { return nil }
      return .object([
        "source": .string(claude ? "claude" : "chatgpt"), "id": .string(id),
        "title": .string(String(((fields["name"] ?? fields["title"])?.string ?? "Untitled chat").prefix(500))),
        "createdAt": .string(created.ISO8601Format()), "updatedAt": .string(updated.ISO8601Format()),
        "messages": .array(messages.suffix(1_000).map(JSONValue.object)),
        "omittedMessageCount": .number(Double(max(0, messages.count - 1_000))), "omittedMedia": .bool(false),
      ])
    }
  }

  private static func date(_ value: JSONValue?) -> Date? {
    if case .number(let seconds) = value { return Date(timeIntervalSince1970: seconds) }
    guard let value = value?.string else { return nil }
    return ISO8601DateFormatter().date(from: value)
      ?? (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(value))
  }

  private static func message(_ role: String, text: String, at date: Date) -> [String: JSONValue] {
    ["role": .string(role), "text": .string(String(text.prefix(4 * 1024 * 1024))), "createdAt": .string(date.ISO8601Format())]
  }

  static func known(_ chats: [JSONValue], on server: RemoteServer) async throws -> Set<String> {
    let refs = chats.map { JSONValue.object(["id": $0.fields["id"] ?? .null, "source": $0.fields["source"] ?? .null]) }
    var known = Set<String>()
    for start in stride(from: 0, to: refs.count, by: 5_000) {
      let result = try await server.projectSettingsRequest("webChats.find", ["chats": .array(Array(refs.dropFirst(start).prefix(5_000)))])
      known.formUnion((result.fields["chats"]?.elements ?? []).compactMap { $0.fields["id"]?.string })
    }
    return known
  }

  static func send(_ chats: [JSONValue], to project: String, on server: RemoteServer) async throws {
    for start in stride(from: 0, to: chats.count, by: 50) {
      try Task.checkCancellation()
      _ = try await server.projectSettingsRequest("webChats.import", [
        "projectId": .string(project), "chats": .array(Array(chats.dropFirst(start).prefix(50))),
      ])
    }
  }

  static func read(_ url: URL) throws -> Data {
    let access = url.startAccessingSecurityScopedResource()
    defer { if access { url.stopAccessingSecurityScopedResource() } }
    let limit = 100 * 1024 * 1024
    if url.pathExtension.lowercased() != "zip" {
      guard try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0 <= limit else {
        throw FoxClientError.rejected("The export is too large.")
      }
      return try Data(contentsOf: url)
    }
    let unzip = Process()
    let output = Pipe()
    unzip.executableURL = URL(filePath: "/usr/bin/unzip")
    unzip.arguments = ["-p", url.path, "conversations.json"]
    unzip.standardOutput = output
    unzip.standardError = FileHandle.nullDevice
    try unzip.run()
    var data = Data()
    while data.count <= limit, let chunk = try output.fileHandleForReading.read(upToCount: 65_536), !chunk.isEmpty {
      data.append(chunk)
    }
    if data.count > limit, unzip.isRunning { unzip.terminate() }
    unzip.waitUntilExit()
    guard data.count <= limit, unzip.terminationStatus == 0 else {
      throw FoxClientError.rejected("Could not read conversations.json from this export.")
    }
    return data
  }
}

extension Settings {
  func pickProjectImportFile(_ server: RemoteServer, target: ProjectSettingsState.Target) {
    guard let window else { return }
    let panel = NSOpenPanel()
    panel.title = "Import from ChatGPT or Claude"
    panel.prompt = "Choose file"
    panel.allowedContentTypes = [.json, .zip]
    panel.beginSheetModal(for: window) { [weak self] response in
      guard response == .OK, let self, let url = panel.url else { return }
      projectOperation("Could not read this export") { [weak self] in
        guard let self else { return }
        let chats = try await Task.detached { try ProjectWebImport.chats(ProjectWebImport.read(url)) }.value
        let existing = try await ProjectWebImport.known(chats, on: server)
        let sheet = ProjectSettingsSheet("Import from ChatGPT or Claude",
          "Your file is read on this computer. Only the chats you pick are added to Fox.", style: self.workspace.s)
        let projects = target.shell.projects
        let names = ["New project"] + distinctDisplayNames(projects.map(\.name))
        let destination = sheet.choice("Import to", names, names[0])
        let name = sheet.field("Project name", "Imported chats")
        let choices = chats.map { chat in
          sheet.check(chat.fields["title"]?.string ?? "Untitled chat", !existing.contains(chat.fields["id"]?.string ?? ""))
        }
        if chats.isEmpty { sheet.note("No importable chats found.") }
        sheet.present(on: window, submit: "Import") { [weak self] in
          let selected = zip(chats, choices).filter { $0.1.state == .on }.map(\.0)
          guard !selected.isEmpty else { return "Choose chats to import." }
          let index = destination.indexOfSelectedItem
          let projectName = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
          guard index > 0 || !projectName.isEmpty else { return "Project name is required." }
          self?.projectOperation("Could not import chats") {
            let id = index > 0 ? projects[index - 1].id : try await server.createPaletteProject(named: projectName).id
            try await ProjectWebImport.send(selected, to: id, on: server)
          }
          return nil
        }
      }
    }
  }
}
