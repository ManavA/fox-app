import AppKit
import CGhostty
import Foundation
import FoxKit
import Testing

@testable import FoxTerm

@Test func reconnect() {
  let vt = Screen()
  vt.replace(Data("first".utf8))
  vt.feed(Data(" second".utf8))
  vt.replace(Data("first second".utf8))
  #expect(vt.lines.first == "first second")
}

@Test func liveInput() {
  let screen = Screen()
  var replies = Data()
  screen.reply = { replies.append($0) }
  screen.receive(.output(Data("stale".utf8)))
  #expect(screen.lines.first == "")
  screen.receive(.snapshot(Data("\u{1b}[6n\u{1b}[?2004h\u{1b}[>1u".utf8)))
  #expect(replies.isEmpty)
  screen.receive(.output(Data("\u{1b}[6n".utf8)))
  #expect(replies == Data("\u{1b}[1;1R".utf8))
  #expect(screen.paste("x\u{1b}[201~") == Data("\u{1b}[200~x [201~\u{1b}[201~".utf8))
  #expect(screen.key(0, mods: 2, base: 97) == Data("\u{1b}[97;5u".utf8))
  screen.receive(.snapshot(Data()))
  #expect(screen.key(0, mods: 2, base: 97) == Data([1]))
  #expect(screen.paste("x") == Data([120]))
}

@Test func kittyDirectImage() throws {
  let vt = Screen()
  vt.replace(Data("\u{1b}_Ga=T,f=24,s=1,v=1,c=2,r=1;/wAA\u{1b}\\".utf8))
  vt.update()
  let image = try #require(vt.images.first)
  #expect(image.bytes == Data([255, 0, 0, 255]))
  #expect(image.rect.z == 36)
  let bitmap = try #require(image.bitmap)
  let png = try #require(
    NSBitmapImageRep(cgImage: bitmap).representation(using: .png, properties: [:]))
  vt.replace(Data("\u{1b}_Ga=T,f=100,c=2,r=1;\(png.base64EncodedString())\u{1b}\\".utf8))
  vt.update()
  let decoded = try #require(vt.images.first)
  #expect(decoded.bytes == image.bytes)
  let renderer = try Renderer()
  let output = try #require(renderer.bitmap(vt, Viewport()))
  let pixel = try #require(
    NSBitmapImageRep(cgImage: output).colorAt(x: 8, y: 8)?.usingColorSpace(.deviceRGB))
  #expect(pixel.redComponent > 0.95 && pixel.blueComponent < 0.05)
}

@Test func keyboardAndMouseModes() {
  let screen = Screen()
  #expect(screen.key(0, mods: 4, base: 97, text: "a") == Data("\u{1b}a".utf8))
  #expect(screen.key(0, mods: 4, consumed: 4, base: 97, text: "å") == Data("å".utf8))
  #expect(screen.key(123) == Data("\u{1b}[D".utf8))
  screen.feed(Data("\u{1b}[?1h\u{1b}[?1000h\u{1b}[?1006h".utf8))
  #expect(screen.key(123) == Data("\u{1b}OD".utf8))
  var bytes = [UInt8](repeating: 0, count: 128)
  let n = ft_mouse(screen.vt, 0, 1, 0, 18, 19, 720, 456, &bytes, 128)
  #expect(String(decoding: bytes.prefix(n), as: UTF8.self) == "\u{1b}[<0;3;2M")
}

@MainActor @Test func sessionView() async throws {
  final class Replay: TerminalSession {
    let pair = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
    func events() -> AsyncThrowingStream<TerminalEvent, Error> { pair.stream }
    func write(_ bytes: Data) async throws { pair.continuation.yield(.output(bytes)) }
    func resize(_ size: TerminalSize) async throws {}
  }
  let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 720, height: 456))
  #expect(view.terminalSize == TerminalSize(cols: 80, rows: 24))
  let replay = Replay()
  let finished = AsyncStream<Int>.makeStream()
  view.onExit = {
    finished.continuation.yield($0)
    finished.continuation.finish()
  }
  view.connect(replay)
  for event: TerminalEvent in [
    .snapshot(Data("one".utf8)), .output(Data(" two".utf8)), .snapshot(Data("one two".utf8)),
    .output(Data(" three".utf8)), .exit(0),
  ] {
    replay.pair.continuation.yield(event)
  }
  replay.pair.continuation.finish()
  for await exit in finished.stream { #expect(exit == 0) }
  let text = try #require(view.accessibilityValue() as? String)
  #expect(text.split(separator: "\n") == ["one two three"])
  view.setMarkedText(
    "かな", selectedRange: NSRange(location: 2, length: 0),
    replacementRange: NSRange(location: NSNotFound, length: 0))
  #expect(view.markedRange().length == 2)
  view.unmarkText()
  #expect(!view.hasMarkedText())
  view.disconnect()
}

