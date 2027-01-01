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

    /// Only lines that set the path, in files that this shell reads.
    private var onPath: Bool {
      guard let startup else { return false }
      let base = startup.file.deletingLastPathComponent(), fish = startup.file.lastPathComponent == "config.fish"
      let parts = base.appending(path: "conf.d")
      let files = fish
        ? [startup.file] + ((try? FileManager.default.contentsOfDirectory(atPath: parts.path)) ?? [])
          .filter { $0.hasSuffix(".fish") }.map { parts.appending(path: $0) }
        : [home.appending(path: ".zshenv")] + [".zshenv", ".zprofile", ".zshrc", ".zlogin"].map { base.appending(path: $0) }
      let bin = #"(?:~|\$HOME|\$\{HOME\}|\#(NSRegularExpression.escapedPattern(for: home.path(percentEncoded: false).replacing(/\/$/, with: ""))))/\.local/bin"#
      let sets = fish ? #"(?:fish_add_path\s|set\s.*\b(?:PATH|fish_user_paths)\s)"# : #"(?:(?:export|typeset|declare)\s+(?:-\w+\s+)*)?(?:PATH|path)\+?="#
      let pattern = #"(?:^|[;&{]|\bthen\b)\s*(?:\#(sets).*\#(bin)/?(?=$|[\s:;"')])|(?:\.|source)\s+"?\#(bin)/env\b)"#
      return files.compactMap { try? Data(contentsOf: $0) }
        .flatMap { String(decoding: $0, as: UTF8.self).split(whereSeparator: \.isNewline) }
        .contains { line in
          !line.trimmingCharacters(in: .whitespaces).hasPrefix("#") && line.range(of: pattern, options: .regularExpression) != nil
        }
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

    /// After Fox has moved, its own launcher starts a program that is gone. One of another Fox that is there stays.
    func refresh() {
      guard let text = try? String(contentsOf: launcher, encoding: .utf8), text.contains(Self.mark), text != script,
        let found = text.firstMatch(of: /(?m)^(?:app=|if \[ ! -x )('.*')(?: \]; then)?$/) else { return }
      let program = String(found.1.dropFirst().dropLast()).replacing(#"'"'"'"#, with: "'")
      let bundle = node.path.range(of: ".app/").map { String(node.path[..<$0.upperBound]) }
      guard !FileManager.default.isExecutableFile(atPath: program) || bundle.map(program.hasPrefix) == true else { return }
      try? write()
    }

    private func write() throws {
      try Data(script.utf8).write(to: launcher, options: .atomic)
      try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: launcher.path)
    }

    enum Place: Equatable { case absent, ready, offPath, other(String) }

    private static func isOurs(_ file: URL) -> Bool {
      (try? Data(contentsOf: file)).map { String(decoding: $0.prefix(16_384), as: UTF8.self).contains(mark) } == true
    }

    static let shownPath = "~/.local/bin/fox-app"
    var installed: Bool { Self.isOurs(launcher) }

    /// What a new terminal finds. Folders of the system come first there, because Fox adds its own at the end.
    var place: Place {
      let files = FileManager.default
      if let other = system.map({ $0.appending(path: "fox-app") }).first(where: { files.fileExists(atPath: $0.path) && !Self.isOurs($0) }) {
        return .other(other.path)
      }
      guard (try? files.attributesOfItem(atPath: launcher.path)) != nil else { return .absent }
      guard installed else { return .other(Self.shownPath) }
      let now = startup == nil ? environment["PATH"]?.split(separator: ":").contains { $0 == folder.path } == true : onPath
      return now ? .ready : .offPath
    }

    func install() throws {
      guard place == .absent else { return }
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try write()
    }

    /// The line in the startup file stays, as it does no harm and other programs may use the folder.
    func remove() throws {
      guard installed else { return }
      try FileManager.default.removeItem(at: launcher)
    }

    func add() throws {
      guard state == .missing, startup != nil else { return }
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try write()
      try addToPath()
    }

    func addToPath() throws {
      guard addsLine, let startup else { return }
      let files = FileManager.default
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
