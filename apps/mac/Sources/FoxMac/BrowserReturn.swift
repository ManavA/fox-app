#if !FOX_STORE
  import AppKit
  import FoxKit
  import Network
  import WebKit

  @MainActor extension URL {
    /// Host and port of an address on this computer or its network.
    var nearbyName: String? {
      guard let host else { return nil }
      let name = host + (port.map { ":\($0)" } ?? "")
      return Style.nearbyAddress(name) == nil ? nil : name
    }
    var isOfThisComputer: Bool {
      guard let host = host?.lowercased() else { return false }
      return host == "localhost" || host.hasSuffix(".localhost") || host.hasPrefix("127.") || ["0.0.0.0", "::1", "[::1]"].contains(host)
    }
  }

  extension Browser {
    static let serverPause = Duration.seconds(2)

    /// Loads the page once something answers at its port. It asks only while the person sees the pane.
    func waitForServer(_ url: URL, every pause: Duration = serverPause) {
      serverWatch?.cancel()
      serverWatch = Task { [weak self] in
        while !Task.isCancelled {
          do { try await Task.sleep(for: pause) } catch { return }
          guard let self else { return }
          guard isSeen(self), await Self.answers(url), !Task.isCancelled else { continue }
          page?.load(URLRequest(url: url))
          return
        }
      }
    }

    static func answers(_ url: URL) async -> Bool {
      guard let host = url.host, let port = NWEndpoint.Port(rawValue: UInt16(clamping: url.port ?? (url.scheme == "https" ? 443 : 80)))
      else { return false }
      let name = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
      let connection = NWConnection(host: .init(name), port: port, using: .tcp)
      let (states, feed) = AsyncStream<Bool>.makeStream()
      connection.stateUpdateHandler = { state in
        switch state {
        case .ready: feed.yield(true)
        case .waiting, .failed, .cancelled: feed.yield(false)
        default: break
        }
      }
      connection.start(queue: .global(qos: .utility))
      let limit = Task {
        try? await Task.sleep(for: .seconds(1))
        feed.yield(false)
      }
      defer { limit.cancel(); connection.cancel() }
      for await answer in states { return answer }
      return false
    }

    private static let state = """
      (() => {
        const e = document.activeElement;
        const keys = e && (e.isContentEditable || e.tagName === "TEXTAREA" || e.tagName === "SELECT" || e.tagName === "INPUT"
          && !["button", "submit", "reset", "checkbox", "radio", "range", "image", "file", "color"].includes(e.type));
        return [keys ? 1 : 0, window.scrollX, window.scrollY];
      })()
      """

    /// Shows what the agent changed. A person who types in the page keeps it until the field is left.
    func reloadAfterTurn(every pause: Duration = serverPause) {
      guard let page, !page.isHidden, page.url?.isOfThisComputer == true else { return }
      staleWatch?.cancel()
      staleWatch = Task { [weak self] in
        while !Task.isCancelled {
          guard let self, let page = self.page else { return }
          let state = try? await page.evaluateJavaScript(Self.state, in: nil, contentWorld: .defaultClient) as? [Double]
          guard !Task.isCancelled else { return }
          if let state, state.count == 3, state[0] == 1 {
            do { try await Task.sleep(for: pause) } catch { return }
            continue
          }
          if let state, state.count == 3 { keptPlace = CGPoint(x: state[1], y: state[2]) }
          loadAgain()
          return
        }
      }
    }

    func returnToPlace() {
      guard let place = keptPlace else { return }
      keptPlace = nil
      page?.evaluateJavaScript("window.scrollTo(\(place.x), \(place.y))", in: nil, in: .defaultClient)
    }
  }

  extension Workspace {
    /// A page that runs through a tunnel gets another port at the next start, so its address is of no use then.
    func openPageAddresses() -> [Pane: String] {
      let known = Set(tabs.layouts.values.flatMap(\.leaves)).filter(\.isBrowser)
      var result = tabs.pageAddresses.filter { known.contains($0.key) }
      for pane in known {
        guard let browser = (panes[pane] ?? parked[pane])?.content as? Browser, let url = browser.wanted else { continue }
        let tunnel = (browser.foreign || here.destination?.local == false) && url.isOfThisComputer
        result[pane] = tunnel || webAddress(url.absoluteString) == nil || url.path.hasPrefix(Browser.filePages) ? nil : url.absoluteString
      }
      return result
    }

    /// Pages of this computer beside a chat load again after a turn that used tools.
    func refreshLocalPages(after previous: [Chat]) {
      let before = Dictionary(previous.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
      let ended = shell.chats.filter { chat in
        guard let old = before[chat.id] else { return false }
        return old.activeRunID != nil && chat.activeRunID == nil || old.status == .working && chat.status != .working
      }
      guard !ended.isEmpty else { return }
      for (tab, layout) in tabs.layouts {
        let pages = layout.leaves.filter(\.isBrowser)
        guard !pages.isEmpty else { continue }
        let beside = Set(layout.leaves.compactMap(\.chatID))
        let project = tab == tabs.active ? current?.projectID : nil
        guard ended.contains(where: { chat in
          (beside.contains(chat.id) || chat.parentID.map(beside.contains) == true || beside.isEmpty && chat.projectID == project)
            && usedTools(chat.id, in: before[chat.id]?.activeRunID)
        }) else { continue }
        for pane in pages { ((panes[pane] ?? parked[pane])?.content as? Browser)?.reloadAfterTurn() }
      }
    }

    private func usedTools(_ chat: String, in run: String?) -> Bool {
      guard let items = conversations(chat)?.transcript.items, !items.isEmpty else { return true }
      let turn = run.map { run in items.filter { $0.runID == run } } ?? []
      let rows = turn.isEmpty ? Array(items.suffix(from: items.lastIndex { $0.role == .user } ?? 0)) : turn
      return rows.contains { $0.role == .tool || $0.role == .diff }
    }

    private func conversations(_ chat: String) -> Conversation? {
      (panes[.chat(chat)] ?? parked[.chat(chat)])?.content as? Conversation
    }
  }
#endif