@Test func historyAndLinks() {
  let vt = Screen(cols: 12, rows: 2)
  vt.replace(Data("old\r\none\r\n\u{1b}]8;;https://swift.org\u{7}二\u{1b}]8;;\u{7}".utf8))
  #expect(vt.lines == ["one", "二"])
  #expect(vt.selected(12...25) == "one\n二")
  #expect(vt.link(12)?.host == "swift.org")
  #expect(!vt.update())
  vt.scroll(-1)
  #expect(vt.lines == ["old", "one"])
  vt.scroll(1)
  vt.update()
  #expect(vt.above.prefix(3).map(\.text).joined() == "old")
}

@Test func historySelection() {
  let vt = Screen(cols: 8, rows: 2)
  vt.replace(Data("old界\r\n123456789\r\nend".utf8))
  vt.scroll(-10)
  #expect(vt.selected(0...26) == "old界\n123456789\nend")
  vt.feed(Data("\r\nnext".utf8))
  #expect(vt.lines.first == "old界")
  #expect(vt.selected(1...10, block: true) == "ld\n23")
  #expect(vt.selected(2...9, block: true) == "ld\n23")
  var rectangle = Viewport()
  rectangle.block = true
  rectangle.selection = 2...9
  #expect(rectangle.contains(1, width: 1, cols: 8))
  #expect(rectangle.contains(10, width: 1, cols: 8))
  #expect(!rectangle.contains(8, width: 1, cols: 8))
  #expect(vt.find("789") == 14...16)
  #expect(vt.find("old界").map { vt.selected($0) } == "old界")
}

@MainActor @Test func copyModeAndServices() async throws {
  final class History: TerminalSession {
    func events() -> AsyncThrowingStream<TerminalEvent, Error> {
      AsyncThrowingStream {
        $0.yield(.snapshot(Data("old界\r\n123456789\r\nend".utf8)))
        $0.yield(.exit(0))
        $0.finish()
      }
    }
    func write(_ bytes: Data) async throws {}
    func resize(_ size: TerminalSize) async throws {}
  }
  let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 72, height: 38))
  let done = AsyncStream<Int>.makeStream()
  view.onExit = {
    done.continuation.yield($0)
    done.continuation.finish()
  }
  view.connect(History())
  for await _ in done.stream {}
  view.enterCopyMode(nil)
  for key in ["g", "l", "b", "j", "l"] { view.moveCopyCursor(key) }
  #expect(view.accessibilitySelectedText() == "ld\n23")
  let board = NSPasteboard.withUniqueName()
  defer { board.releaseGlobally() }
  board.clearContents()
  if board.setString("probe", forType: .string), board.string(forType: .string) == "probe" {
    #expect(view.writeSelection(to: board, types: [.string]))
    #expect(board.string(forType: .string) == "ld\n23")
    print("Services pasteboard round trip checked")
  } else {
    print("Services pasteboard unavailable, only copy mode and AX text checked")
  }
  #expect(view.accessibilityString(for: NSRange(location: 0, length: 4)) == "old界")
  view.selectAll(nil)
  #expect(view.accessibilitySelectedText() == "old界\n123456789\nend")
  view.disconnect()
}

