import AppKit
import FoxKit

let began = DispatchTime.now().uptimeNanoseconds
let app = NSApplication.shared
#if FOX_STORE
if CommandLine.arguments.contains("--hidden-self-test") {
  app.setActivationPolicy(.prohibited)
  Task { @MainActor in
    do { try await checkStore(); exit(0) }
    catch { print(error); exit(1) }
  }
  app.run()
  exit(1)
}
#endif
if CommandLine.arguments.contains("--measure-welcome") {
  let initialized = DispatchTime.now().uptimeNanoseconds
  app.setActivationPolicy(.prohibited)
  let welcome = Welcome(Style(Preferences()))
  let views = DispatchTime.now().uptimeNanoseconds
  let window = NSWindow(
    contentRect: NSRect(x: 0, y: 0, width: 620, height: 510),
    styleMask: [.titled, .closable, .miniaturizable, .resizable],
    backing: .buffered, defer: false)
  let built = DispatchTime.now().uptimeNanoseconds
  window.contentView = welcome
  welcome.layoutSubtreeIfNeeded()
  guard let image = welcome.bitmapImageRepForCachingDisplay(in: welcome.bounds) else { exit(1) }
  welcome.cacheDisplay(in: welcome.bounds, to: image)
  let rendered = DispatchTime.now().uptimeNanoseconds
  print("welcome rendered")
  let timings = [initialized - began, views - initialized, built - views, rendered - built].map {
    String(format: "%.1f", Double($0) / 1e6)
  }
  print("AppKit, views, window, first bitmap (ms)", timings.joined(separator: ", "))
  fflush(nil)
  exit(0)
}
let delegate = Launcher()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
