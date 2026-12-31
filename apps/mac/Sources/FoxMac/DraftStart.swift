import AppKit
import FoxKit

/// A new chat before its folder is known. The message box takes its place after the choice.
@MainActor final class DraftStart: Surface {
  let create, open, choose, scratch: SoftButton
  private let picture: SoftPicture
  private let heading, line: NSTextField

  init(
    _ style: Style, create: @escaping () -> Void, open: @escaping () -> Void, choose: @escaping () -> Void, scratch: @escaping () -> Void
  ) {
    picture = .tile("hammer.fill", .blue, style: style)
    heading = style.softLabel(NativeStrings.text("What should we build?"), 22, .bold)
    line = style.softLabel("", 14, muted: true, wraps: true)
    self.choose = SoftButton(NativeStrings.text("Choose a project"), .primary, style: style, action: choose)
    self.create = SoftButton(NativeStrings.text("New project"), .primary, style: style, action: create)
    self.open = SoftButton(NativeStrings.text("Open a folder"), style: style, action: open)
    self.scratch = SoftButton(NativeStrings.text("Start without a project"), .plain, style: style, action: scratch)
    super.init(frame: .zero)
    for label in [heading, line] { label.alignment = .center }
    for button in [self.create, self.choose] { button.keyEquivalent = "" }
    for view in [picture, heading, line, self.choose, self.create, self.open, self.scratch] { addSubview(view) }
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(projects: Bool, scratch offered: Bool, drops: Bool, enabled: Bool) {
    choose.isHidden = !projects
    create.isHidden = projects
    open.isHidden = projects
    scratch.isHidden = !offered
    for button in [choose, create, open, scratch] { button.isEnabled = enabled }
    let words = switch (projects, drops) {
    case (true, true): "Choose a project, or drop a folder here."
    case (true, false): "Choose a project to start."
    case (false, true): "Make a new project or open a folder. You can also drop one here."
    case (false, false): "Make a new project or open a folder."
    }
    line.stringValue = NativeStrings.text(words)
  }

  /// Lays the group out for the room and returns its height.
  func arrange(width: CGFloat, room: CGFloat) -> CGFloat {
    let buttons = [choose, create, open].filter { !$0.isHidden }
    let sizes = buttons.map { min(width, $0.intrinsicContentSize.width) }
    let row = sizes.reduce(0, +) + CGFloat(buttons.count - 1) * 10
    let stacked = row > width
    let quiet: CGFloat = scratch.isHidden ? 0 : SoftButton.height + 6
    let capsules = (stacked ? CGFloat(buttons.count) * 38 - 8 : SoftButton.height) + quiet
    let lineHeight = ceil(line.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height)
    let words = 28 + 6 + lineHeight + 20 + capsules
    picture.isHidden = room < words + 72 + 14
    var y: CGFloat = 0
    if !picture.isHidden {
      put(picture, floor((width - 72) / 2), 0, 72, 72)
      y = 86
    }
    put(heading, 0, y, width, 28)
    put(line, 0, y + 34, width, lineHeight)
    y += 54 + lineHeight
    var x = floor((width - row) / 2)
    for (button, size) in zip(buttons, sizes) {
      put(button, stacked ? floor((width - size) / 2) : x, y, size, SoftButton.height)
      if stacked { y += 38 } else { x += size + 10 }
    }
    y = stacked ? y - 8 : y + SoftButton.height
    if quiet > 0 {
      let size = min(width, scratch.intrinsicContentSize.width)
      put(scratch, floor((width - size) / 2), y + 6, size, SoftButton.height)
    }
    return y + quiet
  }
}

extension Conversation {
  /// Text or files that are there already keep their box.
  var choosesDraftProject: Bool {
    guard let choices = draft.newChat else { return false }
    return isHero && choices.triage == nil && !canLaunchDraft
      && (choices.projectID == nil || workspace?.hasShell == true) && !draft.sending && !draft.pendingLaunch
      && draft.pendingMessage == nil && draft.text.isEmpty && draft.files.isEmpty && draft.failedUploads.isEmpty
  }

  private var isOnThisMac: Bool {
    guard let local = workspace?.localComputer else { return false }
    return local.id == ComputerID.computer(id)
  }

  func openDraftFolder() {
    guard let workspace else { return }
    if isOnThisMac, server is RemoteServer {
      workspace.chooseMacFolder { [weak self, weak workspace] path in
        guard let self, let workspace else { return }
        Task { await workspace.registerDraftFolder(path, for: self) }
      }
    } else { workspace.chooseDraftFolder(self) }
  }

  func refreshDraftStart() {
    let choosing = choosesDraftProject
    let chosen = composer.isHidden && !choosing && !isLeftCopy
    composer.isHidden = choosing || isLeftCopy
    draftStart.isHidden = !choosing
    if choosing {
      for view in [heroHeading, heroProject, scratchLink, checkout, branch, permission, draftFolder,
        draftMachineButton, draftRepositoryButton, draftRepositoryBaseLabel, checkoutExplanation] as [NSView] {
        view.isHidden = true
      }
      draftStart.show(projects: hasPickableDraftProject, scratch: place.scratchRoot != nil,
        drops: isOnThisMac, enabled: online)
    }
    if chosen {
      needsLayout = true
      Motion.fadeIn(composer)
      let current = window?.firstResponder as? NSView
      if workspace?.focused === self, current.map({ $0.isDescendant(of: draftStart) }) ?? true {
        window?.makeFirstResponder(editor)
      }
    }
  }
}
