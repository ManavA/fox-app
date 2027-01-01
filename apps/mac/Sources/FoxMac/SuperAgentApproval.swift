#if !FOX_STORE
  import CryptoKit
  import Foundation

  /// The person's yes to Super agent mode. Agents can copy and write any file of the person, so a kept yes
  /// counts only when it is sealed with a key from the keychain and names the one-time secret that the helper
  /// keeps there. Turning off removes the secret, which makes every copy of the file worthless.
  @MainActor final class SuperAgentApproval {
    struct Secrets: Sendable {
      /// The Mac asks for Touch ID or the password first. `agreed` without a secret: it could not be kept.
      var renew: @Sendable (_ reason: String) async -> (agreed: Bool, secret: String?)
      var matches: @Sendable (_ secret: String) async -> Bool
      /// Whether it is gone, also when there was none.
      var remove: @Sendable () async -> Bool
    }

    private static let prefix = "super-agent:approved:"
    private let folder: () throws -> URL
    private let secrets: Secrets
    private var key: SymmetricKey?
    private var approved: Bool?
    private var notKept = false
    private var ends = 0
    private var last: Task<Void, Never>?
    /// A kept yes was found after the server had asked.
    var onKept: (() -> Void)?
    var warnStillKept: (() -> Void)?

    init(folder: @escaping () throws -> URL, secrets: Secrets) {
      self.folder = folder
      self.secrets = secrets
    }

    var untilQuit: Bool { approved == true ? notKept : key == nil }

    private func place(_ ending: String) throws -> URL {
      try folder().appending(path: "native-super-agent-approval." + ending)
    }

    private func alone<T: Sendable>(_ work: @escaping @MainActor () async -> T) async -> T {
      let before = last
      let task = Task { @MainActor in
        await before?.value
        return await work()
      }
      last = Task { _ = await task.value }
      return await task.value
    }

    func unlock(with key: SymmetricKey) async {
      self.key = SymmetricKey(data: HKDF<SHA256>.deriveKey(inputKeyMaterial: key, info: Data("super agent approval".utf8),
        outputByteCount: 32).withUnsafeBytes { Data($0) })
      if await read() { onKept?() }
    }

    func read() async -> Bool {
      await alone { [self] in
        if let approved { return approved }
        guard key != nil else { return false }
        let start = ends, kept = await readKept()
        if approved == nil { approved = kept && start == ends }
        return approved == true
      }
    }

    private func readKept() async -> Bool {
      guard let key, let file = try? place("bin"), let off = try? place("off") else { return false }
      // The second one is of the server, which cannot always reach this app. Without it the kept yes would count again.
      let notes = [off, off.deletingLastPathComponent().appending(path: "super-agent-off")]
      if notes.contains(where: { FileManager.default.fileExists(atPath: $0.path) }) {
        await invalidate()
        return false
      }
      guard let data = try? Data(contentsOf: file), let box = try? AES.GCM.SealedBox(combined: data),
        let clear = try? AES.GCM.open(box, using: key), let text = String(data: clear, encoding: .utf8),
        text.hasPrefix(Self.prefix)
      else { return false }
      return await secrets.matches(String(text.dropFirst(Self.prefix.count)))
    }

    func ask(_ confirm: @escaping @MainActor (_ untilQuit: Bool) async -> Bool) async -> Bool {
      let start = ends
      guard await confirm(key == nil), start == ends else { return false }
      return await alone { [self] in
        let answer = await secrets.renew(NativeStrings.text("turn on Super agent mode in Fox"))
        guard answer.agreed else { return false }
        guard start == ends else {
          await invalidate()
          return false
        }
        approved = true
        notKept = !keep(answer.secret)
        return true
      }
    }

    private func keep(_ secret: String?) -> Bool {
      guard let secret, let key, let file = try? place("bin"), let off = try? place("off"),
        let sealed = try? AES.GCM.seal(Data((Self.prefix + secret).utf8), using: key).combined,
        (try? sealed.write(to: file, options: .atomic)) != nil
      else { return false }
      try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
      try? FileManager.default.removeItem(at: off)
      return !FileManager.default.fileExists(atPath: off.path)
    }

    func forget() async {
      ends += 1
      approved = false
      await alone { [self] in
        approved = false
        await invalidate()
      }
    }

    private func invalidate() async {
      let files = FileManager.default
      guard let file = try? place("bin"), let off = try? place("off") else {
        if await !secrets.remove() { warnStillKept?() }
        return
      }
      try? files.removeItem(at: file)
      let fileGone = !files.fileExists(atPath: file.path) || (try? Data().write(to: file)) != nil
      let secretGone = await secrets.remove()
      if fileGone && secretGone {
        try? files.removeItem(at: off)
        return
      }
      let noted = (try? Data().write(to: off)) != nil
      if !noted && !fileGone && !secretGone { warnStillKept?() }
    }
  }

  extension SuperAgentApproval.Secrets {
    /// The helper makes the secret, so the Mac asks the person before another program reads it.
    static func helper(_ helper: URL) -> Self {
      @Sendable func run(_ action: String, _ input: String, wait: Duration) async -> (code: Int32, output: String) {
        let child = Process()
        let stdin = Pipe(), stdout = Pipe()
        child.executableURL = helper
        child.arguments = ["--approval", action, "super-agent-native"]
        child.standardInput = stdin
        child.standardOutput = stdout
        child.standardError = FileHandle.nullDevice
        do { try child.run() } catch { return (1, "") }
        // On stdin, because every program can list the arguments of another one.
        try? stdin.fileHandleForWriting.write(contentsOf: Data(input.utf8))
        try? stdin.fileHandleForWriting.close()
        let limit = Task {
          try await Task.sleep(for: wait)
          if child.isRunning { child.terminate() }
        }
        defer { limit.cancel() }
        return await Task.detached {
          let data = stdout.fileHandleForReading.readDataToEndOfFile()
          child.waitUntilExit()
          let clean = child.terminationReason == .exit
          return (clean ? child.terminationStatus : 1,
            String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
        }.value
      }
      let notKept: Int32 = 3
      return Self(
        renew: { reason in
          let answer = await run("renew", reason, wait: .seconds(180))
          if answer.code == 0, !answer.output.isEmpty { return (true, answer.output) }
          return (answer.code == notKept, nil)
        },
        matches: { await run("matches", $0, wait: .seconds(10)).code == 0 },
        remove: { await run("remove", "", wait: .seconds(10)).code == 0 })
    }
  }
#endif
