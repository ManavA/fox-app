#if os(macOS) && (!FOX_STORE || FOX_STORE_ENGINE)
  import Foundation
  import Darwin

  public struct LocalOwner: Sendable, Equatable {
    public let base: URL
    public let environmentID: String
    public let pid: Int32
    public let serviceManaged: Bool

    struct Record: Decodable, Equatable {
      let version, port: Int
      let pid: Int32
      let ownerId, devUrl, serverVersion: String?
      let startedAt, origin: String
      let serviceManaged: Bool?
      func verify(processStart: Date?, listener: Int32?, lock: Int32?, now: Date = Date()) throws
        -> URL
      {
        guard version == 1, pid > 1, (1...65535).contains(port), devUrl == nil,
          let serverVersion, !serverVersion.isEmpty,
          ownerId.map({ UUID(uuidString: $0) != nil }) ?? true,
          let start = try? Date(
            startedAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)),
          let processStart, processStart <= start, start <= now, listener == pid, lock == pid,
          ["http://127.0.0.1:\(port)", "http://localhost:\(port)"].contains(origin),
          let url = URL(string: "http://127.0.0.1:\(port)")
        else { throw FoxClientError.invalidEndpoint }
        return url
      }
    }

    public static func stateDirectory(home: URL, override: String?, development: Bool = false)
      throws -> URL
    {
      let value = override?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let base: URL
      if value.isEmpty {
        base = home.appending(path: ".fox")
      } else if value == "~" {
        base = home
      } else if value.hasPrefix("~/") || value.hasPrefix("~\\") {
        base = home.appending(path: String(value.dropFirst(2)))
      } else if value.hasPrefix("/") {
        base = URL(filePath: value)
      } else {
        throw FoxClientError.invalidEndpoint
      }
      return base.appending(path: development && value.isEmpty ? "dev" : "userdata")
    }

    public static func discover(
      enabled: Bool = true, home: URL = FileManager.default.homeDirectoryForCurrentUser,
      override: String? = ProcessInfo.processInfo.environment["T3CODE_HOME"],
      development: Bool = false, expectedID: String? = nil
    ) async throws -> LocalOwner? {
      guard enabled else { return nil }
      let dir = try stateDirectory(home: home, override: override, development: development)
      for attempt in 0...3 {
        try Task.checkCancellation()
        do {
          let (before, base) = try probe(dir)
          let config = URLSessionConfiguration.ephemeral
          config.urlCache = nil
          config.urlCredentialStorage = nil
          config.httpCookieStorage = nil
          let session = URLSession(
            configuration: config, delegate: NoRedirect(), delegateQueue: nil)
          defer { session.invalidateAndCancel() }
          let (bytes, response) = try await session.data(
            for: URLRequest(
              url: base.appending(path: ".well-known/t3/environment"), timeoutInterval: 2))
          guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw FoxClientError.invalidEndpoint
          }
          let descriptor = try JSONDecoder().decode(WireDescriptor.self, from: bytes)
          try descriptor.validate(expectedID: expectedID)
          guard descriptor.serverVersion == before.serverVersion, !descriptor.environmentId.isEmpty,
            try probe(dir).0 == before
          else { throw FoxClientError.invalidEndpoint }
          return LocalOwner(
            base: base, environmentID: descriptor.environmentId, pid: before.pid,
            serviceManaged: before.serviceManaged ?? false)
        } catch FoxClientError.environmentChanged {
          throw FoxClientError.environmentChanged
        } catch FoxClientError.incompatibleServer(let v) {
          throw FoxClientError.incompatibleServer(v)
        } catch {
          if attempt == 3 { throw FoxClientError.invalidEndpoint }
          try await Task.sleep(for: .milliseconds(100 << attempt))
        }
      }
      return nil
    }
    private static func probe(_ dir: URL) throws -> (Record, URL) {
      let runtime = dir.appending(path: "server-runtime.json")
      let lock = dir.appending(path: "server-owner.sqlite")
      for url in [dir.deletingLastPathComponent(), dir, runtime, lock] {
        var info = stat()
        guard url.resolvingSymlinksInPath().path == url.path, lstat(url.path, &info) == 0,
          info.st_uid == getuid(),
          info.st_mode & S_IFMT == ((url == runtime || url == lock) ? S_IFREG : S_IFDIR),
          url != runtime || info.st_size <= 65536
        else { throw FoxClientError.invalidEndpoint }
      }
      let r = try JSONDecoder().decode(Record.self, from: Data(contentsOf: runtime))
      guard r.pid > 1, (1...65535).contains(r.port) else { throw FoxClientError.invalidEndpoint }
      let fd = open(lock.path, O_RDONLY | O_NOFOLLOW)
      guard fd >= 0 else { throw FoxClientError.invalidEndpoint }
      defer { close(fd) }
      // SQLite's exclusive transaction holds the entire shared byte range. Query without acquiring it.
      var query = flock(
        l_start: 0x4000_0002, l_len: 510, l_pid: 0, l_type: Int16(F_RDLCK),
        l_whence: Int16(SEEK_SET))
      guard fcntl(fd, F_GETLK, &query) == 0, query.l_type == F_WRLCK, query.l_pid == r.pid else {
        throw FoxClientError.invalidEndpoint
      }
      var process = kinfo_proc()
      var length = MemoryLayout<kinfo_proc>.size
      var queryPID = [CTL_KERN, KERN_PROC, KERN_PROC_PID, r.pid]
      let result = sysctl(&queryPID, 4, &process, &length, nil, 0)
      guard result == 0, length == MemoryLayout<kinfo_proc>.size,
        process.kp_eproc.e_ucred.cr_uid == getuid()
      else { throw FoxClientError.invalidEndpoint }
      let started = Date(
        timeIntervalSince1970: TimeInterval(process.kp_proc.p_un.__p_starttime.tv_sec))
      let listeners = try output(
        "/usr/sbin/lsof", ["-nP", "-a", "-i4TCP:\(r.port)", "-sTCP:LISTEN", "-Fpn"])
      let lines = listeners.split(separator: "\n")
      guard lines.contains("n127.0.0.1:\(r.port)") || lines.contains("n*:\(r.port)") else {
        throw FoxClientError.invalidEndpoint
      }
      let pids = Set(lines.filter { $0.first == "p" }.compactMap { Int32($0.dropFirst()) })
      return (
        r,
        try r.verify(
          processStart: started, listener: pids.count == 1 ? pids.first : nil, lock: query.l_pid)
      )
    }
    private static func output(_ path: String, _ args: [String]) throws -> String {
      let p = Process()
      let pipe = Pipe()
      p.executableURL = URL(filePath: path)
      p.arguments = args
      p.environment = ["LC_ALL": "C"]
      p.standardOutput = pipe
      p.standardError = FileHandle.nullDevice
      try p.run()
      let data = pipe.fileHandleForReading.readDataToEndOfFile()
      p.waitUntilExit()
      guard p.terminationStatus == 0 else { throw FoxClientError.invalidEndpoint }
      return String(decoding: data, as: UTF8.self)
    }
  }
#endif
