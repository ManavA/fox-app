import Darwin
import Foundation
import FoxKit

@main struct Probe {
  static func main() async {
    let start = ContinuousClock.now
    let env = ProcessInfo.processInfo.environment
    let model = FoxModel(instanceId: "devReplay", model: "multi-turn")
    do {
      let server: RemoteServer
      if let link = env["FOX_PAIRING_LINK"].flatMap(URL.init(string:)) {
        server = try RemoteServer(pairingLink: link, model: model)
      } else if let base = env["FOX_SERVER_URL"].flatMap(URL.init(string:)),
        let token = env["FOX_BEARER_TOKEN"]
      {
        server = try RemoteServer(base: base, credential: .bearer(token), model: model)
      } else {
        print("Set FOX_PAIRING_LINK or FOX_SERVER_URL and FOX_BEARER_TOKEN.")
        exit(2)
      }
      let state = try await withThrowingTaskGroup(of: ShellState.self) { group in
        group.addTask {
          var it = server.shell().makeAsyncIterator()
          guard let shell = try await it.next() else { throw FoxClientError.disconnected }
          return shell
        }
        group.addTask {
          try await Task.sleep(for: .seconds(20))
          throw FoxClientError.disconnected
        }
        defer { group.cancelAll() }
        return try await group.next()!
      }
      let elapsed = start.duration(to: .now).components
      let ms = Double(elapsed.seconds) * 1000 + Double(elapsed.attoseconds) / 1e15
      var usage = rusage()
      getrusage(RUSAGE_SELF, &usage)
      print(
        String(
          format: "First shell %.2f ms, peak RSS %.2f MiB", ms, Double(usage.ru_maxrss) / 1_048_576)
      )
      print(
        "\(state.projects.count) projects, \(state.chats.count) chats, \(state.groups.count) groups"
      )
      for project in state.projects {
        print(project.name.debugDescription)
        for chat in state.chats where chat.projectID == project.id {
          print("  [\(chat.status.rawValue)] \(chat.title.debugDescription)")
        }
      }
    } catch {
      print("Connection failed", error as? FoxClientError ?? .invalidFrame)
      exit(1)
    }
  }
}
