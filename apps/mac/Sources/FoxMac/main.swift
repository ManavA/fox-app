import AppKit
import FoxKit

let began = DispatchTime.now().uptimeNanoseconds
#if !FOX_STORE
if CommandLine.arguments.dropFirst().first == "--fox-update-worker" {
  exit(UpdateSwap.installWorker(Array(CommandLine.arguments.dropFirst())))
}
if CommandLine.arguments.count == 5, CommandLine.arguments[1] == "--hidden-instance-check" {
  NSApplication.shared.setActivationPolicy(.prohibited)
  Task { @MainActor in await checkInstance(Array(CommandLine.arguments.dropFirst(2))) }
  NSApplication.shared.run()
}
let replayPhase = CommandLine.arguments.dropFirst().first.flatMap(EngineReplayPhase.init)
if CommandLine.arguments.contains("--check-engine") || replayPhase != nil {
  let clock = ContinuousClock()
  let start = clock.now
  let coordinator = Task { @MainActor in
    do {
      if let replayPhase { try await checkEngineReplay(replayPhase) }
      else { try await checkEngine(start) }
      exit(0)
    }
    catch { print(error.localizedDescription); exit(1) }
  }
  Task { @MainActor in
    try? await Task.sleep(for: .seconds(70))
    coordinator.cancel()
  }
  dispatchMain()
}
#endif
#if !FOX_STORE
if let index = CommandLine.arguments.firstIndex(of: "--engine-picture"),
  CommandLine.arguments.indices.contains(index + 1)
{
  var preferences = Preferences()
  preferences.mode = .light
  let icon = CommandLine.arguments.firstIndex(of: "--engine-icon").flatMap { position in
    CommandLine.arguments.indices.contains(position + 1) ? CommandLine.arguments[position + 1] : nil
  }
  let style = Style(preferences, offscreen: true)
  let picture: NSView
  if CommandLine.arguments.contains("--restored-workspace") {
    picture = StartingWorkspace(
      style, titles: ["Review changes", "Add local search"], selection: "Add local search",
      selected: 1)
  } else {
    let welcome = Welcome(style, iconFile: icon)
    if CommandLine.arguments.contains("--engine-error") {
      welcome.note.stringValue = "Fox didn’t start in time."
      welcome.local.title = "Try again"
      welcome.showLog = true
    } else {
      welcome.starting = true
      welcome.showProgress = true
    }
    picture = welcome
  }
  picture.frame = NSRect(x: 0, y: 0, width: 620, height: 510)
  picture.layoutSubtreeIfNeeded()
  guard let image = picture.bitmapImageRepForCachingDisplay(in: picture.bounds) else { exit(1) }
  picture.cacheDisplay(in: picture.bounds, to: image)
  let rendered = DispatchTime.now().uptimeNanoseconds
  guard let png = image.representation(using: .png, properties: [:]) else { exit(1) }
  do { try png.write(to: URL(filePath: CommandLine.arguments[index + 1])) } catch { exit(1) }
  print(String(format: "First offscreen content %.1f ms", Double(rendered - began) / 1e6))
  exit(0)
}
#endif
let app = NSApplication.shared
if CommandLine.arguments.contains("--hidden-self-test") {
  app.setActivationPolicy(.prohibited)
  Task { @MainActor in
    do {
      #if FOX_STORE
        try await checkStore()
      #else
        try await checkDirect()
      #endif
      exit(0)
    }
    catch { print(error); exit(1) }
  }
  app.run()
  exit(1)
}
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
