import Foundation
import FoxKit

extension Workspace {
  /// Opens a folder as a project, or the project that already has it.
  func addFolder(_ folder: URL) {
    let folder = folder.standardizedFileURL
    openFolder(folder.path, named: folder.lastPathComponent, on: nil)
  }

  func openFolder(_ path: String, named name: String, on computer: String?, createRoot: Bool? = nil,
    using captured: (any FoxServer)? = nil) {
    let target = ComputerID.any(computer)
    guard facts(for: target).connected, let server = captured ?? commandServer(for: target) else { return }
    runSidebarRequest { [self] in
      openAddedProject(try await addProject(at: path, named: name, on: computer, createRoot: createRoot, server: server))
    }
  }
}
