import AppKit
import Testing

@testable import FoxMac

@MainActor
struct LicenseListTests {
  @Test func theListHoldsFoxItsPartsAndEveryPackage() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let client = folder.appending(path: "engine/server/client")
    try FileManager.default.createDirectory(at: client, withIntermediateDirectories: true)
    try "Fox text".write(to: folder.appending(path: "Fox-LICENSE"), atomically: true, encoding: .utf8)
    try #"{"schemaVersion":1,"entries":[{"name":"zod","version":"4.0.0","license":"MIT","sourceUrl":null,"noticeText":"Z"},{"name":"Alpha","version":null,"license":"Apache-2.0","sourceUrl":null,"noticeText":"A"}]}"#
      .write(to: client.appending(path: "third-party-licenses.json"), atomically: true, encoding: .utf8)
    let entries = LicenseCatalog.read(folder)
    #expect(entries.map(\.name) == ["Fox", "Alpha", "zod"])
    #expect(LicenseCatalog.matching("mit zo", in: entries).map(\.name) == ["zod"])

    var opened: LicenseEntry?
    let list = LicenseList(entries, style: Style(Preferences())) { opened = $0 }
    list.filter.stringValue = "apache"
    list.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
    #expect(list.numberOfRows(in: list.table) == 1)
    let row = try #require(list.tableView(list.table, viewFor: nil, row: 0) as? ActionButton)
    row.performClick(nil)
    #expect(opened?.name == "Alpha")
  }
}