@Test @MainActor func largerTerminalTypeResizesTheGridAndKeepsTheFontChoice() {
  let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 720, height: 456))
  let original = view.terminalSize
  view.setTypography(family: "Monaco", size: 26)
  #expect(view.terminalSize.cols < original.cols)
  #expect(view.terminalSize.rows < original.rows)
  #expect(view.fontSize == 26)
  view.setTypography(family: "Menlo", size: 14)
  #expect(view.terminalSize == original)
}

private final class ClearingTerminal: TerminalHistorySession {
  let commands = AsyncStream<String>.makeStream()

  func events() -> AsyncThrowingStream<TerminalEvent, Error> {
    AsyncThrowingStream { $0.finish() }
  }

  func write(_ bytes: Data) async throws {
    commands.continuation.yield(String(decoding: bytes, as: UTF8.self))
  }

  func clearHistory() async throws { commands.continuation.yield("clear history") }
  func resize(_ size: TerminalSize) async throws {}
}

@Test @MainActor func screenClearPreservesTheHistoryAndHistoryClearRedraws() async {
  let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 320, height: 200))
  let session = ClearingTerminal()
  var commands = session.commands.stream.makeAsyncIterator()
  view.connect(session)
  view.clearScreen(nil)
  #expect(await commands.next() == "\u{c}")
  view.clearHistory(nil)
  #expect(await commands.next() == "clear history")
  #expect(await commands.next() == "\u{c}")
  view.disconnect()
}

@Test func appearanceTerminalCursorAndShellMarks() throws {
  let screen = Screen(cols: 32, rows: 6)
  screen.defaultCursor(style: "underline", blink: false)
  screen.feed(Data("\u{1b}]133;A\u{7}$ \u{1b}]133;B\u{7}echo hi\r\n\u{1b}]133;C\u{7}hi\r\n\u{1b}]133;D;0\u{7}".utf8))
  screen.update()
  #expect(screen.frame.shape == 2)
  #expect(!screen.frame.blinking)
  #expect(screen.cells[0].contains { $0.input && $0.text == "e" })
  let mark = try #require(screen.commandMarks(in: 0..<6).first)
  #expect(mark.0 == 0 && mark.1 == .succeeded)
  #expect(try #require(screen.command(at: 2)).output == "hi")
  screen.feed(Data("\u{1b}[5 q".utf8))
  screen.update()
  #expect(screen.frame.shape == 0 && screen.frame.blinking)
  }

@Test func shellIntegrationFindsTheCommandAndItsOutput() throws {
  let screen = Screen(cols: 80, rows: 24)
  screen.feed(Data("\u{1b}]133;A\u{7}trail-map % \u{1b}]133;B\u{7}git status\r\n\u{1b}]133;C\u{7} M distance.ts\r\n\u{1b}]133;D;0\u{7}\u{1b}]133;A\u{7}trail-map % ".utf8))
  let command = try #require(screen.command(at: 83))
  #expect(command.input == "git status")
  #expect(command.output == "M distance.ts")
  #expect(screen.command(at: 163) == nil)
}

@Test @MainActor func pastePreviewShowsControlCharacters() {
  #expect(TerminalView.pastePreview("tab\tline\r\ntrail-map\u{1b}\u{7f}\u{200d}") == "tab\tline\ntrail-map␛␡�")
}


@Test(.timeLimit(.minutes(1))) @MainActor func droppedFileInsertsBackendPathThroughTheResolver() async throws {
  final class FileSession: TerminalSession {
    let writes = AsyncStream<Data>.makeStream()
    func events() -> AsyncThrowingStream<TerminalEvent, Error> { AsyncThrowingStream { $0.finish() } }
    func write(_ bytes: Data) async throws { writes.continuation.yield(bytes) }
    func resize(_ size: TerminalSize) async throws {}
  }
  let terminal = TerminalView(frame: NSRect(x: 0, y: 0, width: 420, height: 240))
  let fixture = FileSession()
  var writes = fixture.writes.stream.makeAsyncIterator()
  var uploading = false
  terminal.resolveDroppedURL = { url in
    #expect(url.lastPathComponent == "field notes.txt")
    return "/work/trail-map/field notes.txt"
  }
  terminal.onDropStatus = { _, active, _ in uploading = uploading || active }
  terminal.connect(fixture)
  defer { terminal.disconnect() }
  #expect(terminal.insertDroppedFiles([URL(filePath: "/sample/field-notes/field notes.txt")]))
  let written = try #require(await writes.next())
  #expect(String(decoding: written, as: UTF8.self).contains("'/work/trail-map/field notes.txt' "))
  #expect(uploading)
}

