import Foundation

package enum LinkedChatEvent: Sendable, Equatable {
  case title(String)
  case change(ChatUpdate)
}

private struct LinkedChatTitle: Decodable {
  struct Projection: Decodable { let thread: Thread? }
  struct Thread: Decodable { let title: String? }
  let projection: Projection?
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
