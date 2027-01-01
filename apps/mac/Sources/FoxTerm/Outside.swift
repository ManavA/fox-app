import AppKit
import os

/// The one way out of Fox: web pages, System Settings, files in other apps and Finder.
/// In a test process nothing opens; the address is only recorded.
public enum Outside {
  public static let recordsOnly: Bool = {
    let process = ProcessInfo.processInfo
    return ["xctest", "swiftpm-testing-helper", "swiftpm-xctest-helper"].contains(process.processName)
      || process.environment["XCTestConfigurationFilePath"] != nil
      || NSClassFromString("XCTestCase") != nil
      || process.arguments.contains { $0.contains(".xctest") }
  }()

  private static let record = OSAllocatedUnfairLock(initialState: [URL]())
  public static var recorded: [URL] { record.withLock { $0 } }

  @discardableResult public static func open(_ url: URL) -> Bool {
    if recordsOnly {
      record.withLock { $0.append(url) }
      return true
    }
    return NSWorkspace.shared.open(url)
  }

  public static func showInFinder(_ files: [URL]) {
    if recordsOnly { record.withLock { $0 += files } } else { NSWorkspace.shared.activateFileViewerSelecting(files) }
  }
}
