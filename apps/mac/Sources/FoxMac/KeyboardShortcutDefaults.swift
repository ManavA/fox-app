import Foundation
import FoxKit

enum KeyboardShortcutDefaults {
  static let catalog = """
    commandPalette.toggle|Search
    editor.openFavorite|Open in editor
    filePicker.toggle|Find a file
    navigation.back|Back
    navigation.forward|Forward
    projectSearch.toggle|Search in project
    rightPanel.close|Close panel
    rightPanel.new|New panel
    rightPanel.toggle|Show or hide panel
    rightPanel.toggleMaximized|Make panel large or small
    sidebar.toggle|Show or hide side list
    chat.checkAndSearch|Check and search code
    chat.citeSelection|Quote the selected text
    chat.cycleDetail|Show more or less text in the chat
    chat.find|Find in chat
    chat.new|New chat
    chat.newLocal|New chat in the project folder
    chat.newWithoutProject|New chat without a project
    pullRequest.copyNumber|Copy pull request number
    thread.copyReference|Copy link to panel or chat
    thread.editQueuedMessage|Edit the last waiting message
    thread.jump.1|Go to chat 1
    thread.jump.2|Go to chat 2
    thread.jump.3|Go to chat 3
    thread.jump.4|Go to chat 4
    thread.jump.5|Go to chat 5
    thread.jump.6|Go to chat 6
    thread.jump.7|Go to chat 7
    thread.jump.8|Go to chat 8
    thread.jump.9|Go to chat 9
    thread.next|Next chat
    thread.nextTurn|Next message
    thread.pin|Pin chat
    thread.popout|Open chat in its own window
    thread.previous|Previous chat
    thread.previousTurn|Previous message
    thread.recent.next|Next recent chat
    thread.recent.previous|Previous recent chat
    thread.regenerateTitle|Write a new chat title
    thread.saveAsSkill|Save chat as a skill
    thread.settle|Mark chat done
    thread.steerQueuedMessage|Send the first waiting message now
    thread.stop|Stop the agent
    thread.toggleRead|Mark chat read or unread
    thread.undo|Undo in chat
    composer.branch|Choose branch
    composer.cycleHost|Next computer for this message
    composer.decreaseEffort|Think less
    composer.dictation|Start or finish dictation
    composer.effort|Choose thinking
    composer.host|Choose computer
    composer.increaseEffort|Think more
    composer.mode|Permissions
    composer.previousWorktree|Use the previous folder copy
    composer.sendAlternate|Send the other way
    composer.sendAndNewThread|Send and start a new chat
    composer.sendAndNextThread|Send and go to the next chat
    composer.sendBackground|Send and stay in this chat
    composer.stash|Put the draft aside
    composer.workspace|Choose folder
    modelPicker.jump.1|Choose model 1
    modelPicker.jump.2|Choose model 2
    modelPicker.jump.3|Choose model 3
    modelPicker.jump.4|Choose model 4
    modelPicker.jump.5|Choose model 5
    modelPicker.jump.6|Choose model 6
    modelPicker.jump.7|Choose model 7
    modelPicker.jump.8|Choose model 8
    modelPicker.jump.9|Choose model 9
    modelPicker.nextProvider|Next provider in the model list
    modelPicker.previousProvider|Previous provider in the model list
    modelPicker.toggle|Choose model
    terminal.balancePanes|Make terminals equal in size
    terminal.clear|Clear terminal
    terminal.close|Close terminal
    terminal.find|Find in terminal
    terminal.focusDown|Go to the terminal below
    terminal.focusLeft|Go to the terminal on the left
    terminal.focusRight|Go to the terminal on the right
    terminal.focusUp|Go to the terminal above
    terminal.movePaneToTab|Move terminal to a new tab
    terminal.new|New terminal
    terminal.next|Next terminal
    terminal.nextCommand|Next command in terminal
    terminal.previous|Previous terminal
    terminal.previousCommand|Previous command in terminal
    terminal.rename|Rename terminal
    terminal.scrollToBottom|Go to the end of the terminal
    terminal.selectAll|Select all in terminal
    terminal.split|Split terminal to the right
    terminal.splitVertical|Split terminal downwards
    terminal.swapPane|Swap with the next terminal
    terminal.toggle|Show or hide terminal
    terminal.writeMessage|Write a message in the terminal
    terminal.zoom|Make terminal large or small
    diff.toggle|Show or hide changes
    preview.find|Find on page
    preview.focusUrl|Go to the address field
    preview.refresh|Reload page
    preview.resetZoom|Page at normal size
    preview.toggle|Show or hide browser
    preview.zoomIn|Make page larger
    preview.zoomOut|Make page smaller
    appearance.cycle|Switch between light and dark
    theme.select|Choose theme
    themeEditor.toggle|Show or hide theme editor
    agent.nextNeedsYou|Next agent that needs you
    agent.peekNextNeedsYou|Look at the next agent that needs you
    threadPanel.toggle|Show or hide chat panel
    usage.open|Show or hide usage
    usage.cost|Usage by cost
    usage.tokens|Usage by tokens
    usage.limits|Usage limits
    usage.period.day|Usage in the past 24 hours
    usage.period.week|Usage in 7 days
    usage.period.month|Usage in 30 days
    usage.period.quarter|Usage in 90 days
    view.reopenClosed|Open the closed tab again
    workspace.closeOtherTabs|Close other tabs
    workspace.closeTab|Close tab
    workspace.closeUnusedTabs|Close unused tabs
    workspace.focusNext|Go to the next part of the window
    workspace.focusPrevious|Go to the previous part of the window
    workspace.markTabUnread|Mark tab unread
    workspace.muteTab|Mute tab
    workspace.renameTab|Rename tab
    workspace.split|Split window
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
