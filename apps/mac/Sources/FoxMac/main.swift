import AppKit
import FoxKit

let app = NSApplication.shared
let delegate = Application(server: FixtureServer())
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
