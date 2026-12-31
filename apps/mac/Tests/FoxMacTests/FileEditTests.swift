import AppKit
import CryptoKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor final class FileDisk: ProjectFileWriter {
  var files: [String: String]
  var writes = [String]()
  var broken = false
  var readOnly = false
  var hold: CheckedContinuation<Void, Never>?
  var holds = false

  init(_ files: [String: String]) { self.files = files }

  func editableFile(_ path: String, chat: String) async throws -> EditableFile {
    EditableFile(text: files[path] ?? "", readOnly: readOnly, exists: files[path] != nil)
  }
  func saveFile(_ path: String, chat: String, text: String, over known: String?) async throws -> FileSave {
    if holds { await withCheckedContinuation { hold = $0 } }
    if broken { throw FoxClientError.disconnected }
    if let known, files[path] != known { return .changedOnDisk }
    files[path] = text
    writes.append(text)
    return .saved
  }
}

@Suite(.serialized) @MainActor struct FileEditTests {
  private func edit(_ disk: FileDisk, _ path: String = "a.txt") -> FileEdit {
    let edit = FileEdit(path, chat: UUID().uuidString, text: disk.files[path] ?? "", writer: disk)
    edit.delay = .milliseconds(30)
    return edit
  }
  private func settle(_ edit: FileEdit) async throws {
    for _ in 0..<200 where edit.state == .waiting || edit.state == .saving { try await Task.sleep(for: .milliseconds(5)) }
  }

  @Test func typingSavesOnceAfterAPause() async throws {
    let disk = FileDisk(["a.txt": "one"]), edit = edit(disk)
    edit.type("one t")
    edit.type("one two")
    #expect(disk.writes.isEmpty && edit.state == .waiting && FileEdit.pending("a.txt", chat: edit.chat) === edit)
    try await settle(edit)
    #expect(disk.writes == ["one two"] && edit.state == .saved && FileEdit.pending("a.txt", chat: edit.chat) == nil)
  }

  @Test func leavingSavesAtOnce() async throws {
    let disk = FileDisk(["a.txt": "one"]), edit = edit(disk)
    edit.delay = .seconds(60)
    edit.type("two")
    edit.save()
    await edit.work?.value
    #expect(disk.files["a.txt"] == "two")
  }

  @Test func goingBackToTheSavedTextWritesNothing() async throws {
    let disk = FileDisk(["a.txt": "one"]), edit = edit(disk)
    edit.type("two")
    edit.type("one")
    edit.save()
    #expect(edit.state == .saved && disk.writes.isEmpty)
  }

  @Test func keysDuringASaveAreSavedToo() async throws {
    let disk = FileDisk(["a.txt": "one"]), edit = edit(disk)
    disk.holds = true
    edit.type("two")
    edit.save()
    while disk.hold == nil { await Task.yield() }
    edit.type("three")
    edit.save()
    disk.holds = false
    disk.hold?.resume()
    try await settle(edit)
    #expect(disk.writes == ["two", "three"] && edit.state == .saved)
  }

  @Test func aChangedFileAsksAndMineWins() async throws {
    let disk = FileDisk(["a.txt": "one"]), edit = edit(disk)
    disk.files["a.txt"] = "theirs"
    edit.type("mine")
    try await settle(edit)
    #expect(edit.state == .conflict(gone: false) && disk.files["a.txt"] == "theirs")
    edit.type("mine 2")
    edit.save()
    #expect(edit.state == .conflict(gone: false))
    edit.keepMine()
    try await settle(edit)
    #expect(disk.files["a.txt"] == "mine 2" && edit.state == .saved)
  }

  @Test func aThirdVersionAsksAgain() async throws {
    let disk = FileDisk(["a.txt": "one"]), edit = edit(disk)
    disk.files["a.txt"] = "theirs"
    edit.type("mine")
    try await settle(edit)
    disk.files["a.txt"] = "a third"
    edit.keepMine()
    try await settle(edit)
    #expect(edit.state == .conflict(gone: false) && disk.files["a.txt"] == "a third")
  }

  @Test func theNewOneCanBeTaken() async throws {
    let disk = FileDisk(["a.txt": "one"]), edit = edit(disk)
    disk.files["a.txt"] = "theirs"
    edit.type("mine")
    try await settle(edit)
    #expect(edit.useNew() == "theirs" && edit.state == .saved && disk.writes.isEmpty)
    edit.type("mine")
    try await settle(edit)
    #expect(disk.files["a.txt"] == "mine")
  }

  @Test func aDeletedFileComesBackOnlyWhenAsked() async throws {
    let disk = FileDisk(["a.txt": "one"]), edit = edit(disk)
    disk.files["a.txt"] = nil
    edit.type("mine")
    try await settle(edit)
    #expect(edit.state == .conflict(gone: true) && edit.useNew() == nil && disk.files["a.txt"] == nil)
    edit.keepMine()
    try await settle(edit)
    #expect(disk.files["a.txt"] == "mine")
  }

