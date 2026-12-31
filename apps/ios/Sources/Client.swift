import Foundation

struct PhonePair {
  let base: URL
  let token: String
  init(_ address: String, _ code: String) throws {
    var raw = address.trimmingCharacters(in: .whitespacesAndNewlines)
    if let wrapper = URLComponents(string: raw),
      ["foxapp", "t3code", "t3nitro"].contains(wrapper.scheme), wrapper.host == "pair",
      let nested = wrapper.queryItems?.first(where: { $0.name == "pairingUrl" })?.value
    {
      raw = nested
    }
    if !raw.contains("://") {
      let host = raw.split(separator: ":").first ?? ""
      raw =
        (host.hasSuffix(".local") || host.allSatisfy({ $0.isNumber || $0 == "." })
          ? "http://" : "https://") + raw
    }
    guard let url = URL(string: raw) else { throw FoxClientError.invalidEndpoint }
    if url.fragment != nil {
      let endpoint = try Endpoint(link: url)
      guard case .pairing(let value) = endpoint.credential else {
        throw FoxClientError.invalidEndpoint
      }
      if let hosted = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(
        where: { $0.name == "host" })?.value
      {
        guard let target = URL(string: hosted) else { throw FoxClientError.invalidEndpoint }
        base = try Endpoint(base: target, credential: .pairing(value)).base
      } else {
        base = endpoint.base
      }
      token = value
    } else {
      token = code.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !token.isEmpty else { throw FoxClientError.invalidEndpoint }
      base = try Endpoint(base: url, credential: .pairing(token)).base
    }
  }
}
extension ChatStatus {
  var rank: Int {
    switch self {
    case .needsYou: 0
    case .working: 1
    case .done: 2
    case .idle: 3
    }
  }
  var label: String {
    switch self {
    case .needsYou: "Needs you"
    case .working: "Working"
    case .done: "New result"
    case .idle: "Idle"
    }
  }
}

private struct Envelope<Value: Decodable>: Decodable {
  struct Exit: Decodable { let value: Value }
  let exit: Exit
}
extension RemoteServer {
  func fetch<T: Decodable & Sendable, Input: Encodable & Sendable>(_ name: String, _ input: Input)
    async throws -> T
  {
    let data = try await link.response(name, input)
    return try JSONDecoder().decode(Envelope<T>.self, from: data).exit.value
  }
  func upload(_ data: Data, base: URL) async throws -> Attachment {
    struct ImageInfo: Encodable {
      let name: String
      let mimeType: String
      let sizeBytes: Int
      let type = "image"
    }
    struct Ticket: Decodable { let attachmentId, relativeUrl: String }
    let info = ImageInfo(name: "Photo.jpg", mimeType: "image/jpeg", sizeBytes: data.count)
    let ticket: Ticket = try await fetch("attachments.createUploadUrl", info)
    guard ticket.relativeUrl.wholeMatch(of: #/^/api/attachments/upload/[A-Za-z0-9_.-]+$/#) != nil,
      ![".", ".."].contains(String(ticket.relativeUrl.split(separator: "/").last ?? ""))
    else { throw FoxClientError.invalidFrame }
    let session = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    var request = URLRequest(url: base.appending(path: String(ticket.relativeUrl.dropFirst())))
    request.httpMethod = "POST"
    request.setValue(info.mimeType, forHTTPHeaderField: "Content-Type")
    let (_, response) = try await session.upload(for: request, from: data)
    guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
      throw FoxClientError.rejected("Upload")
    }
    return .init(
      type: .image, id: ticket.attachmentId, name: info.name, mimeType: info.mimeType,
      sizeBytes: data.count)
  }
}
extension ChatMessage {
  var waitingForReply: Bool {
    role == .question && requestID != nil
      && ![RowState.completed, .cancelled, .interrupted, .failed].contains(state)
  }
}

struct BranchList: Decodable {
  struct Ref: Decodable, Hashable {
    let name: String
    let current: Bool
    let worktreePath: String?
  }
  let refs: [Ref]
}
struct ReadyReport: Decodable {
  struct Check: Decodable { let status: String }
  let state: String
  let branch: String?
  let callers, tests, radar, notes: Check
}
struct Memories: Decodable {
  struct Entry: Decodable {
    let handle, title, kind: String
    let body: String?
  }
  let entries: [Entry]
  let nextCursor: Int?
}

extension RemoteServer {
  func create(project: Project, id: String, title: String, ref: BranchList.Ref?, model: FoxModel)
    async throws
  {
    let command = WireCreate(
      type: Wire.threadCreate, commandId: UUID().uuidString, threadId: id, projectId: project.id,
      title: title, createdBy: "user", creationSource: "web", modelSelection: model,
      runtimeMode: "approval-required", interactionMode: "default", branch: WireNull(),
      worktreePath: WireNull())
    var payload = try JSONDecoder().decode(
      [String: JSONValue].self, from: JSONEncoder().encode(command))
    if let ref {
      payload["branch"] = .string(ref.name)
      if let path = ref.worktreePath, path != project.path {
        payload["worktreePath"] = .string(path)
      }
    }
    try await link.call(Wire.dispatch, payload)
  }
}
extension ChatMessage {
  var actionLabel: String {
    switch detail {
    case .diff(let path, _): return path
    case .thinking: return "Thinking"
    case .tool(let input, _, let exit):
      let target = isCommand == true ? "Run " + (input ?? text) : text
      let result = exit.map { $0 == 0 ? "Done" : "Exit \($0)" } ?? state.rawValue.capitalized
      return String(target.prefix(while: { !$0.isNewline }).prefix(60)) + " · " + result
    default: return String(text.prefix(while: { !$0.isNewline }).prefix(75))
    }
  }
}

extension SampleProject {
  static func phone() -> Self {
    var project = Self()
    project.shell.chats[0].status = .done
    project.shell.chats[0].pendingSummary = nil
    project.history["chat-0"]?.removeAll { $0.id == "test" }
    project.shell.chats[2].status = .working
    project.shell.chats[3].status = .idle
    project.history["chat-0"]?[0].attachments = []
    let prompt = "Run the compass tests?"
    project.shell.chats[4].status = .needsYou
    project.shell.chats[4].updatedAt = Date().addingTimeInterval(-60)
    project.shell.chats[4].pendingSummary = prompt
    project.history["chat-4"]! += [
      .init(
        id: "read", role: .tool, text: "Read Compass.swift", createdAt: Date(),
        detail: .tool(input: "Compass.swift", output: "let delta = target - heading", exitCode: 0)),
      .init(
        id: "edit", role: .tool, text: "Edit Compass.swift", createdAt: Date(),
        detail: .tool(input: "Normalize the angle", output: "Updated 2 lines", exitCode: 0)),
      .init(
        id: "explain", role: .assistant,
        text:
          "The needle now moves two degrees clockwise. I added a regression test for crossing north in both directions.",
        createdAt: Date()),
      .init(
        id: "test", role: .question, text: prompt, createdAt: Date(), requestID: "verify",
        state: .waiting,
        detail: .approval(
          prompt: prompt, command: "swift test --filter CompassTests",
          choices: [
            .init(decision: .accept, label: "Allow once", warning: nil, scope: nil),
            .init(
              decision: .acceptForSession, label: "Allow for this chat", warning: nil, scope: nil),
            .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
          ], decision: nil)),
    ]
    return project
  }
}
