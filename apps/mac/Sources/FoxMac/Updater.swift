#if !FOX_STORE
  import AppKit
  import CryptoKit
  import Darwin
  import Foundation
  import Security

  struct FoxVersion: Comparable, Sendable {
    let text: String
    private let numbers: [Int]
    let beta: Int?

    init?(_ text: String) {
      guard
        let match = text.wholeMatch(
          of: /(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-beta\.(0|[1-9][0-9]*))?/),
        let major = Int(match.1), let minor = Int(match.2), let patch = Int(match.3),
        match.4 == nil || Int(match.4!) != nil
      else { return nil }
      self.text = text
      numbers = [major, minor, patch]
      beta = match.4.flatMap { Int($0) }
    }

    static func < (lhs: Self, rhs: Self) -> Bool {
      if lhs.numbers != rhs.numbers { return lhs.numbers.lexicographicallyPrecedes(rhs.numbers) }
      guard let lb = lhs.beta else { return false }
      return rhs.beta.map { lb < $0 } ?? true
    }
  }

  enum UpdateChannel: String, Sendable {
    case latest, beta
    var title: String { self == .latest ? "Stable" : "Beta" }
  }

  enum UpdateError: String, LocalizedError {
    case feed = "Couldn’t check for updates."
    case download = "Couldn’t download the update."
    case size = "The download is the wrong size."
    case hash = "The download is damaged."
    case signature = "Fox couldn’t verify the update."
    case space = "There isn’t enough space for the update."
    case folder = "Fox can’t replace the app in this folder."
    case rollback = "The update didn’t start. Fox restored the previous version."
    case trialRunning = "Fox couldn’t finish the restart. The previous app is still saved."
    case recovery = "Fox couldn’t restore the previous app."
    var errorDescription: String? { rawValue }
  }

  struct UpdateAsset: Sendable {
    let version: FoxVersion
    let name: String
    let size: Int64
    let hash: Data

    init?(_ yaml: String, channel: UpdateChannel) {
      // The release writer emits scalar versions and flat file rows. Ignore unrelated YAML fields.
      let lines = yaml.split(whereSeparator: \.isNewline).map(String.init)
      func value(_ line: String, _ prefix: String) -> String? {
        guard line.hasPrefix(prefix) else { return nil }
        var result = line.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces)
        if (result.hasPrefix("'") && result.hasSuffix("'"))
          || (result.hasPrefix("\"") && result.hasSuffix("\""))
        {
          result = String(result.dropFirst().dropLast())
        }
        return result
      }
      let versions = lines.compactMap { value($0, "version:") }
      guard versions.count == 1, let version = FoxVersion(versions[0]),
        channel == .beta || version.beta == nil, let start = lines.firstIndex(of: "files:")
      else { return nil }
      let names = ["Fox-\(version.text)-arm64.zip", "Fox-\(version.text).zip"]
      var matching = [[String: String]]()
      var fields: [String: String]?
      for line in lines.dropFirst(start + 1).prefix(while: { $0.first?.isWhitespace == true }) {
        let row = line.trimmingCharacters(in: .whitespaces)
        if let url = value(row, "- url:") {
          if let fields { matching.append(fields) }
          fields = names.contains(url) ? ["url": url] : nil
        } else if let key = ["sha512", "size"].first(where: { row.hasPrefix($0 + ":") }),
          fields != nil
        {
          guard fields?[key] == nil else { return nil }
          fields?[key] = value(row, key + ":")
        }
      }
      if let fields { matching.append(fields) }
      guard matching.count == 1, let name = matching[0]["url"],
        let size = matching[0]["size"].flatMap(Int64.init), (1...4_000_000_000).contains(size),
        let hash = matching[0]["sha512"].flatMap({ Data(base64Encoded: $0) }), hash.count == 64
      else { return nil }
      self.version = version
      self.name = name
      self.size = size
      self.hash = hash
    }
  }

  private func updateCommand(_ executable: URL, _ arguments: [String]) throws {
    let process = Process()
    process.executableURL = executable
    process.arguments = arguments
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else { throw UpdateError.signature }
  }

  struct UpdateTrust: Sendable {
    let running: URL
    var requireNotarization = true
    /// Takes the signer from this process, because another app may stand at its path by now.
    var live = false

    private func code(_ url: URL) throws -> SecStaticCode {
      var code: SecStaticCode?
      guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code else {
        throw UpdateError.signature
      }
      return code
    }

    private func signer() throws -> SecStaticCode {
      guard live else { return try code(running) }
      var own: SecCode?, kept: SecStaticCode?, designated: SecRequirement?
      guard SecCodeCopySelf([], &own) == errSecSuccess, let own, SecCodeCopyStaticCode(own, [], &kept) == errSecSuccess, let kept,
        SecCodeCopyDesignatedRequirement(kept, [], &designated) == errSecSuccess, let designated,
        SecCodeCheckValidity(own, [], designated) == errSecSuccess
      else { throw UpdateError.signature }
      return kept
    }

    private func requirement(_ expression: String) throws -> SecRequirement {
      var requirement: SecRequirement?
      guard
        SecRequirementCreateWithString(expression as CFString, [], &requirement) == errSecSuccess,
        let requirement
      else { throw UpdateError.signature }
      return requirement
    }

    private var strict: SecCSFlags {
      SecCSFlags(
        rawValue: kSecCSStrictValidate | kSecCSCheckNestedCode | kSecCSCheckAllArchitectures)
    }

    func isDeveloperID() -> Bool {
      guard Bundle(url: running)?.bundleIdentifier == "com.foxapp.desktop",
        let code = try? code(running),
        let requirement = try? requirement(
          "anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists")
      else { return false }
      return SecStaticCodeCheckValidity(
        code,
        SecCSFlags(rawValue: kSecCSDoNotValidateResources), requirement) == errSecSuccess
    }

    func verify(_ candidate: URL) throws {
      let oldCode = try signer()
      let newCode = try code(candidate)
      var designated: SecRequirement?
      guard SecCodeCopyDesignatedRequirement(oldCode, [], &designated) == errSecSuccess,
        let designated, SecStaticCodeCheckValidity(newCode, strict, designated) == errSecSuccess
      else { throw UpdateError.signature }
      if requireNotarization {
        func team(_ code: SecStaticCode) -> String? {
          var info: CFDictionary?
          guard
            SecCodeCopySigningInformation(
              code, SecCSFlags(rawValue: kSecCSSigningInformation),
              &info) == errSecSuccess
          else { return nil }
          return (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String
        }
        guard let teamID = team(oldCode), team(newCode) == teamID else {
          throw UpdateError.signature
        }
        // Require an actual ticket as well as Gatekeeper policy approval.
        let notarized = try requirement("notarized")
        guard SecStaticCodeCheckValidity(newCode, [], notarized) == errSecSuccess
        else { throw UpdateError.signature }
        try updateCommand(
          URL(filePath: "/usr/sbin/spctl"), ["--assess", "--type", "execute", candidate.path])
      }
    }
  }

  private final class UpdateRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    let loopback: Bool
    init(loopback: Bool) { self.loopback = loopback }
    func allows(_ url: URL?) -> Bool {
      guard let url, url.user == nil, url.password == nil else { return false }
      if loopback { return url.scheme == "http" && url.host == "127.0.0.1" }
      return url.scheme == "https" && url.port == nil
        && [
          "github.com", "api.github.com", "release-assets.githubusercontent.com",
          "objects.githubusercontent.com",
        ].contains(url.host)
    }
    func urlSession(
      _ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse,
      newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
      completionHandler(allows(request.url) ? request : nil)
    }
  }

  struct UpdateSource: Sendable {
    static let releases = URL(string: "https://github.com/ManavA/fox-app/releases")!
    let local: URL?

    private struct Release: Decodable {
      let tag_name: String
      let assets: [Asset]
      struct Asset: Decodable { let name: String }
    }

    private var redirects: UpdateRedirects { UpdateRedirects(loopback: local != nil) }
    private var configuration: URLSessionConfiguration {
      let config = URLSessionConfiguration.ephemeral
      config.httpShouldSetCookies = false
      config.urlCredentialStorage = nil
      config.connectionProxyDictionary = [:]
      config.timeoutIntervalForRequest = 30
      config.timeoutIntervalForResource = 30 * 60
      return config
    }

    private func read(_ url: URL, limit: Int) async throws -> Data {
      let redirects = redirects
      guard redirects.allows(url) else { throw UpdateError.feed }
      let session = URLSession(
        configuration: configuration, delegate: redirects, delegateQueue: nil)
      defer { session.invalidateAndCancel() }
      let (bytes, response) = try await session.bytes(from: url)
      guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw UpdateError.feed }
      var data = Data()
      for try await byte in bytes {
        guard data.count < limit else { throw UpdateError.feed }
        data.append(byte)
      }
      return data
    }

    func latest(_ channel: UpdateChannel, after current: FoxVersion) async throws
      -> (UpdateAsset, URL)?
    {
      if let local {
        let data = try await read(
          local.appending(path: channel.rawValue + "-mac.yml"), limit: 65_536)
        guard let asset = UpdateAsset(String(decoding: data, as: UTF8.self), channel: channel)
        else { throw UpdateError.feed }
        return asset.version > current ? (asset, local.appending(path: asset.name)) : nil
      }
      let endpoint = URL(
        string: "https://api.github.com/repos/ManavA/fox-app/releases?per_page=50")!
      let releases = try JSONDecoder().decode(
        [Release].self, from: await read(endpoint, limit: 8_000_000))
      let candidates = releases.compactMap { release -> (FoxVersion, String)? in
        guard release.tag_name.hasPrefix("v"),
          let version = FoxVersion(String(release.tag_name.dropFirst())),
          version > current, channel == .beta || version.beta == nil
        else { return nil }
        let feed = version.beta == nil ? "latest-mac.yml" : "beta-mac.yml"
        return release.assets.contains { $0.name == feed } ? (version, feed) : nil
      }
      guard let (version, feed) = candidates.max(by: { $0.0 < $1.0 }) else { return nil }
      let folder = Self.releases.appending(path: "download/v" + version.text)
      let data = try await read(folder.appending(path: feed), limit: 65_536)
      guard let asset = UpdateAsset(String(decoding: data, as: UTF8.self), channel: channel),
        asset.version == version
      else { throw UpdateError.feed }
      return (asset, folder.appending(path: asset.name))
    }

    func download(
      _ url: URL, asset: UpdateAsset, to output: URL, progress: @Sendable (Int) -> Void = { _ in }
    ) async throws {
      let redirects = redirects
      guard redirects.allows(url) else { throw UpdateError.download }
      let session = URLSession(
        configuration: configuration, delegate: redirects, delegateQueue: nil)
      defer { session.invalidateAndCancel() }
      guard
        FileManager.default.createFile(
          atPath: output.path, contents: nil,
          attributes: [.posixPermissions: 0o600])
      else { throw UpdateError.download }
      let file = try FileHandle(forWritingTo: output)
      defer { try? file.close() }
      var offset: Int64 = 0
      var digest = SHA512()
      var percent = 0
      for attempt in 0..<3 {
        var request = URLRequest(url: url)
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        if offset > 0 { request.setValue("bytes=\(offset)-", forHTTPHeaderField: "Range") }
        var buffer = Data()
        buffer.reserveCapacity(128 * 1024)
        do {
          let (bytes, response) = try await session.bytes(for: request)
          guard let http = response as? HTTPURLResponse else { throw UpdateError.download }
          switch http.statusCode {
          case 200:
            if offset > 0 {
              try file.truncate(atOffset: 0)
              try file.seek(toOffset: 0)
              offset = 0
              digest = SHA512()
            }
            if http.expectedContentLength >= 0 && http.expectedContentLength != asset.size {
              throw UpdateError.size
            }
          case 206 where offset > 0:
            guard
              http.value(forHTTPHeaderField: "Content-Range")
                == "bytes \(offset)-\(asset.size - 1)/\(asset.size)"
            else { throw UpdateError.size }
          default: throw UpdateError.download
          }
          for try await byte in bytes {
            buffer.append(byte)
            guard offset + Int64(buffer.count) <= asset.size else { throw UpdateError.size }
            if buffer.count == 128 * 1024 {
              try file.write(contentsOf: buffer)
              digest.update(data: buffer)
              offset += Int64(buffer.count)
              buffer.removeAll(keepingCapacity: true)
              let done = Int(offset * 100 / asset.size)
              if done > percent {
                percent = done
                progress(done)
              }
            }
          }
        } catch let error as UpdateError {
          throw error
        } catch let error as URLError {
          try Task.checkCancellation()
          guard attempt < 2 else { throw error }
        }
        try file.write(contentsOf: buffer)
        digest.update(data: buffer)
        offset += Int64(buffer.count)
        if offset == asset.size {
          guard Data(digest.finalize()) == asset.hash else { throw UpdateError.hash }
          return
        }
      }
      throw UpdateError.size
    }
  }

  struct UpdateStage: Sendable {
    let directory: URL
    var app: URL { directory.appending(path: "Fox.app", directoryHint: .isDirectory) }

    static func prepare(
      source: UpdateSource, asset: UpdateAsset, url: URL, trust: UpdateTrust, at root: URL,
      available: @Sendable (URL) -> Int64 = {
        (try? $0.resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity)
          .map(Int64.init) ?? 0
      },
      progress: @Sendable (Int) -> Void = { _ in }
    ) async throws -> Self {
      guard available(root) >= asset.size * 4 else { throw UpdateError.space }
      let directory = root.appending(
        path: ".fox-download-" + UUID().uuidString, directoryHint: .isDirectory)
      let stage = Self(directory: directory)
      try FileManager.default.createDirectory(
        at: directory, withIntermediateDirectories: false,
        attributes: [.posixPermissions: 0o700])
      do {
        let archive = directory.appending(path: "update.zip")
        try await source.download(url, asset: asset, to: archive, progress: progress)
        // The system extractor's default secure paths reject traversal and paths through symlinks.
        try updateCommand(
          URL(filePath: "/usr/bin/tar"),
          ["-xf", archive.path, "-C", directory.path, "--mac-metadata", "--no-same-owner"])
        guard stage.app.resolvingSymlinksInPath().path == stage.app.path,
          let bundle = Bundle(url: stage.app), let running = Bundle(url: trust.running),
          bundle.bundleIdentifier == running.bundleIdentifier,
          bundle.object(forInfoDictionaryKey: "FoxReleaseVersion") as? String == asset.version.text,
          bundle.object(forInfoDictionaryKey: "CFBundleExecutable") as? String == "FoxMac"
        else { throw UpdateError.signature }
        try trust.verify(stage.app)
        try FileManager.default.removeItem(at: archive)
        return stage
      } catch {
        try? FileManager.default.removeItem(at: directory)
        if (error as NSError).code == NSFileWriteOutOfSpaceError { throw UpdateError.space }
        throw error
      }
    }
  }

  struct UpdateSwap {
    let target: URL
    let stage: UpdateStage
    var candidate: URL { stage.app }
    var ready: URL { stage.directory.appending(path: "started") }

    static func prepare(_ source: UpdateStage, target: URL, trust: UpdateTrust) throws -> Self {
      let parent = target.deletingLastPathComponent()
      guard target.path == target.resolvingSymlinksInPath().path,
        access(parent.path, W_OK | X_OK) == 0, access(target.path, W_OK) == 0
      else { throw UpdateError.folder }
      let folder = parent.appending(
        path: ".fox-replace-" + UUID().uuidString, directoryHint: .isDirectory)
      do {
        try FileManager.default.createDirectory(
          at: folder, withIntermediateDirectories: false,
          attributes: [.posixPermissions: 0o700])
      } catch { throw UpdateError.folder }
      let swap = Self(target: target, stage: UpdateStage(directory: folder))
      do {
        try updateCommand(URL(filePath: "/usr/bin/ditto"), [source.app.path, swap.candidate.path])
        try trust.verify(swap.candidate)
        return swap
      } catch {
        try? FileManager.default.removeItem(at: folder)
        throw error
      }
    }

    private func exchange() throws {
      guard renameatx_np(AT_FDCWD, target.path, AT_FDCWD, candidate.path, UInt32(RENAME_SWAP)) == 0
      else { throw UpdateError.folder }
    }

    func run(launch: (URL) throws -> Bool) throws {
      try exchange()
      let started: Bool
      do { started = try launch(ready) } catch UpdateError.trialRunning {
        throw UpdateError.trialRunning
      } catch { started = false }
      if !started {
        do { try exchange() } catch { throw UpdateError.recovery }
      }
      try? FileManager.default.removeItem(at: stage.directory)
      if !started { throw UpdateError.rollback }
    }

    private func start(_ arguments: [String]) throws -> Process {
      let process = Process()
      guard let executable = Bundle(url: target)?.executableURL else { throw UpdateError.signature }
      process.executableURL = executable
      process.arguments = arguments
      process.standardInput = FileHandle.nullDevice
      try process.run()
      return process
    }

    func launchTrial(_ ready: URL, timeout: TimeInterval = 60) throws -> Bool {
      let process = try start(["--fox-update-started", ready.path])
      let deadline = ProcessInfo.processInfo.systemUptime + timeout
      while process.isRunning && ProcessInfo.processInfo.systemUptime < deadline {
        if FileManager.default.fileExists(atPath: ready.path) { return true }
        Thread.sleep(forTimeInterval: 0.1)
      }
      guard process.isRunning else { return FileManager.default.fileExists(atPath: ready.path) }
      if FileManager.default.fileExists(atPath: ready.path) { return true }
      // This is the exact child launched above; never signal a PID from disk or another app.
      process.terminate()
      let stopDeadline = ProcessInfo.processInfo.systemUptime + 5
      while process.isRunning && ProcessInfo.processInfo.systemUptime < stopDeadline {
        Thread.sleep(forTimeInterval: 0.1)
      }
      guard !process.isRunning else { throw UpdateError.trialRunning }
      return false
    }

    static func installWorker(_ args: [String]) -> Int32 {
      let target = Bundle.main.bundleURL.resolvingSymlinksInPath()
      let trust = UpdateTrust(running: target)
      guard args.count == 2, let uuid = UUID(uuidString: args[1]), trust.isDeveloperID() else {
        return 1
      }
      let stage = UpdateStage(
        directory: target.deletingLastPathComponent()
          .appending(path: ".fox-replace-" + uuid.uuidString, directoryHint: .isDirectory))
      let swap = Self(target: target, stage: stage)
      var info = stat()
      guard lstat(stage.directory.path, &info) == 0, info.st_uid == getuid(),
        info.st_mode & S_IFMT == S_IFDIR, info.st_mode & 0o077 == 0,
        swap.candidate.resolvingSymlinksInPath().path == swap.candidate.path
      else { return 1 }
      // The running app closes this pipe at exit. An explicit byte arms the swap.
      guard (try? FileHandle.standardInput.readToEnd()) == Data([1]) else {
        try? FileManager.default.removeItem(at: stage.directory)
        return 1
      }
      let version =
        (Bundle(url: swap.candidate)?.object(forInfoDictionaryKey: "FoxReleaseVersion") as? String)
        .flatMap(FoxVersion.init)
      do {
        guard let version,
          let current = (Bundle.main.object(forInfoDictionaryKey: "FoxReleaseVersion") as? String)
            .flatMap(FoxVersion.init), version > current
        else { throw UpdateError.signature }
        try trust.verify(swap.candidate)
        try swap.run(launch: { try swap.launchTrial($0) })
        return 0
      } catch UpdateError.trialRunning {
        // Never exchange or reopen while the trial still owns the app path.
        return 1
      } catch UpdateError.recovery {
        // Preserve both bundles if the filesystem refuses rollback.
        return 1
      } catch UpdateError.rollback {
        _ = try? swap.start(["--fox-update-restored", version?.text ?? ""])
        return 1
      } catch {
        // If the exchange itself failed, keep the staged directory for recovery.
        _ = try? swap.start(["--fox-update-failed"])
        return 1
      }
    }

    static func markStarted(_ arguments: [String], bundle: URL = Bundle.main.bundleURL) {
      guard let index = arguments.firstIndex(of: "--fox-update-started"),
        arguments.indices.contains(index + 1)
      else { return }
      let marker = URL(filePath: arguments[index + 1]).standardizedFileURL
      let directory = marker.deletingLastPathComponent()
      let prefix = ".fox-replace-"
      let name = directory.lastPathComponent
      var info = stat()
      guard marker.lastPathComponent == "started", name.hasPrefix(prefix),
        UUID(uuidString: String(name.dropFirst(prefix.count))) != nil,
        directory.deletingLastPathComponent().path
          == bundle.resolvingSymlinksInPath().deletingLastPathComponent().path,
        lstat(directory.path, &info) == 0, info.st_uid == getuid(),
        info.st_mode & S_IFMT == S_IFDIR, info.st_mode & 0o077 == 0
      else { return }
      try? Data().write(to: marker, options: .atomic)
    }
  }

  @MainActor final class Updater {
    enum State: Equatable {
      case idle, checking, current
      case available(String)
      case downloading
      case ready(String)
      case installing
      case failed(String)
      var text: String {
        switch self {
        case .idle: "Check for a new version."
        case .checking: "Checking…"
        case .current: "Fox is up to date."
        case .available(let version): "Fox \(version) is available."
        case .downloading: "Downloading…"
        case .ready: "Update ready. Fox will restart when idle."
        case .installing: "Restarting Fox…"
        case .failed(let message): message
        }
      }
    }

    private(set) var state: State = .idle { didSet { changed?() } }
    var changed: (() -> Void)?
    var idle: (() -> Bool)?
    var waitsFor: (() -> Int)?
    private(set) var progress = 0 { didSet { if progress != oldValue { changed?() } } }
    private(set) var checkedAt: Date?
    private(set) var countdown: Int? { didSet { if countdown != oldValue { changed?() } } }
    private(set) var wait = UpdateWait()
    private var watch: Any?
    var install: ((UpdateStage, Bool) async throws -> Bool)?
    private let current: FoxVersion
    private let trust: UpdateTrust
    // A rehearsal can serve its feed on 127.0.0.1. Downloads still need Fox's signature and Apple's ticket.
    private let source = UpdateSource(
      local: ProcessInfo.processInfo.environment["FOX_UPDATE_FEED"].flatMap(URL.init(string:)))
    private let defaults: UserDefaults
    private let root: URL
    private var work: Task<Void, Never>?
    private var pending: (UpdateAsset, URL)?
    private var stage: UpdateStage?
    private var timer: Task<Void, Never>?
    private var paused = false
    private var lastCheck = Date.distantPast

    init(current: FoxVersion, trust: UpdateTrust, root: URL, defaults: UserDefaults = .standard) {
      self.current = current
      self.trust = trust
      self.root = root
      self.defaults = defaults
    }

    convenience init?() {
      let bundle = Bundle.main
      guard
        let version = (bundle.object(forInfoDictionaryKey: "FoxReleaseVersion") as? String)
          .flatMap(FoxVersion.init), bundle.bundleIdentifier == "com.foxapp.desktop"
      else { return nil }
      let trust = UpdateTrust(running: bundle.bundleURL.resolvingSymlinksInPath())
      guard trust.isDeveloperID() else { return nil }
      self.init(
        current: version, trust: trust,
        root: FileManager.default.temporaryDirectory.resolvingSymlinksInPath())
      let arguments = CommandLine.arguments
      if let index = arguments.firstIndex(of: "--fox-update-restored") {
        if arguments.indices.contains(index + 1), let version = FoxVersion(arguments[index + 1]) {
          defaults.set(version.text, forKey: "nativeRejectedUpdate")
        }
        state = .failed(UpdateError.rollback.rawValue)
        lastCheck = .now
      } else if arguments.contains("--fox-update-failed") {
        state = .failed(UpdateError.folder.rawValue)
        lastCheck = .now
      }
    }

    var channel: UpdateChannel {
      get {
        defaults.string(forKey: "nativeUpdateChannel").flatMap(UpdateChannel.init)
          ?? (current.beta == nil ? .latest : .beta)
      }
      set {
        guard newValue != channel, state != .installing else { return }
        defaults.set(newValue.rawValue, forKey: "nativeUpdateChannel")
        work?.cancel()
        work = nil
        discard()
        check()
      }
    }

    var automatic: Bool {
      get { defaults.object(forKey: "nativeAutomaticDownloads") as? Bool ?? true }
      set {
        defaults.set(newValue, forKey: "nativeAutomaticDownloads")
        if newValue, case .available = state { download() } else { changed?() }
      }
    }

    func start() {
      guard timer == nil else { return }
      watch = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown]) {
        [weak self] event in
        self?.used()
        return event
      }
      timer = Task { [weak self] in
        while !Task.isCancelled {
          if let self {
            if Date.now.timeIntervalSince(lastCheck) >= 3600 { check(manual: false) }
            tick()
          }
          do { try await Task.sleep(for: .seconds(self?.countdown == nil ? 20 : 1)) } catch { return }
        }
      }
    }

    func tick(_ now: Date = .now) {
      guard !paused, work == nil, case .ready = state else { countdown = nil; return }
      switch wait.step(now, idle: idle?() ?? true) {
      case .wait: countdown = nil
      case .count(let left): countdown = left
      case .restart:
        countdown = nil
        // A server that is still busy keeps Fox open. The next try needs new quiet time.
        wait.used(now)
        apply(force: false)
      }
    }

    func used(_ now: Date = .now) {
      wait.used(now)
      countdown = nil
    }

    func postpone(_ now: Date = .now) {
      wait.postpone(now)
      countdown = nil
      changed?()
    }

    /// Goes on where it failed: the download again when a version was found, else a new check.
    func retry() {
      if pending != nil, stage == nil { download() } else { check() }
    }

    func check(manual: Bool = true) {
      guard work == nil, stage == nil else { return }
      lastCheck = .now
      state = .checking
      let channel = channel
      work = Task {
        do {
          let result = try await source.latest(channel, after: current)
          try Task.checkCancellation()
          work = nil
          pending = result
          checkedAt = .now
          if let (asset, _) = result {
            state = .available(asset.version.text)
            if automatic
              && (manual || defaults.string(forKey: "nativeRejectedUpdate") != asset.version.text)
            {
              download()
            }
          } else {
            state = .current
          }
        } catch {
          guard !Task.isCancelled else { return }
          work = nil
          state = .failed(UpdateError.feed.rawValue)
        }
      }
    }

    func download() {
      guard work == nil, let (asset, url) = pending else { return }
      progress = 0
      state = .downloading
      work = Task {
        do {
          let result = try await UpdateStage.prepare(
            source: source, asset: asset, url: url,
            trust: trust, at: root,
            progress: { percent in Task { @MainActor [weak self] in self?.progress = percent } })
          if Task.isCancelled {
            try? FileManager.default.removeItem(at: result.directory)
            return
          }
          work = nil
          stage = result
          paused = false
          state = .ready(asset.version.text)
        } catch {
          guard !Task.isCancelled else { return }
          work = nil
          state = .failed((error as? UpdateError ?? .download).rawValue)
        }
      }
    }

    func apply(force: Bool) {
      guard work == nil, let stage, let install, let (asset, _) = pending else { return }
      work = Task {
        defer { work = nil }
        do {
          if try await install(stage, force) {
            state = .installing
            discard()
          }
        } catch {
          paused = true
          state = .failed((error as? UpdateError ?? .folder).rawValue)
          discard()
          lastCheck = .now
        }
        if state == .installing {
          paused = true
        } else if !paused {
          state = .ready(asset.version.text)
        }
      }
    }

    private func discard() {
      if let stage { try? FileManager.default.removeItem(at: stage.directory) }
      stage = nil
      pending = nil
    }
  }
#endif
