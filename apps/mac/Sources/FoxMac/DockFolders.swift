import Foundation
import FoxKit

extension Workspace {
  /// Opens a folder as a project, or the project that already has it.
  func addFolder(_ folder: URL) {
    let folder = folder.standardizedFileURL
    if let existing = ownShell.projects.first(where: { $0.path == folder.path }) {
      openAddedProject(existing.id)
      return
    }
    let id = UUID().uuidString
    dispatch(.newProject(id: id, title: folder.lastPathComponent, path: folder.path)) { [weak self] in
      self?.openAddedProject(id)
    }
  }
}
