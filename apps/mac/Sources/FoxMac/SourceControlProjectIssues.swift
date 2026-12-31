import FoxKit

extension Workspace {
  /// The Issues page with only the project of the open chat.
  func openSourceProjectIssues() {
    guard let project = contextChat?.projectID ?? focused?.draft.newChat?.projectID,
      pageProjects(self).contains(where: { $0.id == project }) else {
      report("Connect and open a project first.")
      return
    }
    if pageKind != .issues { openPage(.issues) }
    guard let page = page as? IssuesPage else { return }
    let hidden = pageProjects(self).map(\.id).filter { $0 != project }
    page.change { $0.hideProjects = hidden.isEmpty ? nil : hidden }
  }
}
