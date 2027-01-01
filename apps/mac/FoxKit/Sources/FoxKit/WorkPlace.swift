import Foundation

/// The one question behind two settings: where a new chat works.
package enum WorkPlace: String, CaseIterable, Sendable {
  case folder, copyWhenTaken, copy

  package static let own = "secondChatOwnCopy"

  package init(mode: String?, ownCopy: JSONValue?) {
    self = mode == "worktree" ? .copy : ownCopy == .bool(true) ? .copyWhenTaken : .folder
  }

  package var mode: String { self == .copy ? "worktree" : "local" }
  /// A chat that always gets its copy says nothing about the second one.
  package var fields: [String: JSONValue] { self == .copy ? [:] : [Self.own: .bool(self == .copyWhenTaken)] }
}
