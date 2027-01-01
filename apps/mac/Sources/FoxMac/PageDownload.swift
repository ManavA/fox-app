import AppKit
import WebKit

/// Asks where to save one file after the other. After Cancel a page gets no further question until it loads again.
@MainActor final class SaveLine {
  private var waiting = [(ask: () -> Void, drop: () -> Void)]()
  private var refuses = false

  func add(ask: @escaping () -> Void, drop: @escaping () -> Void) {
    guard !refuses else { return drop() }
    waiting.append((ask, drop))
    if waiting.count == 1 { ask() }
  }

  func answered(_ saves: Bool) {
    guard !waiting.isEmpty else { return }
    waiting.removeFirst()
    if saves {
      waiting.first?.ask()
    } else if !waiting.isEmpty {
      refuses = true
      let rest = waiting
      waiting = []
      for entry in rest { entry.drop() }
    }
  }

  func renew() { refuses = false }
}

/// A file that a page sends. Fox saves it where the person says and never opens it.
@MainActor final class PageDownload: NSObject, WKDownloadDelegate {
  private static var running = Set<PageDownload>()
  private let save: (NSSavePanel, NSWindow?, @escaping @MainActor @Sendable (URL?) -> Void) -> Void
  private let line: SaveLine
  private weak var workspace: Workspace?
  private weak var window: NSWindow?
  private var target, part: URL?

  init(_ browser: Browser) {
    save = browser.saveFile
    line = browser.saveLine
    workspace = browser.hostWorkspace
    window = browser.hostWorkspace?.window ?? browser.window
    super.init()
    Self.running.insert(self)
  }

  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
    completionHandler: @escaping @MainActor @Sendable (URL?) -> Void
  ) {
    let name = String(suggestedFilename.split(separator: "/").last?.drop { $0 == "." } ?? "")
    let panel = NSSavePanel()
    panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
    panel.nameFieldStringValue = name.isEmpty ? "Download" : name
    panel.canCreateDirectories = true
    line.add(ask: { [self] in
      save(panel, window) { [self] chosen in
        choose(chosen, completionHandler)
        line.answered(chosen != nil)
      }
    }, drop: { [self] in choose(nil, completionHandler) })
  }

  private func choose(_ chosen: URL?, _ completionHandler: (URL?) -> Void) {
    guard let chosen else {
      Self.running.remove(self)
      return completionHandler(nil)
    }
    target = chosen
    part = (try? FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: chosen, create: true))?
      .appending(path: chosen.lastPathComponent)
    completionHandler(part)
    if part == nil { failed() } else { report("Downloading %@…") }
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard let target, let part else { return }
    do {
      try Self.markAsDownloaded(part)
      if FileManager.default.fileExists(atPath: target.path) {
        _ = try FileManager.default.replaceItemAt(target, withItemAt: part, options: .usingNewMetadataOnly)
      } else {
        try FileManager.default.moveItem(at: part, to: target)
      }
      report("%@ was saved.")
      end()
    } catch { failed() }
  }

  func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
    if target != nil { failed() }
  }

  private func failed() {
    report("Could not download %@.")
    end()
  }

  private func report(_ words: String) {
    guard let target else { return }
    workspace?.report(NativeStrings.format(words, target.lastPathComponent))
  }

  private func end() {
    if let part { try? FileManager.default.removeItem(at: part.deletingLastPathComponent()) }
    Self.running.remove(self)
  }

  private static func markAsDownloaded(_ file: URL) throws {
    guard getxattr(file.path, "com.apple.quarantine", nil, 0, 0, 0) < 0 else { return }
    var file = file, values = URLResourceValues()
    values.quarantineProperties = [kLSQuarantineTypeKey as String: kLSQuarantineTypeWebDownload as String, kLSQuarantineAgentNameKey as String: "Fox"]
    try file.setResourceValues(values)
  }
}