@Test(.timeLimit(.minutes(1))) @MainActor func scrollbackTracksTheThumbAndReturnsToLatest() async throws {
  actor ScrollbackFixture: TerminalSession {
    let stream = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
    nonisolated func events() -> AsyncThrowingStream<TerminalEvent, Error> { stream.stream }
    func write(_ bytes: Data) async throws {}
    func resize(_ size: TerminalSize) async throws {}
  }
  let session = ScrollbackFixture()
  let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 420, height: 240))
  view.connect(session)
  defer { view.disconnect() }
  await withCheckedContinuation { done in
    view.onTitle = { _ in done.resume() }
    session.stream.continuation.yield(.snapshot(Data(String(repeating: "trail-map\r\n", count: 36).utf8)))
    session.stream.continuation.yield(.title("Terminal 1"))
  }
  let latest = try #require(view.scrollback)
  #expect(latest.position == 1)
  #expect(latest.proportion < 1)
  view.scrollHistory(to: 0)
  #expect(view.scrollback?.position == 0)
  view.scrollHistory(to: 1)
  #expect(view.scrollback?.position == 1)
}

private actor MessageTerminalFixture: TerminalMessageSession {
  private let target = TerminalMessageTarget(pid: 26, generation: "sample", foreground: true, foregroundPid: 52)
  private let pipe = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
  private(set) var writes = [(Data, Bool)]()
  func exit() { pipe.continuation.yield(.exit(0)); pipe.continuation.finish() }
  func messageTarget() -> TerminalMessageTarget? { target }
  nonisolated func events() -> AsyncThrowingStream<TerminalEvent, Error> { pipe.stream }
  func write(_ bytes: Data) async throws {
    Issue.record("A guarded write must not use the raw input path.")
  }
  func resize(_ size: TerminalSize) async throws {}
  func writeMessage(_ bytes: Data, submit: Bool, target: TerminalMessageTarget) async throws {
    guard target == self.target else { throw FoxClientError.rejected("Process changed.") }
    writes.append((bytes, submit))
  }
}

@Test @MainActor func terminalEditorSubmitsOneGuardedWrite() async throws {
  let session = MessageTerminalFixture()
  let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 480, height: 320))
  view.connect(session)
  let target = try #require(await session.messageTarget())
  let result = await withCheckedContinuation { completion in
    view.sendMessage("trail-map", submit: true, target: target) { completion.resume(returning: $0) }
  }
  #expect(result)
  let stale = TerminalMessageTarget(pid: 26, generation: "old", foreground: true, foregroundPid: 52)
  let rejected = await withCheckedContinuation { completion in
    view.sendMessage("field-notes", submit: true, target: stale) { completion.resume(returning: $0) }
  }
  #expect(!rejected)
  let writes = await session.writes
  #expect(writes.count == 1)
  #expect(writes.first?.0 == Data("trail-map".utf8))
  #expect(writes.first?.1 == true)
  #expect(TerminalView.riskyMessage("trail-map\nfield-notes"))
  #expect(!TerminalView.riskyMessage("trail-map\tfield-notes"))
}


@Test @MainActor func closingTerminalMessageKeepsTheDraftForItsPane() async throws {
  let session = MessageTerminalFixture()
  let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 480, height: 320))
  let window = NSWindow(contentRect: view.frame, styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = view
  defer { window.close() }
  view.connect(session)
  await view.editMessage(nil)?.value
  let first = try #require(view.subviews.compactMap { $0 as? TerminalMessageEditor }.first)
  first.editor.insertText("trail-map", replacementRange: NSRange(location: 0, length: 0))
  first.close?()
  #expect(first.superview == nil)
  await view.editMessage(nil)?.value
  let second = try #require(view.subviews.compactMap { $0 as? TerminalMessageEditor }.first)
  #expect(first !== second)
  #expect(second.text == "trail-map")
  second.close?()
  let exited = AsyncStream<Int>.makeStream()
  view.onExit = { exited.continuation.yield($0); exited.continuation.finish() }
  await session.exit()
  for await _ in exited.stream {}
  await view.editMessage(nil)?.value
  let recovery = try #require(view.subviews.compactMap { $0 as? TerminalMessageEditor }.first)
  #expect(recovery.text == "trail-map")
  let actions = recovery.subviews.compactMap { $0 as? NSButton }
  #expect(actions.first(where: { $0.title == "Copy" })?.isHidden == false)
  #expect(actions.first(where: { $0.title == "Send" })?.isEnabled == false)
  #expect(await session.writes.isEmpty)
}

