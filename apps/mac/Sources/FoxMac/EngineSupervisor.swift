#if !FOX_STORE || FOX_STORE_ENGINE
  import Foundation

  struct EngineRecovery {
    private(set) var failures = [ContinuousClock.Instant]()
    static let pauses = [0, 1500]

    mutating func pause(after now: ContinuousClock.Instant = .now) -> Int? {
      failures.removeAll { $0.duration(to: now) >= .seconds(60) }
      failures.append(now)
      return failures.count > Self.pauses.count ? nil : Self.pauses[failures.count - 1]
    }

    mutating func reset() { failures.removeAll() }
  }

  @MainActor final class ProcessExitWatch {
    private let source: any DispatchSourceProcess

    init(_ pid: Int32, ended: @escaping @MainActor () -> Void) {
      source = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
      source.setEventHandler { MainActor.assumeIsolated(ended) }
      source.activate()
    }

    func cancel() { source.cancel() }
    deinit { source.cancel() }
  }
#endif
