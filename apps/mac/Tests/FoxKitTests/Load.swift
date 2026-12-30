#if os(macOS)
  import Foundation
  import Darwin
  import Testing
  @testable import FoxKit

  @Test(
    .enabled(if: ProcessInfo.processInfo.environment["FOX_KIT_LOAD"] == "1"),
    .timeLimit(.minutes(3)))
  func sustainedStream() async throws {
    let count = 600_000
    let views = await MainActor.run { (0..<200).map { ChatViewState(String($0)) } }
    let started = ContinuousClock.now
    for view in views {
      let rows = (0..<250).map {
        ChatMessage(
          id: String($0), role: .assistant, text: String(repeating: "sample ", count: 24),
          createdAt: .now)
      }
      await view.apply(.snapshot(rows))
    }
    let elapsed = started.duration(to: .now)
    let pair = AsyncThrowingStream<TimelineEvent, Error>.makeStream()
    let start = ContinuousClock.now
    let producer = Task.detached {
      var cursors = Array(repeating: Cursor(), count: views.count)
      let decoder = JSONDecoder()
      defer { pair.continuation.finish() }
      for batch in 0..<(count / 100) {
        try await Task.sleep(
          until: start.advanced(by: .milliseconds(10 * batch)), clock: .continuous)
        for offset in 1...100 {
          let n = batch * 100 + offset
          let frame = Data(
            #"{"kind":"event","sequence":\#(n),"event":{"type":"message.updated","payload":{"id":"249","runId":"stream","role":"assistant","text":"\#(n)","streaming":true,"createdAt":"2026-01-01T00:00:00.000Z"}}}"#
              .utf8)
          let item = try decoder.decode(WireChat.self, from: frame)
          cursors[(n - 1) % views.count].changes(item) { pair.continuation.yield(.change($0)) }
        }
      }
    }
    defer { producer.cancel() }
    let busy = try await consume(pair.stream, views, count)
    try await producer.value
    let wall = start.duration(to: .now)
    var usage = rusage()
    getrusage(RUSAGE_SELF, &usage)
    print(
      "Loaded 200 chats, 50000 rows in", elapsed, "applied", count, "in", wall, "main actor apply",
      busy, "peak RSS MiB", Double(usage.ru_maxrss) / 1_048_576)
  }

  @MainActor private func consume(
    _ stream: AsyncThrowingStream<TimelineEvent, Error>, _ views: [ChatViewState], _ count: Int
  ) async throws -> Duration {
    var busy = Duration.zero
    var received = 0
    for try await update in stream {
      guard case .change(.upsert(let row)) = update, Int(row.text) == received + 1 else {
        throw FoxClientError.invalidFrame
      }
      let start = ContinuousClock.now
      views[received % views.count].apply(.upsert(row))
      busy += start.duration(to: .now)
      received += 1
    }
    #expect(received == count)
    for (i, view) in views.enumerated() {
      #expect(view.rows.count == 250)
      #expect(view.rows.last?.message.text == String(count - views.count + i + 1))
    }
    return busy
  }
#endif