@Test @MainActor func terminalFocusTransitionsInvalidateAnIdleCursor() {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 360),
    styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  let view = TerminalView(frame: window.contentView!.bounds)
  window.contentView?.addSubview(view)
  view.needsDisplay = false
  #expect(view.becomeFirstResponder())
  #expect(view.needsDisplay)
  view.needsDisplay = false
  #expect(view.resignFirstResponder())
  #expect(view.needsDisplay)
  for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
    view.needsDisplay = false
    NotificationCenter.default.post(name: name, object: window)
    #expect(view.needsDisplay)
  }
}

@Test func terminalMarksFollowPromptHistoryAndReportExitStatus() {
  let screen = Screen(cols: 40, rows: 4)
  let prompt = "\u{1b}]133;A\u{7}$ \u{1b}]133;B\u{7}"
  let output = "\u{1b}]133;C\u{7}\r\n"
  screen.feed(Data((prompt + "trail-map" + output + "ok\r\n\u{1b}]133;D;0\u{7}"
    + prompt + "field-notes" + output + "missing\r\n\u{1b}]133;D;1\u{7}"
    + prompt + "Codex" + output + "running\r\n").utf8))
  let marks = screen.commandMarks(in: 0..<8)
  #expect(marks.map(\.1) == [.succeeded, .failed, .running])
  let viewport = Viewport(commandGutter: 14)
  let paints = viewport.paints(DisplayFrame(screen))
  #expect(paints.contains { $0.rect.x == 0 && $0.rect.z == 6 && $0.glyph == nil })
  #expect(paints.filter { $0.glyph != nil }.allSatisfy { $0.rect.x >= 14 })
  #expect(screen.jumpToCommand(older: true))
  #expect(screen.top == 2)
  #expect(screen.jumpToCommand(older: true))
  #expect(screen.top == 0)
  #expect(screen.jumpToCommand(older: false))
  #expect(screen.top == 2)
}

@Test func terminalFindsPrintedFilePathUnderThePointer() {
  let screen = Screen(cols: 60, rows: 4)
  screen.feed(Data("error: src/trail-map.swift:3:7, 'field notes/main.swift'".utf8))
  #expect(screen.fileLinkCandidates(at: 12) == ["src/trail-map.swift:3:7"])
  #expect(screen.fileLinkCandidates(at: 35) == ["field notes/main.swift"])
  screen.replace(Data("trail-map.swift(42,7): error\r\nNode.js file://".utf8))
  #expect(screen.fileLinkCandidates(at: 4) == ["trail-map.swift:42:7"])
  #expect(screen.fileLinkCandidates(at: 60 + 3).isEmpty)
  #expect(screen.fileLinkCandidates(at: 60 + 11).isEmpty)
}

