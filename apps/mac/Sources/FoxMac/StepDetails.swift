import AppKit
import FoxKit

/// The newest line of every working chat, also of chats that are not open.
@MainActor final class LiveLines {
  private var tasks = [String: Task<Void, Never>]()
  private var words = [String: [String: String]]()
  private var redraw: Task<Void, Never>?
  var changed: (([String: String]) -> Void)?

  func follow(_ server: RemoteServer, _ key: String) {
    guard tasks[key] == nil else { return }
    tasks[key] = Task { [weak self] in
      do {
        for try await lines in server.activityLines() {
          guard let self, !Task.isCancelled else { return }
          accept(lines, key)
        }
      } catch {}
      guard !Task.isCancelled else { return }
      self?.stop(key)
    }
  }

  func accept(_ lines: [ActivityLine], _ key: String) {
    let next = lines.reduce(into: words[key] ?? [:]) { $0[$1.threadId] = StepWords.words($1) }
    guard next != words[key] else { return }
    words[key] = next
    redrawSoon()
  }

  /// A busy agent changes its line often, and the list needs no more than two looks a second.
  private func redrawSoon() {
    guard redraw == nil else { return }
    redraw = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(500))
      guard let self, !Task.isCancelled else { return }
      redraw = nil
      changed?(words.values.reduce(into: [:]) { $0.merge($1) { _, new in new } })
    }
  }

  func stop(_ key: String) {
    tasks.removeValue(forKey: key)?.cancel()
    if words.removeValue(forKey: key) != nil { redrawSoon() }
  }

  deinit {
    tasks.values.forEach { $0.cancel() }
    redraw?.cancel()
  }
}

extension Application {
  func followLines(of server: RemoteServer, _ info: ServerInfo, _ key: String) {
    guard info.activityLines else { return liveLines.stop(key) }
    liveLines.changed = { [weak self] words in
      guard let self else { return }
      for app in [self] + children {
        app.workspace.sidebar.liveLines = words
        app.workspace.updateSidebar()
      }
    }
    liveLines.follow(server, key)
  }
}

extension MessageRow {
  /// An opened step on the computer: what it saw, and its script behind Details.
  func stepDetails(
    _ item: ChatMessage, width: CGFloat, style s: Style, state: TranscriptOutputState,
    resize: @escaping () -> Void, failure: String?
  ) -> Surface {
    let view = Surface()
    view.paint(.clear)
    var x: CGFloat = 0, y: CGFloat = 0, tall: CGFloat = 0
    for index in 0..<(item.stepPictures ?? 0) {
      let id = [thread ?? "", item.id, String(index)].joined(separator: "/")
      var size = pictures?.frame(id, maximum: width) ?? NSSize(width: 240, height: 150)
      let scale = min(1, Measures.stepPictureHeight / size.height)
      size = NSSize(width: floor(size.width * scale), height: floor(size.height * scale))
      if x > 0, x + size.width > width {
        x = 0
        y += tall + 8
        tall = 0
      }
      let name = NativeStrings.text("Picture") + ((item.stepPictures ?? 0) > 1 ? " \(index + 1)" : "")
      let tile = PictureTile(name, style: s) { [weak self] in self?.savePicture($0, name: name) }
      view.put(tile, x, y, size.width, size.height)
      x += size.width + 8
      tall = max(tall, size.height)
      if let data = pictures?.data(id) { tile.show(data) } else if let remote = remote as? RemoteServer, let thread {
        tile.preview.task = Task { [weak tile, pictures] in
          do {
            let data = try await remote.stepPicture(chat: thread, item: item.id, index: index)
            if pictures?.store(data, for: id) == true { resize() } else { tile?.show(data) }
          } catch {
            tile?.preview.imagePosition = .noImage
            tile?.preview.alignment = .center
            tile?.preview.title = NativeStrings.text("Image unavailable")
          }
        }
      }
    }
    if tall > 0 { y += tall + 6 }
    let toggle = s.button(NativeStrings.text(state.showsDetails ? "Hide details" : "Details"), nil) {
      state.showsDetails.toggle()
      resize()
    }
    toggle.alignment = .left
    toggle.contentTintColor = s.muted
    view.put(toggle, 0, y, ceil(toggle.intrinsicContentSize.width), 24)
    y += 26
    if state.showsDetails, case .tool(let input, let output, _) = item.detail {
      let panel = outputCard(command: input, output: output ?? "", style: s, width: width, state: state, resize: resize,
        status: item.needsBody ? failure ?? NativeStrings.text("Loading…") : nil, language: "javascript", directory: item.directory)
      view.put(panel, 0, y, panel.frame.width, panel.frame.height)
      y += panel.frame.height
    }
    view.frame.size = NSSize(width: width, height: y)
    return view
  }
}
