import AppKit
import FoxKit

/// A run that the person stopped together with others.
struct StoppedRun: Hashable { let chat, run: String }

extension Workspace {
  /// A run that waits for an answer still holds its agent.
  var runningChats: [Chat] {
    shell.chats.filter { ($0.status == .working || $0.activeRunID != nil) && facts(for: $0.id).connected && chatWriteBlock($0.id) == nil }
  }

  /// The chats whose stopped run is still their last one, so nothing the person did since is undone.
  var continuableChats: [Chat] {
    guard let stopped = owner?.root.stoppedRuns, !stopped.isEmpty else { return [] }
    return shell.chats.filter { chat in
      chat.interrupted == true && facts(for: chat.id).connected && chatWriteBlock(chat.id) == nil
        && chat.resultID.map { stopped.contains(StoppedRun(chat: chat.id, run: $0)) } == true
    }
  }

  /// Names the chats, as many as a question can hold, under a line with the count.
  func bulkQuestion(stop: Bool, _ chats: [Chat]) -> (title: String, names: String) {
    if let only = chats.first, chats.count == 1 { return (said(stop ? "Stop \"%1$@\"?" : "Continue \"%1$@\"?", only.title), "") }
    let named = 8
    var names = chats.prefix(named).map(\.title)
    if chats.count > named { names.append(said("and %1$@ more", String(chats.count - named))) }
    return (said(stop ? "Stop %1$@ chats?" : "Continue %1$@ chats?", String(chats.count)), names.joined(separator: "\n"))
  }

  /// Returns the chats that did not stop. A chat can begin its next message before the stop
  /// reaches it, so the runs from before and after count.
  @discardableResult func stopAll(_ chats: [Chat]) async -> [Chat] {
    func runs(_ chat: Chat) -> [StoppedRun] {
      let now = shell.chats.first { $0.id == chat.id }
      return [chat.activeRunID, chat.resultID, now?.activeRunID, now?.resultID].compactMap { $0 }
        .map { StoppedRun(chat: chat.id, run: $0) }
    }
    let before = chats.flatMap(runs)
    let failed = await each(chats) { server, chat in try await server.send(.stop(chat.id)) }
    let gone = Set(failed.map(\.id))
    owner?.root.stoppedRuns.formUnion((before + chats.flatMap(runs)).filter { !gone.contains($0.chat) })
    return failed
  }

  /// Continues each stopped run in its own chat, then lets the waiting messages of that chat go on.
  @discardableResult func continueAll(_ chats: [Chat]) async -> [Chat] {
    await each(chats) { server, chat in
      guard let run = chat.resultID else { return }
      try await server.send(.resume(chat.id, runID: run))
      try await server.send(.resumeQueue(chat.id))
    }
  }

  private func each(_ chats: [Chat], _ work: @escaping @Sendable (any FoxServer, Chat) async throws -> Void) async -> [Chat] {
    var places = [(any FoxServer, Chat)]()
    var blocked = [Chat]()
    for chat in chats {
      guard chatWriteBlock(chat.id) == nil, let server = commandServer(for: chat.id) else {
        blocked.append(chat)
        continue
      }
      places.append((server, chat))
    }
    let failed = await withTaskGroup(of: String?.self) { group in
      for (server, chat) in places {
        group.addTask { do { try await work(server, chat); return nil } catch { return chat.id } }
      }
      var failed = Set<String>()
      for await id in group { if let id { failed.insert(id) } }
      return failed
    }
    return blocked + places.map { $0.1 }.filter { failed.contains($0.id) }
  }

  func askToStopEverything() {
    let chats = runningChats
    guard let window, !chats.isEmpty else { report(NativeStrings.text("No agent is running.")); return }
    let question = bulkQuestion(stop: true, chats)
    GeneralDialog.ask(s, title: question.title, message: question.names, symbol: "stop.fill", hue: .red,
      buttons: [("Cancel", .cancel), ("Stop", .danger)]) { [weak self] pressed in
      guard let self, pressed == 1 else { return }
      Task {
        let failed = await self.stopAll(chats)
        if !failed.isEmpty { self.report(said("Could not stop %1$@", failed.map(\.title).joined(separator: ", "))) }
      }
    }.present(on: window)
  }

  func askToContinueStopped() {
    let chats = continuableChats
    guard let window, !chats.isEmpty else { report(NativeStrings.text("You stopped no chat that can continue.")); return }
    let question = bulkQuestion(stop: false, chats)
    GeneralDialog.ask(s, title: question.title, message: question.names, symbol: "play.fill", hue: .blue,
      buttons: [("Cancel", .cancel), ("Continue", .primary)]) { [weak self] pressed in
      guard let self, pressed == 1 else { return }
      Task {
        let failed = await self.continueAll(chats)
        if !failed.isEmpty { self.report(said("Could not continue %1$@", failed.map(\.title).joined(separator: ", "))) }
      }
    }.present(on: window)
  }
}
