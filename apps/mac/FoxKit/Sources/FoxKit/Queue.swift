import Foundation

/// Says only that something is there.
struct WireMark: Codable, Sendable {}

struct WireMessageContext: Codable, Sendable {
  let guest: WireMark?
  let records: [WireMark]?
}

/// Where a waiting message stands, and what can happen to it.
package struct QueuedTurn: Codable, Sendable, Equatable {
  package var place = 0
  /// The server's sort key, when it sent one.
  package var position: Int?
  package var automatic: Bool?
  package var waitsForUpdate: Bool?
  package var held = false
  package var heldReason: String?
  /// Several messages that go as one. They can be taken apart until it starts.
  package var joined = false
  /// Messages with the same key go to the same agent and can be one. Nil stays on its own.
  package var joinKey: String?
  package var records = 0

  package init(place: Int = 0, held: Bool = false, heldReason: String? = nil, joined: Bool = false,
    joinKey: String? = nil, records: Int = 0, position: Int? = nil,
    automatic: Bool? = nil, waitsForUpdate: Bool? = nil)
  {
    self.place = place
    self.position = position
    self.automatic = automatic
    self.waitsForUpdate = waitsForUpdate
    self.held = held
    self.heldReason = heldReason
    self.joined = joined
    self.joinKey = joinKey
    self.records = records
  }
}

extension WireMessage {
  var automaticQueueDelivery: Bool { delegatedCompletion != nil || notification != nil }

  /// A message from the person that says the same thing inside a longer one.
  var mayJoin: Bool {
    createdBy == "user" && delegatedCompletion == nil && notification == nil && scheduledTaskId == nil
      && senderThreadId == nil && linkedSender == nil && idleCompaction == nil && context?.guest == nil
  }
}

extension WireRun {
  func queued(_ row: ChatMessage, mayJoin: Bool, records: Int, automatic: Bool?) -> QueuedTurn? {
    guard status == "queued" else { return nil }
    let text = row.text.trimmingCharacters(in: .whitespacesAndNewlines)
    let command = row.attachments.isEmpty && text.range(of: #"^/[\w:-]+(\s|$)"#, options: .regularExpression) != nil
    let alone = !mayJoin || command || freshContext == true || waitsForUpdate == true || outputSchema != nil
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let model = modelSelection.flatMap { try? encoder.encode($0) }.map { String(decoding: $0, as: UTF8.self) } ?? ""
    return QueuedTurn(place: queuePosition ?? ordinal ?? 0, held: queueHeld == true,
      heldReason: queueHeld == true ? queueHeldReason : nil, joined: joinedFrom != nil,
      joinKey: alone ? nil : (providerInstanceId ?? "") + "\n" + model, records: records,
      position: queuePosition, automatic: automatic, waitsForUpdate: waitsForUpdate)
  }
}

extension [ChatMessage] {
  package var inQueueOrder: [ChatMessage] {
    enumerated().sorted { ($0.element.queue?.place ?? .max, $0.offset) < ($1.element.queue?.place ?? .max, $1.offset) }
      .map(\.element)
  }

  /// The waiting messages that can go as one, by the rule of the server: neighbors for the same
  /// agent, as long as one message can hold them.
  package var joinableRuns: [String] {
    var found = [String](), part = [ChatMessage]()
    func close() {
      if part.count > 1 { found += part.compactMap(\.runID) }
      part = []
    }
    func fits(_ row: ChatMessage) -> Bool {
      let all = part + [row], files = all.flatMap(\.attachments)
      return all.reduce(0) { $0 + $1.text.utf16.count + 2 } <= 120_000 && files.count <= 100
        && all.reduce(0) { $0 + ($1.queue?.records ?? 0) } <= 200
        && files.reduce(0) { $0 + ($1.mimeType.hasPrefix("image/") ? $1.sizeBytes : 0) } <= 80 * 1024 * 1024
    }
    for row in inQueueOrder {
      guard let key = row.queue?.joinKey else { close(); continue }
      if part.first.map({ $0.queue?.joinKey != key }) == true || !fits(row) { close() }
      part.append(row)
    }
    close()
    return found
  }
}