@Test(.timeLimit(.minutes(1))) @MainActor func imageOnlyPasteUploadsPNGAndInsertsReturnedPath() async throws {
  final class Session: TerminalMessageSession {
    let writes = AsyncStream<(Data, Bool, TerminalMessageTarget)>.makeStream()
    let target = TerminalMessageTarget(pid: 26, generation: "sample", foreground: false, foregroundPid: nil)
    func events() -> AsyncThrowingStream<TerminalEvent, Error> { AsyncThrowingStream { $0.finish() } }
    func write(_ bytes: Data) async throws { writes.continuation.yield((bytes, true, target)) }
    func resize(_ size: TerminalSize) async throws {}
    func messageTarget() async -> TerminalMessageTarget? { target }
    func writeMessage(_ bytes: Data, submit: Bool, target: TerminalMessageTarget) async throws {
      writes.continuation.yield((bytes, submit, target))
    }
  }
  let terminal = TerminalView(frame: NSRect(x: 0, y: 0, width: 420, height: 240))
  let session = Session()
  terminal.connect(session)
  defer { terminal.disconnect() }
  let pixel = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1, pixelsHigh: 1,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 4, bitsPerPixel: 32))
  pixel.setColor(.red, atX: 0, y: 0)
  let png = try #require(pixel.representation(using: .png, properties: [:]))
  var uploaded: URL?
  terminal.resolveDroppedURL = { url in
    uploaded = url
    let bytes = try Data(contentsOf: url)
    #expect(bytes == png)
    return "/sample/trail-map/clipboard.png"
  }
  let finished = AsyncStream<Void>.makeStream()
  terminal.onDropStatus = { notice, uploading, _ in
    if notice == nil && !uploading { finished.continuation.finish() }
  }
  var writes = session.writes.stream.makeAsyncIterator()
  terminal.paste(text: nil) { png }
  let result = try #require(await writes.next())
  #expect(String(decoding: result.0, as: UTF8.self) == "'/sample/trail-map/clipboard.png' ")
  #expect(!result.1)
  #expect(result.2 == session.target)
  for await _ in finished.stream {}
  #expect(!FileManager.default.fileExists(atPath: try #require(uploaded).path))
}

@Test(.timeLimit(.minutes(1))) @MainActor func sameHostDropInsertsOriginalFileAndFolderPaths() async throws {
  let session = MessageTerminalFixture()
  let terminal = TerminalView(frame: NSRect(x: 0, y: 0, width: 420, height: 240))
  terminal.connect(session)
  defer { terminal.disconnect() }
  terminal.usesLocalDropPaths = true
  terminal.resolveDroppedURL = { _ in
    Issue.record("A same-host drop must bypass the upload.")
    return "/sample/upload"
  }
  let inserted = AsyncStream<String>.makeStream()
  let files = [URL(filePath: "/sample/trail-map/file.swift"), URL(filePath: "/sample/field-notes", directoryHint: .isDirectory)]
  #expect(terminal.insertDroppedFiles(files, insert: {
    inserted.continuation.yield($0)
    inserted.continuation.finish()
    return true
  }))
  var results = inserted.stream.makeAsyncIterator()
  #expect(await results.next() == "'/sample/trail-map/file.swift' '/sample/field-notes' ")
  #expect(await session.writes.isEmpty)
}

@Test(.timeLimit(.minutes(1))) @MainActor func clipboardImageInsertsIntoTheDraftWithoutWritingToTheShell() async throws {
  let session = MessageTerminalFixture()
  let terminal = TerminalView(frame: NSRect(x: 0, y: 0, width: 420, height: 240))
  let window = NSWindow(contentRect: terminal.frame, styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = terminal
  terminal.connect(session)
  defer { terminal.disconnect(); window.close() }
  terminal.usesLocalDropPaths = true
  let png = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 2, pixelsHigh: 2,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 8, bitsPerPixel: 32)?.representation(using: .png, properties: [:]))
  terminal.resolveDroppedURL = { url in
    let uploaded = try Data(contentsOf: url)
    #expect(uploaded == png)
    return "/sample/trail-map/clipboard.png"
  }
  let completed = AsyncStream<Void>.makeStream()
  terminal.onDropStatus = { status, running, _ in
    if status == nil && !running { completed.continuation.finish() }
  }
  await terminal.editMessage("open image")?.value
  let editor = try #require(terminal.subviews.compactMap { $0 as? TerminalMessageEditor }.first)
  editor.editor.setSelectedRange(NSRange(location: 5, length: 5))
  #expect(!editor.editor.pasteAttachment(text: "trail-map", urls: { nil }, png: { png }))
  try #require(editor.editor.pasteAttachment(text: nil, urls: { nil }, png: { png }))
  for await _ in completed.stream {}
  #expect(editor.text == "open '/sample/trail-map/clipboard.png' ")
  #expect(await session.writes.isEmpty)
}

