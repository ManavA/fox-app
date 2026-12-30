import AppKit
import FoxKit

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
let delegate = Launcher()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
