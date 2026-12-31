import AppKit
import OSLog
import QuartzCore

// Times from a click on a tab to the frame with the chat, in the log category "frames". Every 20 switches it writes p50 and p95.
@MainActor final class SwitchClock {
  static var shared = UserDefaults.standard.bool(forKey: "FoxFrameMeter") ? SwitchClock() : nil
  private var times = [Double]()

  static func percentile(_ values: [Double], _ share: Double) -> Double {
    values.isEmpty ? 0 : values.sorted()[min(values.count - 1, Int(Double(values.count) * share))]
  }

  func note(since start: CFTimeInterval, _ workspace: Workspace) {
    let complete = workspace.contentReady
    DispatchQueue.main.async { [self] in
      workspace.displayIfNeeded()
      CATransaction.flush()
      times.append((CACurrentMediaTime() - start) * 1000)
      let log = Logger(subsystem: "com.foxapp", category: "frames")
      log.notice("tab \(self.times.last ?? 0, format: .fixed(precision: 1)) ms complete \(complete)")
      if times.count % 20 == 0 {
        log.notice("tabs \(self.times.count) p50 \(Self.percentile(self.times, 0.5), format: .fixed(precision: 1)) ms p95 \(Self.percentile(self.times, 0.95), format: .fixed(precision: 1)) ms")
      }
    }
  }
}

// Counts frames of the display while something moves. Off unless FoxFrameMeter is set in the settings of the app.
@MainActor final class FrameMeter: NSObject {
  struct Report {
    let frames, late: Int
    let worst, first: CFTimeInterval
  }
  static var shared = UserDefaults.standard.bool(forKey: "FoxFrameMeter") ? FrameMeter() : nil
  private var link: CADisplayLink?
  private var times = [CFTimeInterval]()
  private var began: CFTimeInterval = 0
  private var stops: CFTimeInterval = 0
  private var period: CFTimeInterval = 1 / 60
  private var finished: ((Report) -> Void)?

  func watch(_ duration: CFTimeInterval, since start: CFTimeInterval? = nil, finished: ((Report) -> Void)? = nil) {
    began = start ?? NSApp.currentEvent.map { max($0.timestamp, CACurrentMediaTime() - 0.2) } ?? CACurrentMediaTime()
    stops = CACurrentMediaTime() + duration
    times = []
    self.finished = finished
    guard link == nil else { return }
    link = NSScreen.main?.displayLink(target: self, selector: #selector(tick))
    link?.add(to: .main, forMode: .common)
  }

  @objc private func tick(_ link: CADisplayLink) {
    let now = CACurrentMediaTime()
    period = link.duration
    times.append(now)
    guard now >= stops else { return }
    link.invalidate()
    self.link = nil
    let gaps = zip(times.dropFirst(), times).map { $0 - $1 }
    let report = Report(frames: times.count, late: gaps.count { $0 > period * 1.5 },
      worst: gaps.max() ?? 0, first: (times.first ?? now) - began)
    Logger(subsystem: "com.foxapp", category: "frames").notice(
      "frames \(report.frames) late \(report.late) worst \(report.worst * 1000, format: .fixed(precision: 1)) ms first \(report.first * 1000, format: .fixed(precision: 1)) ms")
    finished?(report)
  }
}
