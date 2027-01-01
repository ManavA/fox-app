import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Test @MainActor func deviceScreenshotGoesToTheChatThatOwnsThePane() throws {
  let stage = try FeelStage(tabs: 2, rows: 0)
  defer { stage.close() }
  let workspace = stage.w
  workspace.showPanel(.chat("chat-2"), beside: .chat("chat-1"))
  workspace.focus(.chat("chat-2"))
  let image = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 2, pixelsHigh: 2,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 0, bitsPerPixel: 0))
  let png = try #require(image.representation(using: .png, properties: [:]))
  #expect(workspace.addDeviceScreenshot(png, to: "chat-1"))
  #expect(workspace.chatDraft("chat-1").files.map(\.name) == ["Device screenshot.png"])
  #expect(workspace.chatDraft("chat-2").files.isEmpty)
}
