#if !FOX_STORE
  import Foundation

  struct LocalGitIndex: Sendable {
    struct Patch: Equatable, Sendable {
      let header: String
      let hunks: [String]

      init(_ text: String) {
        let lines = text.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "\n" })
        let starts = lines.indices.filter { lines[$0].hasPrefix("@@ ") }
        header = lines[..<(starts.first ?? lines.count)].joined(separator: "\n") + "\n"
        hunks = starts.enumerated().map { index, start in
          let end = index + 1 < starts.count ? starts[index + 1] : lines.count
          let body = lines[start..<end].joined(separator: "\n")
          return body.hasSuffix("\n") ? body : body + "\n"
        }
      }

      func hunk(_ index: Int) -> String? {
        guard hunks.indices.contains(index), !header.contains("new file mode"),
          !header.contains("deleted file mode"), !header.contains("rename from "),
          !header.contains("old mode "), header.hasPrefix("diff --git ")
        else { return nil }
        return header + hunks[index]
      }
    }

    enum Problem: LocalizedError {
      case wrongCheckout, stalePatch, gitFailed, tooLarge
      var errorDescription: String? {
        switch self {
        case .wrongCheckout: "The checkout or branch changed. Refresh Changes first."
        case .stalePatch: "The patch changed. Refresh Changes before staging it."
        case .gitFailed: "Git could not complete the index operation."
        case .tooLarge: "This patch is too large to stage by hunk."
        }
      }
    }

    let root: URL
    let branch: String
    let homeOverride: URL?

    init(root: URL, branch: String, homeOverride: URL? = nil) {
      self.root = root
      self.branch = branch
      self.homeOverride = homeOverride
    }

    func stagedPaths() throws -> Set<String> {
      try checkCheckout()
      let data = try git(["diff", "--cached", "--name-only", "--no-renames", "-z", "--"])
      return Set(data.split(separator: 0).map { String(decoding: $0, as: UTF8.self) })
    }

    func unstagedPaths() throws -> Set<String> {
      try checkCheckout()
      let tracked = try git(["diff", "--name-only", "--no-renames", "-z", "--"])
      let untracked = try git(["ls-files", "--others", "--exclude-standard", "-z", "--"])
      return Set((tracked + untracked).split(separator: 0).map { String(decoding: $0, as: UTF8.self) })
    }

    func patch(_ path: String, staged: Bool) throws -> Patch {
      try checkCheckout()
      try checkPath(path)
      var args = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--color=never"]
      if staged { args.append("--cached") }
      let text = String(decoding: try git(args + ["--", path]), as: UTF8.self)
      return Patch(text)
    }

    func stageFile(_ path: String, staged: Bool) throws {
      try checkCheckout()
      try checkPath(path)
      if staged {
        _ = try git(["add", "--", path])
      } else {
        _ = try git(["reset", "-q", "--", path])
      }
    }

    func stageHunk(_ index: Int, path: String, displayed: Patch, staged: Bool) throws {
      let current = try patch(path, staged: !staged)
      guard current == displayed, let hunk = current.hunk(index) else { throw Problem.stalePatch }
      var args = ["apply", "--cached", "--whitespace=nowarn"]
      if !staged { args.append("--reverse") }
      _ = try git(args + ["-"], input: Data(hunk.utf8))
    }

    func commit(_ message: String, paths: Set<String>) throws {
      guard !paths.isEmpty, try stagedPaths() == paths else { throw Problem.stalePatch }
      _ = try git(["commit", "-F", "-"], input: Data(message.utf8))
    }

    private func checkCheckout() throws {
      let found = String(decoding: try git(["rev-parse", "--show-toplevel"]), as: UTF8.self)
        .trimmingCharacters(in: .newlines)
      let actual = String(decoding: try git(["branch", "--show-current"]), as: UTF8.self)
        .trimmingCharacters(in: .newlines)
      guard !found.isEmpty,
        URL(filePath: found).resolvingSymlinksInPath().path == root.resolvingSymlinksInPath().path,
        actual == branch
      else { throw Problem.wrongCheckout }
    }

    private func checkPath(_ path: String) throws {
      guard !path.isEmpty, !path.hasPrefix("/"), !path.contains("\0"),
        path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy({
          $0 != "." && $0 != ".." && !$0.isEmpty
        })
      else { throw Problem.wrongCheckout }
    }

    static func branchNames(in folder: String) throws -> [String] {
      let index = Self(root: URL(filePath: folder), branch: "")
      let refs = try index.git(["for-each-ref", "--count=200", "--format=%(refname:short)", "refs/heads"])
      return String(decoding: refs, as: UTF8.self).split(whereSeparator: \.isNewline).map(String.init)
    }

    private func git(_ arguments: [String], input: Data? = nil) throws -> Data {
      let child = Process()
      child.executableURL = URL(filePath: "/usr/bin/git")
      child.arguments = ["-c", "core.fsmonitor=false", "--literal-pathspecs"] + arguments
      child.currentDirectoryURL = root
      var environment: [String: String]
      if let homeOverride {
        environment = [
          "HOME": homeOverride.path, "XDG_CONFIG_HOME": homeOverride.path,
          "PATH": "/usr/bin:/bin", "GIT_CONFIG_NOSYSTEM": "1",
        ]
      } else {
        environment = ProcessInfo.processInfo.environment.filter { !$0.key.hasPrefix("GIT_") }
      }
      environment["GIT_TERMINAL_PROMPT"] = "0"
      environment["GIT_OPTIONAL_LOCKS"] = "0"
      child.environment = environment
      let output = Pipe()
      child.standardOutput = output
      child.standardError = FileHandle.nullDevice
      let temp = input.map { _ in Pipe() }
      child.standardInput = temp.map { $0 as Any } ?? FileHandle.nullDevice
      try child.run()
      if let temp, let input {
        Thread.detachNewThread {
          try? temp.fileHandleForWriting.write(contentsOf: input)
          try? temp.fileHandleForWriting.close()
        }
      }
      let limit = 2 * 1024 * 1024
      var bytes = Data()
      var truncated = false
      while let chunk = try output.fileHandleForReading.read(upToCount: 32 * 1024), !chunk.isEmpty {
        if bytes.count <= limit - chunk.count { bytes.append(chunk) } else { truncated = true }
      }
      child.waitUntilExit()
      guard child.terminationStatus == 0 else { throw Problem.gitFailed }
      guard !truncated else { throw Problem.tooLarge }
      return bytes
    }
  }
#endif
