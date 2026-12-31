import Foundation
import FoxKit

enum KeyboardShortcutDefaults {
  static let catalog = """
    commandPalette.toggle|Command Palette: Toggle
    editor.openFavorite|Editor: Open Favorite
    filePicker.toggle|File Picker: Toggle
    navigation.back|Navigation: Back
    navigation.forward|Navigation: Forward
    projectSearch.toggle|Project Search: Toggle
    rightPanel.close|Right Panel: Close
    rightPanel.new|Right Panel: New
    rightPanel.toggle|Right Panel: Toggle
    rightPanel.toggleMaximized|Right Panel: Toggle Maximized
    sidebar.toggle|Sidebar: Toggle
    chat.checkAndSearch|Check & search
    chat.citeSelection|Chat: Cite Selection
    chat.cycleDetail|Chat: Change Detail
    chat.find|Chat: Find
    chat.new|Chat: New
    chat.newLocal|Chat: New Local
    chat.newWithoutProject|Chat: New Without Project
    pullRequest.copyNumber|Pull Request: Copy Number
    thread.copyReference|Copy Link: Right Panel or Chat
    thread.editQueuedMessage|Queue: Edit Last Queued Message
    thread.jump.1|Chat: Jump: 1
    thread.jump.2|Chat: Jump: 2
    thread.jump.3|Chat: Jump: 3
    thread.jump.4|Chat: Jump: 4
    thread.jump.5|Chat: Jump: 5
    thread.jump.6|Chat: Jump: 6
    thread.jump.7|Chat: Jump: 7
    thread.jump.8|Chat: Jump: 8
    thread.jump.9|Chat: Jump: 9
    thread.next|Chat: Next
    thread.nextTurn|Chat: Next Turn
    thread.pin|Chat: Pin
    thread.popout|Chat: Pop Out into Window
    thread.previous|Chat: Previous
    thread.previousTurn|Chat: Previous Turn
    thread.recent.next|Recent Chats: Next
    thread.recent.previous|Recent Chats: Previous
    thread.regenerateTitle|Chat: Regenerate Title
    thread.saveAsSkill|Chat: Save as Skill
    thread.settle|Chat: Settle
    thread.steerQueuedMessage|Queue: Send First Queued Message
    thread.stop|Chat: Stop
    thread.toggleRead|Chat: Toggle Read/Unread
    thread.undo|Chat: Undo
    composer.branch|Composer: Branch
    composer.cycleHost|Composer: Cycle Host
    composer.decreaseEffort|Composer: Decrease Effort
    composer.dictation|Composer: Start or Finish Dictation
    composer.effort|Composer: Effort
    composer.host|Composer: Host
    composer.increaseEffort|Composer: Increase Effort
    composer.mode|Composer: Mode
    composer.previousWorktree|Composer: Previous Worktree
    composer.sendAlternate|Composer: Opposite Queue or Steer Action
    composer.sendAndNewThread|Composer: Send and Start New Chat
    composer.sendAndNextThread|Composer: Send and Go to Next Chat
    composer.sendBackground|Composer: Start in Background
    composer.stash|Composer: Stash
    composer.workspace|Composer: Workspace
    modelPicker.jump.1|Model Picker: Jump: 1
    modelPicker.jump.2|Model Picker: Jump: 2
    modelPicker.jump.3|Model Picker: Jump: 3
    modelPicker.jump.4|Model Picker: Jump: 4
    modelPicker.jump.5|Model Picker: Jump: 5
    modelPicker.jump.6|Model Picker: Jump: 6
    modelPicker.jump.7|Model Picker: Jump: 7
    modelPicker.jump.8|Model Picker: Jump: 8
    modelPicker.jump.9|Model Picker: Jump: 9
    modelPicker.nextProvider|Model Picker: Next Provider
    modelPicker.previousProvider|Model Picker: Previous Provider
    modelPicker.toggle|Model Picker: Toggle
    terminal.balancePanes|Make panes equal
    terminal.clear|Terminal: Clear screen and history
    terminal.close|Terminal: Close
    terminal.find|Terminal: Find
    terminal.focusDown|Focus pane down
    terminal.focusLeft|Focus pane left
    terminal.focusRight|Focus pane right
    terminal.focusUp|Focus pane up
    terminal.movePaneToTab|Move pane to new tab
    terminal.new|Terminal: New
    terminal.next|Terminal: Next
    terminal.nextCommand|Terminal: Next command
    terminal.previous|Terminal: Previous
    terminal.previousCommand|Terminal: Previous command
    terminal.rename|Terminal: Rename
    terminal.scrollToBottom|Terminal: Jump to latest
    terminal.selectAll|Terminal: Select all
    terminal.split|Terminal: Split right
    terminal.splitVertical|Terminal: Split down
    terminal.swapPane|Swap with next pane
    terminal.toggle|Terminal: Toggle
    terminal.writeMessage|Terminal: Write message
    terminal.zoom|Terminal: Full-size pane on or off
    diff.toggle|Diff: Toggle
    preview.find|Preview: Find on Page
    preview.focusUrl|Preview: Focus URL
    preview.refresh|Preview: Refresh
    preview.resetZoom|Preview: Reset Zoom
    preview.toggle|Preview: Toggle
    preview.zoomIn|Preview: Zoom In
    preview.zoomOut|Preview: Zoom Out
    appearance.cycle|Appearance: Cycle
    theme.select|Theme: Select
    themeEditor.toggle|Theme Editor: Toggle
    agent.nextNeedsYou|Agent: Next That Needs You
    agent.peekNextNeedsYou|Agent: Peek at Next That Needs You
    threadPanel.toggle|Chat Panel: Toggle
    usage.open|Usage: Toggle
    usage.cost|Usage: Cost
    usage.tokens|Usage: Tokens
    usage.limits|Usage: Limits
    usage.period.day|Usage: Period: Past 24h
    usage.period.week|Usage: Period: 7 days
    usage.period.month|Usage: Period: 30 days
    usage.period.quarter|Usage: Period: 90 days
    view.reopenClosed|Reopen Closed Tab
    workspace.closeOtherTabs|Close other tabs
    workspace.closeTab|Close tab
    workspace.closeUnusedTabs|Close unused tabs
    workspace.focusNext|Focus Next Workspace Area
    workspace.focusPrevious|Focus Previous Workspace Area
    workspace.markTabUnread|Mark as unread
    workspace.muteTab|Mute tab
    workspace.renameTab|Rename tab
    workspace.split|Split workspace
    """.split(separator: "\n").map { line in
      let parts = line.split(separator: "|", maxSplits: 1)
      return (command: String(parts[0]), label: String(parts[1]))
    }

