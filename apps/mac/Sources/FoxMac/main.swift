import AppKit
import FoxKit

let app = NSApplication.shared
if CommandLine.arguments.contains("--measure-welcome") {
  app.setActivationPolicy(.prohibited)
  let welcome = Welcome(Style(Preferences()))
  let window = NSWindow(
    contentRect: NSRect(x: 0, y: 0, width: 620, height: 510),
    styleMask: [.titled, .closable, .miniaturizable, .resizable],
    backing: .buffered, defer: false)
  window.contentView = welcome
  welcome.layoutSubtreeIfNeeded()
  guard let image = welcome.bitmapImageRepForCachingDisplay(in: welcome.bounds) else { exit(1) }
  welcome.cacheDisplay(in: welcome.bounds, to: image)
  print("welcome rendered")
  fflush(nil)
  exit(0)
}
let delegate = Launcher()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
