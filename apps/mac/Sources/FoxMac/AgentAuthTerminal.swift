#if !FOX_STORE
  import AppKit
  import FoxKit
  import FoxTerm
  import SwiftUI

  struct AgentAuthTerminal: NSViewRepresentable {
    let model: AgentSetupModel
    let interaction: AgentSignIn.Interaction

    @MainActor final class Coordinator {
      fileprivate var session: AuthTerminalSession?
      var end: Int?
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> TerminalView {
      let view = TerminalView(frame: .zero)
      view.asksPaste { [weak view] in view?.window?.dialogStyle ?? Style(Preferences()) }
      if let server = model.server, let row = model.focused, let flow = model.auth?.flowId {
        let session = AuthTerminalSession(
          server: server, agent: row.id, flow: flow, id: interaction.id)
        context.coordinator.session = session
        view.connect(session)
      }
      return view
    }

    func updateNSView(_ view: TerminalView, context: Context) {
      guard let session = context.coordinator.session else { return }
      let text = interaction.output ?? ""
      let units = Array(text.utf16)
      let start = interaction.outputOffset ?? 0
      let end = start + units.count
      if let previous = context.coordinator.end, previous >= start && previous <= end {
        if end > previous {
          session.output.yield(
            .output(Data(String(decoding: units.dropFirst(previous - start), as: UTF16.self).utf8)))
        }
      } else {
        session.output.yield(.snapshot(Data(text.utf8)))
      }
      context.coordinator.end = end
    }

    static func dismantleNSView(_ view: TerminalView, coordinator: Coordinator) {
      view.disconnect()
      coordinator.session?.output.finish()
    }

  }

  private struct AuthTerminalSession: TerminalSession {
    let server: RemoteServer
    let agent, flow, id: String
    private let pipe = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
    var output: AsyncThrowingStream<TerminalEvent, Error>.Continuation { pipe.continuation }

    func events() -> AsyncThrowingStream<TerminalEvent, Error> { pipe.stream }

    func write(_ bytes: Data) async throws {
      for start in stride(from: 0, to: bytes.count, by: 4096) {
        try await respond(.terminal(Data(bytes.dropFirst(start).prefix(4096))))
      }
    }

    func resize(_ size: TerminalSize) async throws { try await respond(.terminalSize(size)) }

    private func respond(_ reply: AgentSignInReply) async throws {
      try await server.respondToAgentSignIn(agent, flow: flow, interaction: id, reply: reply)
    }
  }
#endif