  static let labels = Dictionary(uniqueKeysWithValues: catalog.map { ($0.command, $0.label) })
  static let variables = ["terminalFocus", "terminalOpen", "previewOpen", "composerEmpty", "isWeb", "isDesktop", "true", "false", "composerFocus", "draftThreadRoute", "editableFocus", "isMac", "modelPickerOpen", "previewFocus", "rightPanelOpen", "turnRunning", "usagePageOpen"]

  static let rules: [SettingsKeybindings.Rule] = {
    let contents = #"""
    [
    {"command":"sidebar.toggle","shortcut":{"key":"b","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true}},
    {"command":"workspace.focusNext","shortcut":{"key":"f6","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":false}},
    {"command":"workspace.split","shortcut":{"key":"\\","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true}},
    {"command":"workspace.focusPrevious","shortcut":{"key":"f6","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":false}},
    {"command":"workspace.focusNext","shortcut":{"key":"f6","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true}},
    {"command":"workspace.focusPrevious","shortcut":{"key":"f6","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true}},
    {"command":"navigation.back","shortcut":{"key":"[","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"navigation.forward","shortcut":{"key":"]","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"terminal.toggle","shortcut":{"key":"j","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true}},
    {"command":"rightPanel.toggle","shortcut":{"key":"b","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":true,"modKey":true}},
    {"command":"rightPanel.toggleMaximized","shortcut":{"key":"e","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":true,"modKey":true}},
    {"command":"threadPanel.toggle","shortcut":{"key":"b","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"rightPanel.new","shortcut":{"key":"t","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"rightPanelOpen"},"right":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}}},
    {"command":"terminal.split","shortcut":{"key":"d","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"terminalFocus"}},
    {"command":"terminal.splitVertical","shortcut":{"key":"d","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"terminalFocus"}},
    {"command":"composer.dictation","shortcut":{"key":"d","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"terminal.new","shortcut":{"key":"n","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"terminalFocus"}},
    {"command":"terminal.close","shortcut":{"key":"w","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"terminalFocus"}},
    {"command":"terminal.zoom","shortcut":{"key":"enter","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"terminalFocus"}},
    {"command":"terminal.previous","shortcut":{"key":"[","metaKey":false,"ctrlKey":true,"shiftKey":false,"altKey":true,"modKey":false},"whenAst":{"type":"and","left":{"type":"identifier","name":"terminalFocus"},"right":{"type":"not","node":{"type":"identifier","name":"isMac"}}}},
    {"command":"terminal.next","shortcut":{"key":"]","metaKey":false,"ctrlKey":true,"shiftKey":false,"altKey":true,"modKey":false},"whenAst":{"type":"and","left":{"type":"identifier","name":"terminalFocus"},"right":{"type":"not","node":{"type":"identifier","name":"isMac"}}}},
    {"command":"terminal.previousCommand","shortcut":{"key":"arrowup","metaKey":false,"ctrlKey":true,"shiftKey":true,"altKey":false,"modKey":false},"whenAst":{"type":"and","left":{"type":"identifier","name":"terminalFocus"},"right":{"type":"not","node":{"type":"identifier","name":"isMac"}}}},
    {"command":"terminal.nextCommand","shortcut":{"key":"arrowdown","metaKey":false,"ctrlKey":true,"shiftKey":true,"altKey":false,"modKey":false},"whenAst":{"type":"and","left":{"type":"identifier","name":"terminalFocus"},"right":{"type":"not","node":{"type":"identifier","name":"isMac"}}}},
    {"command":"terminal.previousCommand","shortcut":{"key":"arrowup","metaKey":true,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":false},"whenAst":{"type":"and","left":{"type":"identifier","name":"terminalFocus"},"right":{"type":"identifier","name":"isMac"}}},
    {"command":"terminal.nextCommand","shortcut":{"key":"arrowdown","metaKey":true,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":false},"whenAst":{"type":"and","left":{"type":"identifier","name":"terminalFocus"},"right":{"type":"identifier","name":"isMac"}}},
    {"command":"rightPanel.close","shortcut":{"key":"w","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"view.reopenClosed","shortcut":{"key":"t","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true}},
    {"command":"diff.toggle","shortcut":{"key":"d","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"preview.toggle","shortcut":{"key":"j","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true}},
    {"command":"preview.refresh","shortcut":{"key":"r","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"previewFocus"}},
    {"command":"preview.focusUrl","shortcut":{"key":"l","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"previewFocus"}},
    {"command":"preview.zoomIn","shortcut":{"key":"=","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"previewFocus"}},
    {"command":"preview.zoomIn","shortcut":{"key":"+","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"previewFocus"}},
    {"command":"preview.zoomOut","shortcut":{"key":"-","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"previewFocus"}},
    {"command":"preview.resetZoom","shortcut":{"key":"0","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"previewFocus"}},
    {"command":"preview.find","shortcut":{"key":"f","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"previewFocus"}},
    {"command":"commandPalette.toggle","shortcut":{"key":"p","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"terminalFocus"}},
    {"command":"commandPalette.toggle","shortcut":{"key":"k","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"filePicker.toggle","shortcut":{"key":"p","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"projectSearch.toggle","shortcut":{"key":"f","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"usage.open","shortcut":{"key":"u","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"theme.select","shortcut":{"key":"a","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":true,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"appearance.cycle","shortcut":{"key":"a","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":true,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"themeEditor.toggle","shortcut":{"key":"t","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":true,"modKey":true}},
    {"command":"composer.stash","shortcut":{"key":"s","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"thread.stop","shortcut":{"key":"escape","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":false},"whenAst":{"type":"and","left":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}},"right":{"type":"not","node":{"type":"identifier","name":"previewFocus"}}},"right":{"type":"or","left":{"type":"not","node":{"type":"identifier","name":"editableFocus"}},"right":{"type":"and","left":{"type":"identifier","name":"composerFocus"},"right":{"type":"identifier","name":"composerEmpty"}}}}},
    {"command":"thread.steerQueuedMessage","shortcut":{"key":"enter","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"thread.editQueuedMessage","shortcut":{"key":"arrowup","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":true,"modKey":false},"whenAst":{"type":"identifier","name":"composerFocus"}},
    {"command":"composer.sendAlternate","shortcut":{"key":"enter","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"composerFocus"},"right":{"type":"identifier","name":"turnRunning"}}},
    {"command":"composer.sendBackground","shortcut":{"key":"enter","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"composerFocus"},"right":{"type":"identifier","name":"draftThreadRoute"}}},
    {"command":"composer.sendBackground","shortcut":{"key":"enter","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":true,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"composerFocus"},"right":{"type":"identifier","name":"draftThreadRoute"}}},
    {"command":"composer.sendAndNewThread","shortcut":{"key":"enter","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":true,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"composerFocus"},"right":{"type":"not","node":{"type":"identifier","name":"draftThreadRoute"}}}},
    {"command":"composer.sendAndNextThread","shortcut":{"key":"enter","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"and","left":{"type":"identifier","name":"composerFocus"},"right":{"type":"not","node":{"type":"identifier","name":"draftThreadRoute"}}},"right":{"type":"not","node":{"type":"identifier","name":"turnRunning"}}}},
    {"command":"thread.steerQueuedMessage","shortcut":{"key":"enter","metaKey":false,"ctrlKey":true,"shiftKey":false,"altKey":false,"modKey":false},"whenAst":{"type":"and","left":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}},"right":{"type":"or","left":{"type":"not","node":{"type":"identifier","name":"editableFocus"}},"right":{"type":"identifier","name":"composerFocus"}}},"right":{"type":"or","left":{"type":"or","left":{"type":"identifier","name":"isMac"},"right":{"type":"not","node":{"type":"identifier","name":"composerFocus"}}},"right":{"type":"identifier","name":"composerEmpty"}}}},
    {"command":"chat.new","shortcut":{"key":"n","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"chat.new","shortcut":{"key":"o","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"chat.newLocal","shortcut":{"key":"n","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"chat.newWithoutProject","shortcut":{"key":"n","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":true,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"chat.find","shortcut":{"key":"f","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}},"right":{"type":"not","node":{"type":"identifier","name":"previewFocus"}}}},
    {"command":"chat.cycleDetail","shortcut":{"key":"o","metaKey":false,"ctrlKey":true,"shiftKey":false,"altKey":false,"modKey":false},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}},"right":{"type":"identifier","name":"isMac"}}},
    {"command":"chat.cycleDetail","shortcut":{"key":"o","metaKey":false,"ctrlKey":true,"shiftKey":false,"altKey":true,"modKey":false},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}},"right":{"type":"not","node":{"type":"identifier","name":"isMac"}}}},
    {"command":"modelPicker.toggle","shortcut":{"key":"m","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"composer.host","shortcut":{"key":"h","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"composer.effort","shortcut":{"key":"e","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"composer.decreaseEffort","shortcut":{"key":",","metaKey":false,"ctrlKey":true,"shiftKey":true,"altKey":false,"modKey":false},"whenAst":{"type":"and","left":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}},"right":{"type":"not","node":{"type":"identifier","name":"previewFocus"}}},"right":{"type":"or","left":{"type":"not","node":{"type":"identifier","name":"editableFocus"}},"right":{"type":"identifier","name":"composerFocus"}}}},
    {"command":"composer.increaseEffort","shortcut":{"key":".","metaKey":false,"ctrlKey":true,"shiftKey":true,"altKey":false,"modKey":false},"whenAst":{"type":"and","left":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}},"right":{"type":"not","node":{"type":"identifier","name":"previewFocus"}}},"right":{"type":"or","left":{"type":"not","node":{"type":"identifier","name":"editableFocus"}},"right":{"type":"identifier","name":"composerFocus"}}}},
    {"command":"composer.mode","shortcut":{"key":"a","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"composer.workspace","shortcut":{"key":"x","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"composer.branch","shortcut":{"key":"g","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"composer.previousWorktree","shortcut":{"key":"l","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"pullRequest.copyNumber","shortcut":{"key":"k","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"modelPicker.previousProvider","shortcut":{"key":"arrowup","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"modelPickerOpen"}},
    {"command":"modelPicker.nextProvider","shortcut":{"key":"arrowdown","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"modelPickerOpen"}},
    {"command":"editor.openFavorite","shortcut":{"key":"o","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true}},
    {"command":"thread.previous","shortcut":{"key":"[","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true}},
    {"command":"thread.next","shortcut":{"key":"]","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true}},
    {"command":"agent.nextNeedsYou","shortcut":{"key":";","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true}},
    {"command":"agent.peekNextNeedsYou","shortcut":{"key":";","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true}},
    {"command":"terminal.previous","shortcut":{"key":"[","metaKey":true,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":false},"whenAst":{"type":"and","left":{"type":"identifier","name":"terminalFocus"},"right":{"type":"identifier","name":"isMac"}}},
    {"command":"terminal.next","shortcut":{"key":"]","metaKey":true,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":false},"whenAst":{"type":"and","left":{"type":"identifier","name":"terminalFocus"},"right":{"type":"identifier","name":"isMac"}}},
    {"command":"thread.next","shortcut":{"key":"tab","metaKey":false,"ctrlKey":true,"shiftKey":false,"altKey":false,"modKey":false},"whenAst":{"type":"identifier","name":"isDesktop"}},
    {"command":"thread.previous","shortcut":{"key":"tab","metaKey":false,"ctrlKey":true,"shiftKey":true,"altKey":false,"modKey":false},"whenAst":{"type":"identifier","name":"isDesktop"}},
    {"command":"thread.copyReference","shortcut":{"key":"c","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"thread.settle","shortcut":{"key":"s","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"thread.pin","shortcut":{"key":"p","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}},
    {"command":"thread.undo","shortcut":{"key":"z","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}},"right":{"type":"not","node":{"type":"identifier","name":"editableFocus"}}}},
    {"command":"thread.jump.1","shortcut":{"key":"1","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"modelPickerOpen"}},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"thread.jump.2","shortcut":{"key":"2","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"modelPickerOpen"}},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"thread.jump.3","shortcut":{"key":"3","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"modelPickerOpen"}},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"thread.jump.4","shortcut":{"key":"4","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"modelPickerOpen"}},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"thread.jump.5","shortcut":{"key":"5","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"modelPickerOpen"}},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"thread.jump.6","shortcut":{"key":"6","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"modelPickerOpen"}},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"thread.jump.7","shortcut":{"key":"7","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"modelPickerOpen"}},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"thread.jump.8","shortcut":{"key":"8","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"modelPickerOpen"}},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"thread.jump.9","shortcut":{"key":"9","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"not","node":{"type":"identifier","name":"modelPickerOpen"}},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"modelPicker.jump.1","shortcut":{"key":"1","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"modelPickerOpen"},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"modelPicker.jump.2","shortcut":{"key":"2","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"modelPickerOpen"},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"modelPicker.jump.3","shortcut":{"key":"3","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"modelPickerOpen"},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"modelPicker.jump.4","shortcut":{"key":"4","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"modelPickerOpen"},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"modelPicker.jump.5","shortcut":{"key":"5","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"modelPickerOpen"},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"modelPicker.jump.6","shortcut":{"key":"6","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"modelPickerOpen"},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"modelPicker.jump.7","shortcut":{"key":"7","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"modelPickerOpen"},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"modelPicker.jump.8","shortcut":{"key":"8","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"modelPickerOpen"},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"modelPicker.jump.9","shortcut":{"key":"9","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"modelPickerOpen"},"right":{"type":"identifier","name":"isDesktop"}}},
    {"command":"usage.cost","shortcut":{"key":"c","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":false},"whenAst":{"type":"identifier","name":"usagePageOpen"}},
    {"command":"usage.tokens","shortcut":{"key":"t","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":false},"whenAst":{"type":"identifier","name":"usagePageOpen"}},
    {"command":"usage.limits","shortcut":{"key":"l","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":false,"modKey":false},"whenAst":{"type":"identifier","name":"usagePageOpen"}},
    {"command":"usage.period.day","shortcut":{"key":"1","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"usagePageOpen"}},
    {"command":"usage.period.week","shortcut":{"key":"2","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"identifier","name":"usagePageOpen"}},
    {"command":"usage.period.month","shortcut":{"key":"3","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"usagePageOpen"},"right":{"type":"not","node":{"type":"identifier","name":"isMac"}}}},
    {"command":"usage.period.quarter","shortcut":{"key":"4","metaKey":false,"ctrlKey":false,"shiftKey":true,"altKey":false,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"usagePageOpen"},"right":{"type":"not","node":{"type":"identifier","name":"isMac"}}}},
    {"command":"usage.period.month","shortcut":{"key":"3","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":true,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"usagePageOpen"},"right":{"type":"identifier","name":"isMac"}}},
    {"command":"usage.period.quarter","shortcut":{"key":"4","metaKey":false,"ctrlKey":false,"shiftKey":false,"altKey":true,"modKey":true},"whenAst":{"type":"and","left":{"type":"identifier","name":"usagePageOpen"},"right":{"type":"identifier","name":"isMac"}}}
    ]
    """#
    return try! JSONDecoder().decode([SettingsKeybindings.Rule].self, from: Data(contents.utf8))
  }()
}
