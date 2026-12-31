import CGhostty
import Foundation
import FoxKit

struct DisplayFrame: Sendable {
  let size: TerminalSize
  let frame: FoxFrame
  let cells: [[Cell]]
  let above: [Cell]
  let images: [InlineImage]
  let top: Int
  let revision: UInt64
  let selection: UInt32
  let marks: [(Int, Screen.CommandStatus)]
  let theme: TerminalTheme
  let inputColor: UInt32

  init(_ screen: Screen) {
    screen.update()
    size = screen.size
    frame = screen.frame
    cells = screen.cells
    above = screen.above
    images = screen.images
    top = screen.top
    revision = screen.revision
    selection = screen.theme.selection
    theme = screen.theme
    inputColor = screen.theme.ansi?[6] ?? screen.theme.foreground
    marks = screen.commandMarks(in: max(0, top - 1)..<(top + size.rows))
  }
}

// The VT and its borrowed C pointers never leave the lock. Drawing owns a value snapshot.
final class Engine: @unchecked Sendable {
  private let lock = NSLock()
  private let screen: Screen
  private var requested = false
  private var compressionScheduled = false
  private var version: UInt64 = 0
  init(_ size: TerminalSize, reply: @escaping @Sendable (Data) -> Void = { _ in }) {
    screen = Screen(cols: size.cols, rows: size.rows)
    screen.reply = reply
  }
  func access<T: Sendable>(_ body: (Screen) -> T) -> T {
    lock.withLock {
      defer {
        var activity: UInt64 = 0
        ghostty_terminal_compression_activity(ft_terminal(screen.vt), &activity)
        if activity != version {
          version = activity
          if !compressionScheduled { scheduleCompression() }
        }
      }
      return body(screen)
    }
  }
  func frame() -> DisplayFrame {
    access {
      requested = false
      return DisplayFrame($0)
    }
  }
  @discardableResult func receive(_ event: TerminalEvent) -> Bool {
    precondition(!Thread.isMainThread)
    return access {
      $0.receive(event)
      if case .snapshot = event { version = .max }

      defer { requested = true }
      return !requested
    }
  }
  private func scheduleCompression() {
    compressionScheduled = true
    DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + .milliseconds(150)) {
      [weak self, version] in
      self?.compress(version)
    }
  }
  private func compress(_ expected: UInt64) {
    while lock.withLock({
      if expected != version {
        scheduleCompression()
        return false
      }
      if screen.compressStep() { return true }
      compressionScheduled = false
      return false
    }) {}
  }
}
