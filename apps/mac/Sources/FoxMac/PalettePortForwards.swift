#if !FOX_STORE
  import AppKit
  import FoxKit
  import Network

  @MainActor final class PalettePortForwards {
    private let queue = DispatchQueue(label: "Fox port forwarding")
    private var forwards: [UInt16: Forward] = [:]

    private final class Forward {
      let listener: NWListener
      var connections: [UUID: Task<Void, Never>] = [:]
      var local: UInt16? { listener.port?.rawValue }

      init(_ listener: NWListener) { self.listener = listener }
      deinit {
        listener.cancel()
        for connection in connections.values { connection.cancel() }
      }
    }

    func start(
      _ remote: UInt16, server: RemoteServer,
      ready: (@MainActor @Sendable (UInt16) -> Void)? = nil,
      report: @escaping @MainActor @Sendable (String) -> Void
    ) {
      guard remote > 0, forwards[remote] == nil,
        !forwards.values.contains(where: { $0.local == remote }), forwards.count < 16
      else {
        report("This port is already forwarded or used by another forward.")
        return
      }
      do {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        let forward = Forward(listener)
        forwards[remote] = forward
        listener.newConnectionHandler = { [weak self] connection in
          Task { @MainActor in
            guard let self, let forward = self.forwards[remote], let local = forward.local,
              forward.connections.count < 16
            else {
              connection.cancel()
              return
            }
            let id = UUID()
            connection.start(queue: self.queue)
            forward.connections[id] = Task.detached { [weak self] in
              await Self.serve(connection, local: local, remote: remote, server: server)
              await self?.finish(remote: remote, connection: id)
            }
          }
        }
        listener.stateUpdateHandler = { [weak self, weak listener] state in
          Task { @MainActor in
            guard let self, let listener, self.forwards[remote]?.listener === listener else {
              return
            }
            switch state {
            case .ready:
              guard let local = listener.port?.rawValue, self.forwards[local] == nil else {
                self.forwards[remote] = nil
                report("Couldn’t assign a loopback port. Try again.")
                return
              }
              ready?(local)
              report("Forwarded port \(remote) to 127.0.0.1:\(local).")
            case .failed, .waiting:
              self.forwards[remote] = nil
              report("Couldn’t open a listener on this Mac.")
            default: break
            }
          }
        }
        listener.start(queue: queue)
      } catch { report("Couldn’t open a listener on this Mac.") }
    }

    func localPort(for port: UInt16) -> UInt16? { forwards[port]?.local }
    func stop(_ port: UInt16) { forwards[port] = nil }

    func stopAll() { forwards.removeAll() }

    func level(servers: [TerminalDiscoveredServer] = [], forward: @escaping (UInt16) -> Void = { _ in },
      start: @escaping () -> Void) -> Palette.Level {
      var actions = forwards.keys.sorted().compactMap { remote -> Command? in
        guard let local = forwards[remote]?.local,
          let url = URL(string: "http://127.0.0.1:\(local)/")
        else { return nil }
        let address = "127.0.0.1:\(local)"
        return Command(
          "Forwarded", address, icon: "point.2.connected.trianglepath.dotted",
          searchTerms: "remote port \(remote)",
          next: { [weak self] in
            Palette.Level(
              prompt: "Port \(remote) · " + address,
              commands: Self.actions(address, url) { self?.forwards[remote] = nil })
          })
      }
      var offered = Set(forwards.keys)
      for server in servers.sorted(by: { $0.port < $1.port }) where offered.insert(server.port).inserted {
        actions.append(Command("Forward a port", said("Forward localhost:%1$@", String(server.port)), icon: "server.rack",
          subtitle: server.processName ?? "") { forward(server.port) })
      }
      actions.append(Command("Forward a port", "Forward a port…", icon: "plus", start))
      return Palette.Level(prompt: "Search forwarded ports…", commands: actions)
    }

    static func actions(_ address: String, _ url: URL, stop: @escaping () -> Void) -> [Command] {
      [
        Command(address, "Open in browser", icon: "arrow.up.right.square") { Outside.open(url) },
        Command(address, "Copy address", icon: "doc.on.doc") { () -> Void in
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(url.absoluteString, forType: .string)
        },
        Command(address, "Stop forwarding", icon: "stop.circle", stop),
      ]
    }

    private func finish(remote: UInt16, connection: UUID) {
      forwards[remote]?.connections[connection] = nil
    }

    private nonisolated static func sameUser(_ connection: NWConnection, local: UInt16) async
      -> Bool
    {
      guard case .hostPort(let host, let port) = connection.endpoint,
        String(describing: host) == "127.0.0.1"
      else { return false }
      let peer = "127.0.0.1:\(port.rawValue)"
      let target = "n" + peer + "->127.0.0.1:\(local)"
      let process = Process()
      let output = Pipe()
      process.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
      process.arguments = ["-nP", "-iTCP@" + peer, "-F", "un"]
      process.standardOutput = output
      process.standardError = FileHandle.nullDevice
      do { try process.run() } catch { return false }
      let timeout = Task {
        try? await Task.sleep(for: .seconds(5))
        if !Task.isCancelled, process.isRunning { process.terminate() }
      }
      defer { timeout.cancel() }
      guard let data = try? output.fileHandleForReading.readToEnd(),
        let data = String(data: data, encoding: .utf8)
      else { return false }
      var owner: UInt32?
      for field in data.split(separator: "\n") {
        if field.first == "p" {
          owner = nil
        } else if field.first == "u" {
          owner = UInt32(field.dropFirst())
        } else if field == target {
          return owner == getuid()
        }
      }
      return false
    }

    private nonisolated static func serve(
      _ connection: NWConnection, local: UInt16, remote: UInt16, server: RemoteServer
    ) async {
      defer { connection.cancel() }
      guard await sameUser(connection, local: local), !Task.isCancelled,
        let socket = try? await server.openPalettePortTunnel(remote)
      else { return }
      await withTaskCancellationHandler {
        await withTaskGroup(of: Void.self) { group in
          group.addTask {
            do {
              while let data = try await receive(connection) { try await socket.send(.data(data)) }
            } catch {}
          }
          group.addTask {
            do {
              while case .data(let bytes) = try await socket.receive() {
                try await withCheckedThrowingContinuation {
                  (done: CheckedContinuation<Void, Error>) in
                  connection.send(
                    content: bytes,
                    completion: .contentProcessed { error in
                      if let error { done.resume(throwing: error) } else { done.resume() }
                    })
                }
              }
            } catch {}
          }
          _ = await group.next()
          connection.cancel()
          socket.cancel(with: .normalClosure, reason: nil)
          group.cancelAll()
        }
      } onCancel: {
        connection.cancel()
        socket.cancel(with: .goingAway, reason: nil)
      }
    }

    private nonisolated static func receive(_ connection: NWConnection) async throws -> Data? {
      try await withCheckedThrowingContinuation { done in
        connection.receive(minimumIncompleteLength: 1, maximumLength: 32 * 1024) {
          data, _, _, error in
          if let error { done.resume(throwing: error) } else { done.resume(returning: data) }
        }
      }
    }
  }

  extension Workspace {
    struct ForwardingTarget {
      let chat: String
      let server: RemoteServer
      let forwards: PalettePortForwards
    }

    var forwardingTarget: ForwardingTarget? {
      guard let chat = selected?.chatID else { return nil }
      let facts = facts(for: chat)
      guard facts.connected, facts.permissions.contains("terminal:operate"),
        let host = facts.destination?.base.host,
        !["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)
      else { return nil }
      if ComputerID.computer(chat) != nil {
        guard let computer = computer(for: chat), let remote = computer.server else { return nil }
        return .init(chat: chat, server: remote, forwards: computer.forwards)
      }
      guard let remote = server as? RemoteServer, let forwards = owner?.root.paletteForwards else { return nil }
      return .init(chat: chat, server: remote, forwards: forwards)
    }

    func forwardedPortsLevel() -> Palette.Level {
      let prompt = "Search forwarded ports…"
      guard let view = palette, let target = forwardingTarget else { return .init(prompt: prompt, commands: []) }
      view.serverTask?.cancel()
      view.servers = []
      if live {
        view.serverTask = Task { [weak view] in
          do {
            for try await list in target.server.terminalDiscoveredServers(chat: target.chat) {
              guard !Task.isCancelled else { return }
              view?.servers = list
            }
          } catch {}
        }
      }
      let entries = { [weak self, weak view] in
        target.forwards.level(servers: view?.servers ?? [], forward: { [weak self] port in
          self?.forward(port, to: target)
        }) { [weak self] in
          self?.prompt("Forward a port", "Enter a loopback port on the connected computer.", submit: "Forward") { [weak self] input in
            guard let port = UInt16(input), port > 0 else {
              self?.report("Enter a port from 1 to 65535.", in: target.chat)
              return
            }
            self?.forward(port, to: target)
          }
        }.commands
      }
      return .init(prompt: prompt, commands: [], liveCommands: entries)
    }

    private func forward(_ port: UInt16, to target: ForwardingTarget) {
      Task { [weak self] in
        guard (try? await target.server.previewTunnelAllowed()) == true else {
          self?.report("The preview tunnel is unavailable on this computer.", in: target.chat)
          return
        }
        guard self != nil else { return }
        target.forwards.start(port, server: target.server) { [weak self] message in
          self?.report(message, in: target.chat)
        }
      }
    }
  }
#endif
