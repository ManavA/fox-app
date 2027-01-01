#if !FOX_STORE
  import Foundation

  /// The command fox-app for terminals: a small launcher, and one line in the startup file of the shell.
  struct ShellCommand {
    enum State: Equatable { case reachable, missing, taken }

    let node, entry, data: URL
    var home = URL(filePath: NSHomeDirectory(), directoryHint: .isDirectory)
    var environment = ProcessInfo.processInfo.environment
    var system = ["/usr/local/bin", "/opt/homebrew/bin"].map { URL(filePath: $0) }

    private static let mark = "# Written by Fox: runs the desktop app's bundled"
    private var folder: URL { home.appending(path: ".local/bin") }
    private var launcher: URL { folder.appending(path: "fox-app") }

    /// Nil for a shell whose startup file Fox cannot know.
    var startup: (file: URL, name: String, line: String)? {
      func place(_ name: String, _ standard: String) -> URL? {
        guard let value = environment[name], !value.isEmpty else { return home.appending(path: standard) }
        return value.wholeMatch(of: /\/[\w.\/-]+/) == nil ? nil : URL(filePath: value)
      }
      let found: (URL?, String)? = switch environment["SHELL"]?.split(separator: "/").last {
      case "zsh", nil: (place("ZDOTDIR", "")?.appending(path: ".zshrc"), #"export PATH="$PATH:$HOME/.local/bin""#)
      case "fish": (place("XDG_CONFIG_HOME", ".config")?.appending(path: "fish/config.fish"), "fish_add_path --append --path $HOME/.local/bin")
      default: nil
      }
      guard let found, let file = found.0?.standardizedFileURL else { return nil }
      let root = home.standardizedFileURL.path
      let name = file.path.hasPrefix(root + "/") ? "~" + file.path.dropFirst(root.count) : file.path
      return (file, name, found.1)
    }

    private var onPath: Bool {
      let files = [startup?.file] + [".zshenv", ".zprofile", ".profile"].map { home.appending(path: $0) }
      return files.compactMap { $0.flatMap { try? String(contentsOf: $0, encoding: .utf8) } }
        .flatMap { $0.split(separator: "\n") }
        .contains { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("#") && $0.contains(".local/bin") }
    }

    var addsLine: Bool { !onPath }

    var state: State {
      let files = FileManager.default
      if system.contains(where: { files.fileExists(atPath: $0.appending(path: "fox-app").path) }) { return .reachable }
      guard (try? files.attributesOfItem(atPath: launcher.path)) != nil else { return .missing }
      guard let text = try? String(contentsOf: launcher, encoding: .utf8), text.contains(Self.mark) else { return .taken }
      return text == script && onPath ? .reachable : .missing
    }

    private static func word(_ value: String) -> String { "'" + value.replacing("'", with: #"'"'"'"#) + "'" }

    private var script: String {
      """
      #!/bin/sh
      \(Self.mark) fox-app CLI.
      export T3CODE_CLI_PATH=\(Self.word(launcher.path))
      [ -n "$T3CODE_HOME" ] || T3CODE_HOME=\(Self.word(data.path))
      export T3CODE_HOME
      if [ ! -x \(Self.word(node.path)) ]; then
        echo 'Fox has moved or been removed. Open the app once to update this command.' >&2
        exit 127
      fi
      exec \(Self.word(node.path)) \(Self.word(entry.path)) "$@"

      """
    }

    func add() throws {
      guard state == .missing, let startup else { return }
      let files = FileManager.default
      try files.createDirectory(at: folder, withIntermediateDirectories: true)
      try Data(script.utf8).write(to: launcher, options: .atomic)
      try files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: launcher.path)
      guard addsLine else { return }
      try files.createDirectory(at: startup.file.deletingLastPathComponent(), withIntermediateDirectories: true)
      if !files.fileExists(atPath: startup.file.path) { try Data().write(to: startup.file, options: .withoutOverwriting) }
      // Appending keeps the file, its rights and a link to it as they are.
      let handle = try FileHandle(forWritingTo: startup.file)
      defer { try? handle.close() }
      try handle.seekToEnd()
      try handle.write(contentsOf: Data("\n# Added by Fox\n\(startup.line)\n".utf8))
    }
  }
#endif