@Test(.timeLimit(.minutes(1))) @MainActor func terminalWebLinkClickAndModifierChooseDifferentDestinations() async throws {
  actor LinkFixture: TerminalSession {
    let stream = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
    nonisolated func events() -> AsyncThrowingStream<TerminalEvent, Error> { stream.stream }
    func write(_ bytes: Data) async throws {}
    func resize(_ size: TerminalSize) async throws {}
  }
  let session = LinkFixture()
  let terminal = TerminalView(frame: NSRect(x: 0, y: 0, width: 420, height: 240))
  let window = NSWindow(contentRect: terminal.frame, styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = terminal
  terminal.connect(session)
  defer { terminal.disconnect(); window.close() }
  await withCheckedContinuation { done in
    terminal.onTitle = { _ in done.resume() }
    session.stream.continuation.yield(.snapshot(Data("https://trail-map.example/field-notes".utf8)))
    session.stream.continuation.yield(.title("Terminal 1"))
  }
  var openings: [(String, Bool)] = []
  terminal.onWebLink = { openings.append(($0.absoluteString, $1)) }
  let point = terminal.convert(NSPoint(x: 24, y: 9), to: nil)
  for flags: NSEvent.ModifierFlags in [[], .command, [.command, .shift]] {
    func event(_ kind: NSEvent.EventType, at point: NSPoint) throws -> NSEvent {
      let event = NSEvent.mouseEvent(with: kind, location: point, modifierFlags: flags, timestamp: 0,
        windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)
      return try #require(event)
    }
    terminal.mouseDown(with: try event(.leftMouseDown, at: point))
    terminal.mouseUp(with: try event(.leftMouseUp, at: point))
  }
  terminal.mouseDown(with: try #require(NSEvent.mouseEvent(with: .leftMouseDown, location: point,
    modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil, eventNumber: 0,
    clickCount: 1, pressure: 1)))
  terminal.mouseUp(with: try #require(NSEvent.mouseEvent(with: .leftMouseUp,
    location: NSPoint(x: point.x + 25, y: point.y), modifierFlags: [], timestamp: 0,
    windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)))
  #expect(openings.map(\.0) == Array(repeating: "https://trail-map.example/field-notes", count: 2))
  #expect(openings.map(\.1) == [false, true])
}

