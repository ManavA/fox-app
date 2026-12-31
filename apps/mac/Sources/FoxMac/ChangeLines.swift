import AppKit
import FoxKit

extension Conversation {
  /// The same files as the Changes button counts. A server without that answer gives the open changes.
  var shownChangeLines: (Int, Int)? {
    if server is RemoteServer { return workspace?.changeLines[id].map { ($0.added, $0.removed) } }
    guard let tree = checkoutStatus?.workingTree, tree.filesOmitted != true else { return nil }
    return (tree.files.reduce(0) { $0 + $1.insertions }, tree.files.reduce(0) { $0 + $1.deletions })
  }

  /// The count belongs to the folder or branch, not to the chat. A word beside it says so.
  func layoutChangeScope(right: CGFloat) {
    let onBranch = checkoutStatus?.isDefaultRef == false
    changeScope.stringValue = NativeStrings.text(onBranch ? "on this branch" : "in this folder")
    let hint = NativeStrings.text(onBranch
      ? "All changes of this branch, also from before this chat. New files count with all their lines."
      : "All changes in this folder, also from before this chat. New files count with all their lines.")
    for part in [changeInsertions, changeDeletions, changeScope, changesLink] as [NSView] { part.toolTip = hint }
    if changeScope.superview !== changeDeletions.superview { changeDeletions.superview?.addSubview(changeScope) }
    let x = changeDeletions.frame.maxX + 2, width = ceil(changeScope.intrinsicContentSize.width) + 4
    changeScope.isHidden = changeDeletions.isHidden || x + width > right
    put(changeScope, x, changeDeletions.frame.minY, width, 18)
  }
}
