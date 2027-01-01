#if FOX_STORE_ENGINE
  import AppKit

  /// The folders the person opened for Fox. The App Sandbox keeps every other folder closed, for
  /// Fox and for the programs it starts. A bookmark opens a folder again after a restart.
  @MainActor final class FolderAccess {
    struct Ports {
      var save: (URL) throws -> Data = { try $0.bookmarkData(options: .withSecurityScope) }
      var find: (Data) -> (folder: URL, stale: Bool)? = { data in
        var stale = false
        guard let folder = try? URL(resolvingBookmarkData: data, options: .withSecurityScope,
          relativeTo: nil, bookmarkDataIsStale: &stale) else { return nil }
        return (folder, stale)
      }
      var open: (URL) -> Bool = { $0.startAccessingSecurityScopedResource() }
    }

    static let shared = FolderAccess()
    private let defaults: UserDefaults
    private let ports: Ports
    private let key = "openedFolders"
    private(set) var folders = [URL]()
    private var restored = false

    init(_ defaults: UserDefaults = .standard, ports: Ports = Ports()) {
      self.defaults = defaults
      self.ports = ports
    }

    private var saved: [Data] {
      get { defaults.array(forKey: key) as? [Data] ?? [] }
      set { defaults.set(newValue, forKey: key) }
    }

    /// A folder that is gone, or on a drive that is not connected, keeps its bookmark.
    func restore() {
      guard !restored else { return }
      restored = true
      saved = saved.map { data in
        guard let found = ports.find(data), ports.open(found.folder) else { return data }
        folders.append(found.folder)
        return found.stale ? (try? ports.save(found.folder)) ?? data : data
      }
    }

    /// The open panel has already opened the folder for this run.
    func keep(_ folder: URL) throws {
      guard !covers(folder.path) else { return }
      saved.append(try ports.save(folder))
      folders.append(folder)
    }

    func covers(_ path: String) -> Bool {
      let parts = URL(filePath: path).standardizedFileURL.pathComponents
      return folders.contains { parts.starts(with: $0.standardizedFileURL.pathComponents) }
    }

    static func panel() -> NSOpenPanel {
      let panel = NSOpenPanel()
      panel.canChooseFiles = false
      panel.canChooseDirectories = true
      panel.canCreateDirectories = false
      panel.message = NativeStrings.text("Choose the folder that holds your projects. Fox and its agents can read and change files only in folders you choose.")
      panel.prompt = NativeStrings.text("Allow")
      return panel
    }
  }
#endif