  @Test func aFailedSaveKeepsTheText() async throws {
    let disk = FileDisk(["a.txt": "one"]), edit = edit(disk)
    disk.broken = true
    edit.type("two")
    try await settle(edit)
    guard case .failed = edit.state else { Issue.record("expected a failure"); return }
    #expect(FileEdit.pending("a.txt", chat: edit.chat)?.text == "two")
    disk.broken = false
    await FileEdit.saveSoon()
    #expect(disk.files["a.txt"] == "two" && edit.state == .saved)
  }

  @Test func windowsLineEndsStay() async throws {
    let disk = FileDisk(["a.txt": "one\r\ntwo\r\n", "b.txt": "one\r\ntwo\n"])
    let whole = edit(disk), mixed = edit(disk, "b.txt")
    #expect(whole.text == "one\ntwo\n" && mixed.text == "one\r\ntwo\n")
    whole.type("one\nand\ntwo\n")
    try await settle(whole)
    #expect(disk.files["a.txt"] == "one\r\nand\r\ntwo\r\n")
  }

  @Test func revisionsMatchTheServer() {
    #expect(fileRevision("") == "0:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    #expect(fileRevision("é😀").hasPrefix("3:"))
    let answer = #"{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"ProjectWriteFileError","failure":"changed_on_disk","message":"m"}}]}}"#
    #expect(issueTrackerFailureDetail(Data(answer.utf8)) == changedOnDisk)
  }

  @Test func theEditorIsNamed() {
    #expect(EditorChoice.pick(["finder", "vscode", "zed"], favorite: "zed")?.name == "Zed")
    #expect(EditorChoice.pick(["vscode", "zed"], favorite: "cursor")?.name == "VS Code")
    #expect(EditorChoice.pick([], favorite: "zed") == nil && EditorChoice.pick(["finder"], favorite: nil) == nil)
  }

  private func view(_ server: LandingServer, _ disk: FileDisk) -> (ProjectFilesView, NSWindow) {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let view = ProjectFilesView(server, chat: UUID().uuidString, style: Style(Preferences()), local: true, writer: disk)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 600), styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = view
    return (view, window)
  }
  private func open(_ view: ProjectFilesView, _ path: String, line: Int? = nil) async {
    view.reload(path: path, line: line)
    await view.load?.value
    await view.preview?.value
    view.layoutSubtreeIfNeeded()
  }

  @Test func theFileViewEditsSavesAndUndoes() async throws {
    let disk = FileDisk(["a.txt": "one\n\nthree\n"])
    let (view, window) = view(LandingServer([:]), disk)
    defer { window.close() }
    await open(view, "a.txt", line: 3)
    #expect(view.source.string == "one\n\nthree\n" && view.source.isEditable && view.source.numbered && view.line == 3)
    view.edit?.delay = .milliseconds(10)
    window.makeFirstResponder(view.source)
    view.source.insertText("two", replacementRange: NSRange(location: 4, length: 0))
    try await settle(try #require(view.edit))
    #expect(disk.files["a.txt"] == "one\ntwo\nthree\n")
    #expect(view.line == 3)
    view.source.undoManager?.undo()
    try await settle(try #require(view.edit))
    #expect(disk.files["a.txt"] == "one\n\nthree\n")
  }

  @Test func theNewOneIsAnUndoStep() async throws {
    let disk = FileDisk(["a.txt": "one"])
    let (view, window) = view(LandingServer([:]), disk)
    defer { window.close() }
    await open(view, "a.txt")
    view.edit?.delay = .milliseconds(10)
    window.makeFirstResponder(view.source)
    try await Task.sleep(for: .milliseconds(20))
    disk.files["a.txt"] = "theirs"
    view.source.insertText("mine ", replacementRange: NSRange(location: 0, length: 0))
    try await settle(try #require(view.edit))
    view.layoutSubtreeIfNeeded()
    #expect(!view.keep.isHidden && !view.take.isHidden)
    view.take.invoke()
    view.layoutSubtreeIfNeeded()
    #expect(view.source.string == "theirs" && view.keep.isHidden)
    view.source.undoManager?.undo()
    try await settle(try #require(view.edit))
    #expect(disk.files["a.txt"] == "mine one")
  }

  @Test func leavingAFileSavesItAndReadOnlyStaysClosed() async throws {
    let disk = FileDisk(["a.txt": "one", "b.txt": "two"])
    let (view, window) = view(LandingServer([:]), disk)
    defer { window.close() }
    await open(view, "a.txt")
    view.source.insertText("x", replacementRange: NSRange(location: 0, length: 0))
    disk.readOnly = true
    await open(view, "b.txt")
    #expect(disk.files["a.txt"] == "xone" && !view.source.isEditable && view.edit == nil)
  }

  @Test func markdownIsReadUntilItIsClicked() async throws {
    let disk = FileDisk(["a.md": "# Trail map\n\nPick **Ridge** first.\n"])
    let (view, window) = view(LandingServer([:]), disk)
    defer { window.close() }
    await open(view, "a.md")
    #expect(!view.source.isEditable && !view.source.string.contains("# Trail"))
    view.source.clicked?((view.source.string as NSString).range(of: "first").location)
    #expect(view.source.isEditable && view.source.string == disk.files["a.md"] && view.line == 3)
    view.source.cancelOperation(nil)
    #expect(!view.source.isEditable && !view.source.string.contains("# Trail"))
  }
}
