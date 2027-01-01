import Foundation

package enum LinkedChatEvent: Sendable, Equatable {
  case title(String)
  case history(String?)
  case change(ChatUpdate)
}

private struct LinkedChatTitle: Decodable {
  struct Projection: Decodable { let thread: Thread? }
  struct Thread: Decodable { let title: String? }
  let projection: Projection?
  let historyCursor: String?
}

package struct LinkedChatHistory: Sendable {
  package let rows: [ChatMessage]
  package let nextCursor: String?
}

private struct LinkedChatPage: Decodable, Sendable {
  struct Item: Decodable, Sendable { let item: WireItem }
  let items: [Item]
  let messages: [WireMessage]?
  let nextCursor: String?
}

extension RemoteServer {
  /// A chat on a computer that only the connected one knows. It can be read, and nothing can be sent.
  package func linkedChat(_ chat: String, on environment: String) -> AsyncThrowingStream<LinkedChatEvent, Error> {
    AsyncThrowingStream { sink in
      let frames = AsyncThrowingStream<Data, Error>.makeStream()
      let task = Task { [link] in
        await link.subscribe(.decoded("peerLinks.subscribeThread",
          ["environmentId": environment, "threadId": chat], reconnect: true, frames.continuation))
        var cursor = Cursor()
        do {
          for try await frame in frames.stream {
            let decoder = JSONDecoder()
            for item in try decoder.decode(Chunk<LinkedChatTitle>.self, from: frame).values {
              if let title = item.projection?.thread?.title { sink.yield(.title(title)) }
              if item.projection != nil { sink.yield(.history(item.historyCursor)) }
            }
            for item in try decoder.decode(Chunk<WireChatPlans>.self, from: frame).values {
              cursor.changes(item.chat, planIDs: item.planIDs) { sink.yield(.change($0)) }
            }
          }
          sink.finish()
        } catch { sink.finish(throwing: error) }
      }
      sink.onTermination = { _ in
        frames.continuation.finish()
        task.cancel()
      }
    }
  }

  package func linkedChatHistory(_ chat: String, on environment: String, before cursor: String) async throws -> LinkedChatHistory {
    let page: LinkedChatPage = try await read("peerLinks.threadHistoryPage",
      ["environmentId": environment, "threadId": chat, "cursor": cursor], marking: false)
    let projection = WireProjection(messages: page.messages ?? [], turnItems: page.items.map(\.item),
      plans: nil, runs: nil, runtimeRequests: nil, providerTurns: nil)
    var projector = Cursor()
    let snapshot = WireChat(kind: "snapshot", snapshotSequence: nil, projection: projection,
      sequence: nil, event: nil, eventLogId: nil)
    guard case .snapshot(let rows) = projector.apply(snapshot) else {
      return LinkedChatHistory(rows: [], nextCursor: page.nextCursor)
    }
    return LinkedChatHistory(rows: rows, nextCursor: page.nextCursor)
  }

  /// What the connected computer calls the computers it is linked to.
  package func linkedComputers() async throws -> [String: String] {
    struct Names: Decodable, Sendable {
      struct Link: Decodable, Sendable { let environmentId, label: String }
      let links: [Link]
    }
    let names: Names = try await read("peerLinks.names", [String: String]())
    return Dictionary(names.links.map { ($0.environmentId, $0.label) }) { first, _ in first }
  }
}
