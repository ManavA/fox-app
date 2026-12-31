import AppKit

enum AppResources {
  private final class Anchor {}

  static let folders: [URL] = {
    let main = Bundle.main
    let anchor = Bundle(for: Anchor.self).bundleURL
    return [main.resourceURL, main.bundleURL, main.executableURL?.deletingLastPathComponent(), anchor.deletingLastPathComponent()]
      .compactMap { $0?.appending(path: "Fox_FoxMac.bundle") }
  }()

  static func url(_ name: String, _ type: String, in folder: String? = nil, folders: [URL] = folders) -> URL? {
    let path = [folder, "\(name).\(type)"].compactMap { $0 }.joined(separator: "/")
    return folders.lazy.flatMap { [$0, $0.appending(path: "Contents/Resources")] }
      .map { $0.appending(path: path) }.first { FileManager.default.fileExists(atPath: $0.path) }
  }
}