@Test @MainActor func linksShowThemselvesAndTheMenuIsShort() async throws {
  let terminal = TerminalView(frame: NSRect(x: 0, y: 0, width: 620, height: 240))
  let window = NSWindow(contentRect: terminal.frame, styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = terminal
  defer { window.close() }
  let session = QuietSession()
  terminal.connect(session)
  await withCheckedContinuation { done in
    terminal.onTitle = { _ in done.resume() }
    session.stream.continuation.yield(.snapshot(Data("see https://trail-map.example/a now\r\nsrc/trail.swift:3 done".utf8)))
    session.stream.continuation.yield(.title("Terminal 1"))
  }
  terminal.openFileLink = { _ in }
  terminal.onFind = {}
  terminal.placeItems = { [NSMenuItem(title: "Split right", action: nil, keyEquivalent: ""),
    NSMenuItem(title: "Close", action: nil, keyEquivalent: "")] }
  let cell = terminal.convert(NSPoint(x: 80, y: 9), to: nil), words = terminal.convert(NSPoint(x: 14, y: 9), to: nil)
  let file = terminal.convert(NSPoint(x: 60, y: 28), to: nil)
  terminal.hoverLink(at: words, command: false)
  #expect(terminal.linkHover.link == nil)
  terminal.hoverLink(at: cell, command: false)
  #expect(terminal.linkHover.link?.target.words == "https://trail-map.example/a")
  #expect(terminal.linkHover.link?.columns == 4...30 && terminal.linkHover.line.superlayer != nil)
  terminal.linkHover.tell(in: terminal)
  #expect(terminal.linkHover.words.superview === terminal && terminal.bounds.contains(terminal.linkHover.words.frame))
  terminal.hoverLink(at: file, command: false)
  #expect(terminal.linkHover.link == nil && terminal.linkHover.words.superview == nil)
  terminal.hoverLink(at: file, command: true)
  #expect(terminal.linkHover.link?.target == .file(["src/trail.swift:3"]))
  func rows(_ point: NSPoint) throws -> [String] {
    let event = try #require(NSEvent.mouseEvent(with: .rightMouseDown, location: point, modifierFlags: [], timestamp: 0,
      windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    return try #require(terminal.menu(for: event)).items.filter { !$0.isSeparatorItem }.map(\.title)
  }
  let usual = ["Copy", "Paste", "Select all", "Find", "Clear", "Split right", "Close"]
  #expect(try rows(words) == usual)
  #expect(try rows(cell) == ["Open link", "Open in browser", "Copy link"] + usual)
  #expect(try rows(file) == ["Open file"] + usual)
  terminal.disconnect()
}

private actor QuietSession: TerminalSession {
  let stream = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
  nonisolated func events() -> AsyncThrowingStream<TerminalEvent, Error> { stream.stream }
  func write(_ bytes: Data) async throws {}
  func resize(_ size: TerminalSize) async throws {}
}

@Test func copyModeMovesByWords() {
  let screen = Screen(cols: 20, rows: 3)
  screen.feed(Data("one two-b  three\r\nfour".utf8))
  let last = screen.count - 1
  #expect(screen.word(from: 0, last: last, end: false) == 4)
  #expect(screen.word(from: 4, last: last, end: false) == 11)
  #expect(screen.word(from: 11, last: last, end: false) == 20)
  #expect(screen.word(from: 0, last: last, end: true) == 2)
  #expect(screen.word(from: 2, last: last, end: true) == 8)
}

@Test(.timeLimit(.minutes(1))) @MainActor func terminalFileDropReportsMeasuredProgress() async throws {
  final class DropSession: TerminalSession {
    let writes = AsyncStream<Data>.makeStream()
    func events() -> AsyncThrowingStream<TerminalEvent, Error> { AsyncThrowingStream { $0.finish() } }
    func write(_ data: Data) async throws { writes.continuation.yield(data) }
    func resize(_ size: TerminalSize) async throws {}
  }
  let terminal = TerminalView(frame: NSRect(x: 0, y: 0, width: 420, height: 240))
  let session = DropSession()
  terminal.connect(session)
  defer { terminal.disconnect() }
  let events = AsyncStream<Double>.makeStream()
  terminal.onDropProgress = { fraction in
    if let fraction { events.continuation.yield(fraction) }
  }
  terminal.resolveDroppedURL = { _ in "/work/route.zip" }
  terminal.resolveDroppedUpload = { _, progress in
    progress(0.42)
    try await Task.sleep(for: .milliseconds(60))
    return "/work/route.zip"
  }
  var writes = session.writes.stream.makeAsyncIterator()
  #expect(terminal.insertDroppedFiles([URL(filePath: "/sample/route.zip")]))
  _ = try #require(await writes.next())
  events.continuation.finish()
  var observed = events.stream.makeAsyncIterator()
  #expect(await observed.next() == 0.42)
}

@Test @MainActor func pastedPNGUsesTheProgressResolver() async throws {
  final class PasteSession: TerminalSession {
    func events() -> AsyncThrowingStream<TerminalEvent, Error> { AsyncThrowingStream { $0.finish() } }
    func write(_ data: Data) async throws {}
    func resize(_ size: TerminalSize) async throws {}
  }
  let terminal = TerminalView(frame: NSRect(x: 0, y: 0, width: 420, height: 240))
  let session = PasteSession()
  terminal.connect(session)
  defer { terminal.disconnect() }
  let png = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1, pixelsHigh: 1,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 4, bitsPerPixel: 32)?.representation(using: .png, properties: [:]))
  var upload: Data?
  terminal.resolveDroppedUpload = { url, progress in
    upload = try Data(contentsOf: url)
    progress(1)
    return "/work/clipboard.png"
  }
  terminal.paste(text: nil) { png }
  for _ in 0..<30 where upload == nil { try await Task.sleep(for: .milliseconds(10)) }
  #expect(upload == png)
}
