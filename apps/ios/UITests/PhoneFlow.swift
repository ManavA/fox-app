import XCTest

final class PhoneFlow: XCTestCase {
  @MainActor func testSample() {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launch()
    func tap(_ element: XCUIElement) {
      XCTAssertTrue(element.waitForExistence(timeout: 10), element.description)
      element.tap()
    }
    func back() { tap(app.navigationBars.buttons.firstMatch) }
    tap(app.buttons["Try a sample project"])
    tap(app.descendants(matching: .any)["row-chat-4"])
    tap(app.buttons["Allow once"])
    XCTAssertTrue(app.staticTexts["Approved"].waitForExistence(timeout: 10))
    let draft = app.descendants(matching: .any)["draft"].firstMatch
    tap(draft)
    draft.typeText("Check the compass")
    tap(app.buttons["Send"])
    XCTAssertTrue(app.staticTexts["Check the compass"].waitForExistence(timeout: 10))
    tap(app.buttons["Terminal"])
    XCTAssertTrue(app.navigationBars["Sample terminal"].waitForExistence(timeout: 10))
    tap(app.buttons["Done"])
    back()
    tap(app.buttons["New chat"])
    let title = app.textFields["Chat title"]
    tap(title)
    title.typeText("Summit route")
    tap(app.buttons["Create"])
    let heading = app.descendants(matching: .any)["chatTitle"].firstMatch
    XCTAssertTrue(heading.waitForExistence(timeout: 10))
    XCTAssertEqual(heading.label, "Summit route")
    back()
    tap(app.buttons["computer"])
    tap(app.buttons["Themes"])
    tap(app.buttons["theme-Paper"])
    XCTAssertTrue(app.buttons["theme-Paper"].isSelected)
    tap(app.buttons["Done"])
    tap(app.buttons["computer"])
    tap(app.buttons["Leave sample"])
    XCTAssertTrue(app.buttons["Try a sample project"].waitForExistence(timeout: 10))
  }
}
