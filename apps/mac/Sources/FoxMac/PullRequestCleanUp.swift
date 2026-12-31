import AppKit
import FoxKit

struct GitCleanUp: Decodable, Sendable {
  let commit, upstream, kept: String?
  let folder: Bool
  var localFiles: LocalFiles?

  /// Ignored files that only the folder copy has. The revision names exactly this list.
  struct LocalFiles: Decodable, Sendable {
    let files: [String]
    let count: Int
    let revision: String

    @MainActor var words: String {
      var names = files.joined(separator: ", ")
      if count > files.count {
        names += " " + NativeStrings.text("and {n} more").replacing("{n}", with: (count - files.count).formatted())
      }
      return NativeStrings.text("Git ignores these and has no copy: {files}").replacing("{files}", with: names)
    }
  }

  /// Why something stayed. `nil` when everything is gone.
  @MainActor var words: String? {
    switch kept {
    case nil: nil
    case "uncommitted": NativeStrings.text("Kept the folder copy. It has changes that are not committed.")
    case "unmerged": NativeStrings.text("Kept the branch. It has commits that were not merged.")
    case "local": NativeStrings.text("Kept the folder copy. It has files that exist only there.")
    case "shared": NativeStrings.text("Kept the folder copy. Something else uses it.")
    default: NativeStrings.text("Settled the chat. The branch stays because it is open in a folder.")
    }
  }
  /// Work that nobody has yet keeps its chat too.
  var keepsChat: Bool { ["uncommitted", "unmerged", "shared", "local"].contains(kept) }
}

extension PullRequestView {
  /// The chats that worked on the branch of this request and are not settled.
  func chatsToSettle(_ detail: PullRequestDetail) -> [Chat] {
    guard let workspace = page.workspace else { return [] }
    let linked = Set(state.linked.map(\.id))
    return workspace.shell.chats.filter { chat in
      chat.branch == detail.headBranch && chat.parentID == nil && workspace.mayOperate(chat.id)
        && !SourceList.Filter.settled.includes(chat)
        && (linked.contains(chat.id) || chat.sidebarPullRequests?.contains { $0.url == detail.url } == true)
    }
  }

  /// `deleting` is the list of local files that the person saw and agreed to lose.
  func cleanUp(deleting: GitCleanUp.LocalFiles? = nil) {
    guard !busy, let detail = state.detail, let head = detail.headSha, let workspace = page.workspace,
      let settle = workspace.sidebarShelfRequest else { return }
    let chats = chatsToSettle(detail), folder = chats.lazy.compactMap(\.worktreePath).first
    guard !chats.isEmpty else { return }
    guard !chats.contains(where: { $0.status == .working }) else {
      state.note = NativeStrings.text("The chat is still working.")
      rebuild()
      return
    }
    busy = true
    state.note = nil
    rebuild()
    var input: [String: JSONValue] = ["cwd": .string(detail.workspaceRoot), "branch": .string(detail.headBranch),
      "baseBranch": .string(detail.baseBranch), "mergedHead": .string(head), "folder": folder.map(JSONValue.string) ?? .null,
      "chats": .array(chats.map { .string(ComputerID.local($0.id)) })]
    if let deleting { input["deleteLocalFiles"] = .string(deleting.revision) }
    run { [weak workspace, input] view in
      var undo = [@MainActor () async throws -> Void]()
      do {
        let done: GitCleanUp = try await view.host.page("git.cleanUp", input)
        if let commit = done.commit {
          let back: [String: JSONValue] = ["cwd": .string(detail.workspaceRoot), "branch": .string(detail.headBranch),
            "commit": .string(commit), "upstream": done.upstream.map(JSONValue.string) ?? .null]
          undo.append { [host = view.host] in try await host.write("git.undoCleanUp", back) }
        }
        if !done.keepsChat {
          for chat in chats {
            try await settle("thread.settle", chat.id, nil)
            undo.append { try await workspace?.undoSidebarSettle(chat) }
          }
        }
        view.state.cleaned = .init(text: done.words ?? NativeStrings.text("Cleaned up"), whole: done.kept == nil, undo: undo,
          localFiles: done.localFiles)
      } catch {
        view.state.note = pageMessage(error)
        if !undo.isEmpty { view.state.cleaned = .init(text: NativeStrings.text("Cleaned up in part."), whole: false, undo: undo) }
      }
      view.busy = false
      view.rebuild()
      if let cleaned = view.state.cleaned {
        let words = [cleaned.text, cleaned.localFiles?.words].compactMap(\.self).joined(separator: " ")
        NSAccessibility.post(element: view, notification: .announcementRequested, userInfo: [.announcement: words])
      }
    }
  }

  func undoCleanUp() {
    guard !busy, let cleaned = state.cleaned else { return }
    busy = true
    rebuild()
    run { view in
      var left = cleaned.undo
      do {
        while let next = left.first { try await next(); left.removeFirst() }
        view.state.cleaned = nil
      } catch {
        view.state.cleaned?.undo = left
        view.state.note = pageMessage(error)
      }
      view.busy = false
      view.rebuild()
    }
  }
}

struct PullRequestCleaned {
  let text: String
  let whole: Bool
  var undo: [@MainActor () async throws -> Void]
  var localFiles: GitCleanUp.LocalFiles?
}

/// One check of a request: its name and state on the left, what can be done about it at the right edge.
final class PullRequestCheckRow: Surface, Fitted {
  private let words: PageFlow, actions: PageFlow

  init(_ words: [NSView], actions: [NSView]) {
    self.words = PageFlow(words, gap: 8)
    self.actions = PageFlow(actions, gap: 4)
    super.init(frame: .zero)
    subviews = [self.words, self.actions]
  }
  required init?(coder: NSCoder) { fatalError() }

  private var side: CGFloat { actions.items.reduce(0) { $0 + ceil($1.intrinsicContentSize.width) + actions.gap } }
  func height(for width: CGFloat) -> CGFloat { max(28, words.height(for: max(60, width - side - 8))) }
  override func layout() {
    super.layout()
    let left = max(60, bounds.width - side - 8), tall = words.height(for: left)
    put(words, 0, tall < 28 ? floor((28 - tall) / 2) : 0, left, tall)
    put(actions, bounds.width - side, 0, side, 28)
  }
}
