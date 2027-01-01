#if !FOX_STORE || FOX_STORE_ENGINE
  import AppKit
  import CryptoKit
  import Darwin
  import Foundation
  import FoxKit
  import SystemConfiguration

  enum EngineError: LocalizedError {
    case unsafeHome, occupied, missingBundle, timeout
    case exited(Int32)
    case stopping
    var errorDescription: String? {
      switch self {
      case .unsafeHome: "Fox can’t verify its data folder. Check the drive and folder ownership."
      case .occupied: "Fox found a server using this data folder but couldn’t connect to it."
      case .missingBundle: "Fox is missing files. Install a complete copy of Fox."
      case .timeout: "Fox didn’t start in time."
      case .exited(let code): "Fox stopped (exit \(code))."
      case .stopping: "Fox couldn’t shut down the local server. Show the log and try again."
      }
    }
    @MainActor var words: String {
      if case .exited(let code) = self { return NativeStrings.format("Fox stopped (exit %@).", "\(code)") }
      return NativeStrings.text(localizedDescription)
    }
  }

  private final class EngineNoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse,
      newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) { completionHandler(nil) }
  }

  @MainActor final class Engine {
    struct Host {
      let base: URL
      let environmentID: String
      let pid: Int32
      let credential: FoxCredential
    }

    #if FOX_STORE
      static let outlivesTheApp = false
    #else
      static let outlivesTheApp = true
    #endif
    private let resources: URL
    private let environment: [String: String]
    private lazy var session: URLSession = {
      let config = URLSessionConfiguration.ephemeral
      config.httpShouldSetCookies = false
      config.urlCredentialStorage = nil
      config.connectionProxyDictionary = [:]
      return URLSession(configuration: config, delegate: EngineNoRedirect(), delegateQueue: nil)
    }()
    var child: Process?
    private var bootstrap: String?
    var allowLocalNetwork = false
    var tailscalePort: Int?
    private var readReach = false

    /// How other devices reach this server. A paired phone keeps the address, so the next start uses it again.
    struct Reach: Codable, Equatable {
      var port: Int?
      var localNetwork: Bool?
      var tailscalePort: Int?
      /// Turned off by the person. The next server takes back what the last one left in Tailscale.
      var tailscaleClosing: Int?
      /// What a running server does, which can differ from the choice until it restarts.
      var open: Open?

      struct Open: Codable, Equatable {
        var pid: Int32
        var port: Int
        var localNetwork: Bool
        var tailscalePort: Int?
      }

      /// `usual` is the port of a Fox that ran here before its port was saved.
      mutating func started(_ now: Open, localNetwork: Bool, tailscalePort: Int?, usual: Int? = nil) {
        // Another program can hold the port for a while. A paired phone still knows the old one.
        port = port ?? usual ?? now.port
        self.localNetwork = localNetwork
        self.tailscalePort = tailscalePort
        if tailscalePort != nil { tailscaleClosing = nil }
        open = now
      }
      /// What the person has to know while the server is not where paired phones look for it.
      func note(for now: Int?, joined: Bool) -> String? {
        guard let port, let now, now != port else { return nil }
        return joined ? "Fox still works on another port than the one that paired phones know. Quit Fox, choose Stop everything, then open it again."
          : "Another program took Fox’s usual port. Phones paired before connect again once it is free and Fox restarts."
      }
      func openNow(_ pid: Int32) -> Open? { open?.pid == pid ? open : nil }

      private static let name = "native-engine-network.json"
      static func read(_ folder: URL) -> Self {
        (try? JSONDecoder().decode(Self.self, from: Data(contentsOf: folder.appending(path: name)))) ?? Self()
      }
      func save(_ folder: URL) throws {
        try JSONEncoder().encode(self).write(to: folder.appending(path: Self.name), options: .atomic)
      }
    }
    /// What the running server opened, also one that kept working while Fox was closed.
    private(set) var opened: Reach.Open?
    private(set) var portNote: String?

    static func localNetworkAddress() -> String? { networkAddresses()?.first(where: PhoneNetwork.isPrivate) }

    /// The addresses of the network that this Mac uses first. Nil without a network.
    static func networkAddresses() -> [String]? {
      let global = SCDynamicStoreCopyValue(nil, "State:/Network/Global/IPv4" as CFString)
        as? [String: Any]
      guard let name = global?["PrimaryInterface"] as? String else { return nil }
      let settings = SCDynamicStoreCopyValue(nil, "State:/Network/Interface/\(name)/IPv4" as CFString)
        as? [String: Any]
      return settings?["Addresses"] as? [String] ?? []
    }

    func localNetworkURL(for host: Host) -> URL? {
      guard let opened, opened.pid == host.pid, opened.localNetwork,
        let address = Self.localNetworkAddress(), let port = host.base.port else { return nil }
      return URL(string: "http://\(address):\(port)")
    }
    private var backgroundOwner: LocalOwner?
    private var joinedExit: ProcessExitWatch?
    private var starts: [ContinuousClock.Instant] = []
    private var stopping = false
    var onExit: (() -> Void)?
    #if !FOX_STORE
      var computerWindow: (() -> NSWindow?)?
      var computerPermissions: (() -> Void)?
      private var computerChannel: EngineComputerChannel?
      var allowsComputerControl: Bool { computerChannel != nil }
      private(set) lazy var superAgent = SuperAgentApproval(folder: { [weak self] in
        guard let self else { throw EngineError.unsafeHome }
        return try data
      }, secrets: .helper(resources.appending(path: "computer-control/t3-computer-control")))
      func allowControlFromPage(_ yes: ControlYes) { computerChannel?.allowFromPage(yes) }

      /// Works without a connection to the server: this app holds the yes, and the note stops every other one.
      func endSuperAgent() async throws {
        computerChannel?.endSuperAgent()
        // Before the keychain answers, so that it cannot come after a later yes.
        let noted = Result { try noteSuperAgentOff() }
        await superAgent.forget()
        try noted.get()
      }
    #endif

    init(
      resources: URL = Bundle.main.resourceURL!,
      environment: [String: String]? = nil
    ) {
      self.resources = resources
      #if FOX_STORE
        var launchEnvironment = environment ?? ProcessInfo.processInfo.environment
        if environment == nil { launchEnvironment["HOME"] = NSHomeDirectory() }
        self.environment = launchEnvironment
      #else
        self.environment = environment ?? ProcessInfo.processInfo.environment
      #endif
    }

    private var node: URL { resources.appending(path: "engine/bin/node") }
    private var entry: URL { resources.appending(path: "engine/server/bin.mjs") }
    #if !FOX_STORE
      var command: ShellCommand? {
        let accountHome = URL(filePath: NSHomeDirectory(), directoryHint: .isDirectory).resolvingSymlinksInPath()
        guard override == nil, home.path == accountHome.path, environment["FOX_ENGINE_TEST"] != "1" else { return nil }
        let bundle = resources.resolvingSymlinksInPath().deletingLastPathComponent().deletingLastPathComponent()
        let parent = bundle.deletingLastPathComponent()
        let applications = ["/Applications", accountHome.appending(path: "Applications").path].map {
          URL(filePath: $0).resolvingSymlinksInPath().path
        }
        guard bundle.pathExtension == "app", applications.contains(parent.path), let data = try? data else { return nil }
        return ShellCommand(node: node, entry: entry, data: data.deletingLastPathComponent())
      }
    #endif
    private nonisolated var home: URL {
      URL(filePath: environment["HOME"] ?? NSHomeDirectory(), directoryHint: .isDirectory)
        .resolvingSymlinksInPath().standardizedFileURL
    }
    private nonisolated var override: String? { environment["T3CODE_HOME"] }
    private nonisolated var data: URL {
      get throws {
        try LocalOwner.stateDirectory(home: home, override: override).standardizedFileURL
      }
    }
    var serverRuns: Bool { (try? ownerLockIsBusy(data)) == true }
    func folder() throws -> URL { try prepare() }
    func olderCopy() async -> Int32? {
      guard serverRuns, let owner = try? await discover(nil) else { return nil }
      var info = proc_bsdinfo()
      let size = Int32(MemoryLayout<proc_bsdinfo>.size)
      guard proc_pidinfo(owner.pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
      let parent = Int32(info.pbi_ppid)
      guard parent > 1, parent != getpid(), NSRunningApplication(processIdentifier: parent) != nil else { return nil }
      return parent
    }
    var logURL: URL? { try? data.appending(path: "logs/native-engine.log") }
    var ownsRunningHost: Bool { child?.isRunning == true }
    var backgroundRunning: Bool { backgroundOwner != nil }
    var mayStopHost: Bool { ownsRunningHost || backgroundOwner != nil }

    private nonisolated func validate(_ directory: URL) throws {
      var info = stat()
      if lstat(directory.path, &info) == 0 {
        guard info.st_mode & S_IFMT == S_IFDIR, info.st_uid == getuid(),
          directory.resolvingSymlinksInPath().path == directory.path
        else { throw EngineError.unsafeHome }
      } else {
        guard errno == ENOENT, directory.deletingLastPathComponent().path == home.path else {
          throw EngineError.unsafeHome
        }
        try FileManager.default.createDirectory(
          at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
      }
    }

    private nonisolated func prepare() throws -> URL {
      let directory = try data
      guard directory.path.hasPrefix("/"),
        directory.deletingLastPathComponent().path != "/"
      else { throw EngineError.unsafeHome }
      try validate(directory.deletingLastPathComponent())
      try validateChild(directory)
      return directory
    }

    private nonisolated func validateChild(_ directory: URL) throws {
      var info = stat()
      if lstat(directory.path, &info) == 0 {
        guard info.st_mode & S_IFMT == S_IFDIR, info.st_uid == getuid(),
          directory.resolvingSymlinksInPath().path == directory.path
        else { throw EngineError.unsafeHome }
        return
      }
      guard errno == ENOENT else { throw EngineError.unsafeHome }
      try FileManager.default.createDirectory(
        at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    }

    private nonisolated func ownerLockIsBusy(_ directory: URL) throws -> Bool {
      let url = directory.appending(path: "server-owner.sqlite")
      let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
      if fd < 0 {
        if errno == ENOENT { return false }
        throw EngineError.unsafeHome
      }
      defer { close(fd) }
      var info = stat()
      var query = flock(
        l_start: 0x4000_0002, l_len: 510, l_pid: 0,
        l_type: Int16(F_RDLCK), l_whence: Int16(SEEK_SET))
      guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_uid == getuid(),
        fcntl(fd, F_GETLK, &query) == 0
      else { throw EngineError.unsafeHome }
      return query.l_type != F_UNLCK
    }

    private func discover(_ expectedID: String?) async throws -> LocalOwner? {
      do {
        return try await LocalOwner.discover(
          home: home, override: data.deletingLastPathComponent().path, expectedID: expectedID)
      } catch FoxClientError.invalidEndpoint { return nil }
    }

    func start(expectedID: String? = nil) async throws -> Host {
      let (directory, occupied) = try await Task.detached(priority: .userInitiated) {
        let directory = try self.prepare()
        return (directory, try self.ownerLockIsBusy(directory))
      }.value
      try Task.checkCancellation()
      if ownsRunningHost || occupied {
        return try await join(expectedID: expectedID)
      }
      // Only the server can reserve the directory. Exit 78 means another launcher won.
      let clock = ContinuousClock()
      starts.removeAll { $0.duration(to: clock.now) > .seconds(120) }
      guard starts.count < 4 else { throw EngineError.exited(1) }
      starts.append(clock.now)
      let reach = Reach.read(directory)
      if !readReach {
        readReach = true
        allowLocalNetwork = allowLocalNetwork || reach.localNetwork == true
        tailscalePort = tailscalePort ?? reach.tailscalePort
      }
      let first = environment["FOX_ENGINE_TEST"] == "1" ? 15301 : 3773
      let port = try Self.availablePort(last: reach.port, first: first)
      let hadServer = FileManager.default.fileExists(atPath: directory.appending(path: "statev2.sqlite").path)
      let secret = UUID().uuidString + UUID().uuidString
      let readiness = UUID().uuidString + UUID().uuidString
      // Also without a network: nothing opens it later, when the Mac joins one.
      let exposing = allowLocalNetwork
      let serving = tailscalePort
      let process = try launch(directory, port, closing: serving == nil ? reach.tailscaleClosing : nil, secret: secret, readiness: readiness,
        bindHost: exposing ? "0.0.0.0" : "127.0.0.1")
      let cutoff = clock.now + .seconds(35)
      do {
        let base = URL(string: "http://127.0.0.1:\(port)")!
        while clock.now < cutoff {
          try Task.checkCancellation()
          if !process.isRunning {
            if process.terminationStatus == 78 { return try await join(expectedID: expectedID) }
            throw EngineError.exited(process.terminationStatus)
          }
          if await provesReady(base, secret: readiness),
            let id = try await descriptorID(base, expectedID: expectedID), process.isRunning
          {
            process.terminationHandler = { [weak self] stopped in
              Task { @MainActor in
                guard let self, self.child === stopped, !self.stopping else { return }
                self.closeComputerChannel()
                self.child = nil
                self.bootstrap = nil
                self.onExit?()
              }
            }
            let now = Reach.Open(pid: process.processIdentifier, port: port, localNetwork: exposing, tailscalePort: serving)
            opened = now
            var saved = Reach.read(directory)
            saved.started(now, localNetwork: allowLocalNetwork, tailscalePort: tailscalePort, usual: hadServer ? first : nil)
            portNote = saved.note(for: port, joined: false)
            do { try saved.save(directory) } catch { NSLog("Fox could not save how devices reach it: \(error)") }
            return Host(
              base: base, environmentID: id, pid: process.processIdentifier,
              credential: .desktopBootstrap { Self.token(secret) })
          }
          try await Task.sleep(for: .milliseconds(80))
        }
        throw EngineError.timeout
      } catch {
        if process.isRunning {
          try await stop()
        }
        throw error
      }
    }

    private func join(expectedID: String?) async throws -> Host {
      guard let owner = try await discover(expectedID) else { throw EngineError.occupied }
      if child?.processIdentifier == owner.pid, let bootstrap {
        return Host(
          base: owner.base, environmentID: owner.environmentID, pid: owner.pid,
          credential: .desktopBootstrap { Self.token(bootstrap) })
      }
      let credential = try await pairingCredential(owner)
      backgroundOwner = (try? nativeOwnerID(owner)) != nil ? owner : nil
      let reach = (try? data).map(Reach.read)
      opened = reach?.openNow(owner.pid)
      portNote = reach?.note(for: owner.base.port, joined: true)
      if !readReach, let reach {
        readReach = true
        allowLocalNetwork = reach.localNetwork == true
        tailscalePort = reach.tailscalePort
      }
      watchJoined(owner.pid)
      return Host(
        base: owner.base, environmentID: owner.environmentID, pid: owner.pid,
        credential: .pairing(credential))
    }

    func watchJoined(_ pid: Int32) {
      joinedExit?.cancel()
      joinedExit = ProcessExitWatch(pid) { [weak self] in
        guard let self, !stopping else { return }
        joinedExit = nil
        backgroundOwner = nil
        onExit?()
      }
    }

    private func pairingCredential(_ owner: LocalOwner) async throws -> String {
      let directory = try data
      let pair = Process()
      pair.executableURL = node
      pair.arguments = [
        entry.path, "pair", "--base-dir", directory.deletingLastPathComponent().path,
        "--label", "Fox for Mac",
      ]
      pair.currentDirectoryURL = home
      pair.environment = childEnvironment(directory)
      let output = Pipe()
      pair.standardOutput = output
      pair.standardError = FileHandle.nullDevice
      try pair.run()
      let capture = Task.detached { output.fileHandleForReading.readDataToEndOfFile() }
      defer {
        if pair.isRunning, pair.processIdentifier > 1 { pair.terminate() }
        capture.cancel()
      }
      for _ in 0..<50 {
        if !pair.isRunning { break }
        try await Task.sleep(for: .milliseconds(100))
      }
      guard !pair.isRunning, pair.terminationStatus == 0,
        let line = String(data: await capture.value, encoding: .utf8)?
          .split(whereSeparator: \.isNewline).first(where: { $0.hasPrefix("Pairing URL: ") }),
        let link = URLComponents(string: String(line.dropFirst("Pairing URL: ".count))),
        link.port == owner.base.port,
        let fragment = link.percentEncodedFragment,
        let credential = URLComponents(string: "?" + fragment)?.queryItems?.first(where: {
          $0.name == "token"
        })?.value, !credential.isEmpty,
        try await discover(owner.environmentID) == owner
      else { throw EngineError.occupied }
      return credential
    }

    #if FOX_STORE
      /// The App Sandbox refuses the git in /usr/bin, which only starts the one of the developer tools.
      static func sandboxPath(_ own: String) -> String {
        [own, "/Library/Developer/CommandLineTools/usr/bin",
          "/Applications/Xcode.app/Contents/Developer/usr/bin", own + "/../no-tools", "/usr/bin", "/bin", "/usr/sbin", "/sbin",
        ].joined(separator: ":")
      }

      static func hasGit(_ path: String) -> Bool {
        path.split(separator: ":").contains { !$0.hasSuffix("/no-tools") && $0 != "/usr/bin"
          && FileManager.default.isExecutableFile(atPath: $0 + "/git") }
      }
    #endif

    private func childEnvironment(_ directory: URL) -> [String: String] {
      var env = environment
      for key in [
        "NODE_OPTIONS", "NODE_PATH", "ELECTRON_RUN_AS_NODE", "VITE_DEV_SERVER_URL",
        "T3CODE_BOOTSTRAP_FD", "T3CODE_MODE", "T3CODE_PORT", "T3CODE_HOST",
      ] {
        env.removeValue(forKey: key)
      }
      let cli = resources.appending(path: "engine/cli")
      let engineBin = resources.appending(path: "engine/bin").path
      env["T3CODE_CLI_PATH"] = cli.appending(path: "fox-app").path
      env["HOME"] = home.path
      #if FOX_STORE
        env["PATH"] = cli.path + ":" + Self.sandboxPath(engineBin)
        env["FOX_APP_SANDBOX"] = "1"
        env["T3CODE_BUNDLED_CODEX_PATH"] = resources.appending(path: "engine/bin/codex").path
      #else
        let userBins = [".local/bin", "bin", ".npm-global/bin", ".volta/bin", ".local/share/mise/shims", ".bun/bin"]
          .map { home.appending(path: $0).path }
        let inherited = env["PATH"]?.split(separator: ":").map(String.init) ?? []
        let usual = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        env["PATH"] = ([cli.path] + inherited + userBins + usual + [engineBin]).joined(separator: ":")
      #endif
      env["T3CODE_HOME"] = directory.deletingLastPathComponent().path
      env["T3CODE_NO_BROWSER"] = "1"
      env["T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD"] = "0"
      env["T3CODE_BUNDLED_FOXDB_DIR"] = resources.appending(path: "foxdb").path
      env["FOX_TERMINAL_HOST_PATH"] =
        resources.appending(path: "terminal-host/fox-terminal-host").path
      return env
    }

    private func launch(_ directory: URL, _ port: Int, closing: Int?, secret: String, readiness: String, bindHost: String) throws
      -> Process
    {
      guard FileManager.default.isExecutableFile(atPath: node.path),
        FileManager.default.isReadableFile(atPath: entry.path)
      else { throw EngineError.missingBundle }
      let logs = directory.appending(path: "logs", directoryHint: .isDirectory)
      try validateChild(logs)
      let logPath = logs.appending(path: "native-engine.log").path
      let fd = open(
        logPath, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK, 0o600)
      guard fd >= 0 else { throw EngineError.unsafeHome }
      let log = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
      var info = stat()
      guard fstat(fd, &info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG,
        info.st_nlink == 1
      else { throw EngineError.unsafeHome }
      if info.st_size > 4 * 1024 * 1024 { _ = ftruncate(fd, 0) }

      var limits = rlimit()
      if getrlimit(RLIMIT_NOFILE, &limits) == 0, limits.rlim_cur < 8192 {
        limits.rlim_cur = min(limits.rlim_max, 8192)
        _ = setrlimit(RLIMIT_NOFILE, &limits)
      }
      let process = Process()
      process.executableURL = node
      process.arguments = [
        entry.path, "serve", "--bootstrap-fd", "0", "--no-browser",
        "--host", bindHost, "--port", String(port),
      ]
      process.currentDirectoryURL = home
      process.environment = childEnvironment(directory)
      let input = Pipe()
      var envelope: [String: Any] = [
        "mode": "desktop", "noBrowser": true, "port": port, "host": "127.0.0.1",
        "t3Home": directory.deletingLastPathComponent().path,
        "desktopBootstrapToken": Self.token(secret), "desktopBootstrapSecret": secret,
        "desktopReadinessSecret": readiness, "tailscaleServeEnabled": tailscalePort != nil,
        "desktopKeepWorking": Self.outlivesTheApp,
        "shellEnvironmentPrepared": !Self.outlivesTheApp || environment["FOX_ENGINE_TEST"] == "1",
        "tailscaleServePort": tailscalePort ?? closing ?? port, "tailscaleServeClose": closing != nil,
        "resourceMonitorPath": resources.appending(path: "resource-monitor/t3-resource-monitor")
          .path,
      ]
      #if !FOX_STORE
        let helper = resources.appending(path: "computer-control/t3-computer-control")
        var computer: EngineComputerChannel?
        if environment["FOX_ENGINE_TEST"] != "1", let channel = EngineComputerChannel(helper: helper, superAgent: superAgent) {
          computer = channel
          channel.window = computerWindow
          channel.openPermissions = computerPermissions
          channel.configure(process)
          envelope["desktopComputerFd"] = 8
          envelope["desktopComputerControlFd"] = 9
          envelope["computerControlPath"] = helper.path
        }
      #endif
      // Write before spawn so a failed exec cannot cause SIGPIPE while transferring the envelope.
      try input.fileHandleForWriting.write(
        contentsOf: JSONSerialization.data(withJSONObject: envelope) + Data([10]))
      try input.fileHandleForWriting.close()
      process.standardInput = input
      #if FOX_STORE
        process.standardOutput = log
      #else
        if computer == nil { process.standardOutput = log }
      #endif
      process.standardError = log
      try process.run()
      #if !FOX_STORE
        computerChannel?.close()
        computerChannel = computer
        computer?.start()
      #endif
      child = process
      bootstrap = secret
      return process
    }

    private func nativeOwnerID(_ owner: LocalOwner) throws -> String {
      struct Runtime: Decodable {
        let pid: Int32
        let nativeEngine: Bool
        let ownerId: String
      }
      let path = try data.appending(path: "server-runtime.json")
      let fd = open(path.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
      guard fd >= 0 else { throw EngineError.occupied }
      let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
      var info = stat()
      guard fstat(fd, &info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG,
        info.st_size > 0, info.st_size <= 65536,
        let json = try file.read(upToCount: 65536),
        let runtime = try? JSONDecoder().decode(Runtime.self, from: json),
        runtime.pid == owner.pid, runtime.nativeEngine, UUID(uuidString: runtime.ownerId) != nil
      else { throw EngineError.occupied }
      return runtime.ownerId
    }

    func stop() async throws {
      let process = child
      let detached = backgroundOwner
      guard process?.isRunning == true || detached != nil else { return }
      stopping = true
      defer { stopping = false }
      if let detached {
        guard try await discover(detached.environmentID) == detached else {
          throw EngineError.occupied
        }
        let id = try nativeOwnerID(detached)
        try markTerminalsForShutdown()
        try Data().write(to: data.appending(path: "native-engine-stop-\(id)"), options: .atomic)
        for _ in 0..<100 {
          if try !ownerLockIsBusy(data) {
            backgroundOwner = nil
            joinedExit?.cancel()
            joinedExit = nil
            return
          }
          try? await Task.sleep(for: .milliseconds(100))
        }
        throw EngineError.stopping
      }
      guard let process, process.isRunning, process.processIdentifier > 1 else { return }
      try markTerminalsForShutdown()
      // Only this Process instance can be signaled. A background host stops itself.
      closeComputerChannel()
      process.terminate()
      await Task { @MainActor in
        for _ in 0..<100 where process.isRunning {
          try? await Task.sleep(for: .milliseconds(100))
        }
      }.value
      guard !process.isRunning else { throw EngineError.stopping }
      child = nil
      bootstrap = nil
    }

    private func closeComputerChannel() {
      #if !FOX_STORE
        computerChannel?.close()
        computerChannel = nil
      #endif
    }

    private func markTerminalsForShutdown() throws {
      let terminalHost = try data.appending(path: "terminal-host")
      if FileManager.default.fileExists(atPath: terminalHost.path) {
        try validateChild(terminalHost)
        try Data().write(to: terminalHost.appending(path: "end-terminals"), options: .atomic)
      }
    }

    func detach() {
      if let child, child.isRunning, let folder = try? data {
        try? Data().write(to: folder.appending(path: "native-engine-keep-\(child.processIdentifier)"), options: .atomic)
      }
      closeComputerChannel()
      child?.terminationHandler = nil
      joinedExit?.cancel()
      joinedExit = nil
    }
    func closeRoute(tailscale: Bool) throws {
      let folder = try data
      var reach = Reach.read(folder)
      if tailscale {
        reach.tailscaleClosing = reach.tailscalePort ?? tailscalePort ?? reach.tailscaleClosing
        reach.tailscalePort = nil
        tailscalePort = nil
      } else {
        reach.localNetwork = false
        allowLocalNetwork = false
      }
      try reach.save(folder)
    }

    /// A phone was paired at the address of now.
    func keepPort() {
      guard let opened, let folder = try? data else { return }
      var reach = Reach.read(folder)
      reach.port = opened.port
      try? reach.save(folder)
      portNote = nil
    }

    /// The server turns Super agent mode off when it starts and finds this, whoever kept a yes.
    func noteSuperAgentOff() throws {
      try Data().write(to: data.appending(path: "super-agent-off"), options: .atomic)
    }
    func resetRetryLimit() { starts.removeAll() }
    private nonisolated static func mac(_ secret: String, _ message: String) -> String {
      HMAC<SHA256>.authenticationCode(
        for: Data(message.utf8), using: SymmetricKey(data: Data(secret.utf8))
      )
      .map { String(format: "%02x", $0) }.joined()
    }

    private nonisolated static func token(_ secret: String) -> String {
      let window = Int(floor(Date().timeIntervalSince1970 / (12 * 60 * 60)))
      return mac(secret, "t3-desktop-bootstrap:\(window)")
    }

    private func provesReady(_ base: URL, secret: String) async -> Bool {
      let challenge = UUID().uuidString
      let url = base.appending(path: ".well-known/t3/desktop-readiness")
        .appending(queryItems: [URLQueryItem(name: "challenge", value: challenge)])
      guard
        let (body, response) = try? await session.data(
          for: URLRequest(url: url, timeoutInterval: 1)),
        (response as? HTTPURLResponse)?.statusCode == 200
      else { return false }
      return body == Data(Self.mac(secret, "t3-desktop-readiness:\(challenge)").utf8)
    }

    private func descriptorID(_ base: URL, expectedID: String?) async throws -> String? {
      struct Descriptor: Decodable {
        let environmentId: String
      }
      let url = base.appending(path: ".well-known/t3/environment")
      guard
        let (body, response) = try? await session.data(
          for: URLRequest(url: url, timeoutInterval: 1)),
        (response as? HTTPURLResponse)?.statusCode == 200,
        let descriptor = try? JSONDecoder().decode(Descriptor.self, from: body),
        !descriptor.environmentId.isEmpty
      else { return nil }
      guard expectedID == nil || expectedID == descriptor.environmentId else {
        throw FoxClientError.environmentChanged
      }
      return descriptor.environmentId
    }

    static func availablePort(last: Int?, first: Int) throws -> Int {
      let usual = first..<(first + 200)
      for port in [last].compactMap({ $0 }).filter({ (1024...65535).contains($0) }) + usual where isFree(port) { return port }
      throw EngineError.occupied
    }

    /// Connections that just closed keep a port for a minute. The server takes it all the same, so this asks the way it does.
    private static func isFree(_ port: Int) -> Bool {
      func with(_ host: String, _ call: (Int32, UnsafePointer<sockaddr>, socklen_t) -> Bool) -> Bool {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { close(fd) }
        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = UInt16(port).bigEndian
        address.sin_addr.s_addr = inet_addr(host)
        return withUnsafePointer(to: &address) {
          $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { call(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
      }
      return !with("127.0.0.1") { connect($0, $1, $2) == 0 }
        && ["127.0.0.1", "0.0.0.0"].allSatisfy { with($0) { bind($0, $1, $2) == 0 } }
    }
  }
#endif
