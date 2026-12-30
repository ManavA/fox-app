#if !FOX_STORE
  import AppKit
  import ApplicationServices
  import ScreenCaptureKit

  @MainActor final class NativeSnapshots {
    private weak var app: Application?
    private var global: Any?
    private var local: Any?
    private var armed = true
    private var capturing = false

    deinit {
      MainActor.assumeIsolated {
        if let global { NSEvent.removeMonitor(global) }
        if let local { NSEvent.removeMonitor(local) }
      }
    }

    func configure(_ app: Application) {
      self.app = app
      if app.workspace.p.snapShotEnabled != true {
        if let global {
          NSEvent.removeMonitor(global)
          self.global = nil
        }
        if let local {
          NSEvent.removeMonitor(local)
          self.local = nil
        }
        armed = true
        return
      }
      guard app.workspace.live else { return }
      if global == nil {
        global = NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged) { [weak self] event in
          MainActor.assumeIsolated { self?.changedFlags(event.modifierFlags) }
        }
      }
      if local == nil {
        local = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { [weak self] event in
          self?.changedFlags(event.modifierFlags)
          return event
        }
      }
    }

    private func changedFlags(_ flags: NSEvent.ModifierFlags) {
      let bothShifts = flags.contains(.shift) && flags.rawValue & 0x6 == 0x6
      if bothShifts && armed { capture() }
      armed = !bothShifts
    }

    func capture() {
      guard !capturing, let app, app.workspace.p.snapShotEnabled == true,
        CGPreflightScreenCaptureAccess(), let front = NSWorkspace.shared.frontmostApplication
      else { return }
      let workspace = app.children.first(where: { $0.main.isKeyWindow })?.workspace ?? app.workspace
      let conversation = workspace.focused ?? workspace.primary
      let preferences = workspace.p
      capturing = true
      Task { [weak self, weak conversation, weak workspace] in
        guard let self else { return }
        defer { capturing = false }
        do {
          let content = try await SCShareableContent.excludingDesktopWindows(
            true, onScreenWindowsOnly: true)
          let focused = content.windows.first {
            $0.owningApplication?.processID == front.processIdentifier && $0.windowLayer == 0
              && $0.frame.width > 0 && $0.frame.height > 0
          }
          guard let focused else {
            workspace?.report("There’s no window to capture.")
            return
          }
          if preferences.snapShotPlaySound != false {
            NSSound(named: NSSound.Name(preferences.snapShotSound == "click" ? "Pop" : "Funk"))?
              .play()
          }
          let config = SCStreamConfiguration()
          let scale = min(2, 1800 / max(focused.frame.width, focused.frame.height))
          config.width = max(1, Int(focused.frame.width * scale))
          config.height = max(1, Int(focused.frame.height * scale))
          config.showsCursor = false
          let filter = SCContentFilter(desktopIndependentWindow: focused)
          let image = try await SCScreenshotManager.captureImage(
            contentFilter: filter, configuration: config)
          guard
            let contents = NSBitmapImageRep(cgImage: image).representation(
              using: .png, properties: [:])
          else {
            workspace?.report("Couldn’t encode the snapshot.")
            return
          }
          if preferences.snapShotFlash != false {
            flash(focused.frame, animated: preferences.snapShotAnimations != false)
          }
          if let conversation {
            var files = [Attachment(name: "Window snapshot.png", bytes: contents)]
            if preferences.snapShotIncludeAccessibility == true,
              let text = Self.accessibleText(pid: front.processIdentifier)
            {
              files.append(Attachment(name: "Window text.txt", text: text))
            }
            conversation.append(files)
            conversation.window?.makeKeyAndOrderFront(nil)
            NSApp.activate()
          } else {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setData(contents, forType: .png)
            workspace?.report("Snapshot copied. Open a chat to attach it.")
          }
        } catch { workspace?.report("Couldn’t capture the active window.") }
      }
    }

    private static func accessibleText(pid: pid_t) -> String? {
      guard AXIsProcessTrusted() else { return nil }
      let app = AXUIElementCreateApplication(pid)
      var focused: CFTypeRef?
      guard
        AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &focused)
          == .success,
        let focused, CFGetTypeID(focused) == AXUIElementGetTypeID()
      else { return nil }
      let element = unsafeDowncast(focused, to: AXUIElement.self)
      var value: CFTypeRef?
      if AXUIElementCopyAttributeValue(element, kAXSelectedTextAttribute as CFString, &value)
        != .success
        || (value as? String)?.isEmpty != false
      {
        _ = AXUIElementCopyAttributeValue(element, kAXValueAttribute as CFString, &value)
      }
      return (value as? String).flatMap { $0.isEmpty ? nil : String($0.prefix(16_384)) }
    }

    private func flash(_ frame: CGRect, animated: Bool) {
      guard let origin = NSScreen.screens.first?.frame.maxY else { return }
      let rect = CGRect(
        x: frame.minX, y: origin - frame.maxY, width: frame.width, height: frame.height)
      let panel = NSPanel(
        contentRect: rect, styleMask: [.borderless, .nonactivatingPanel],
        backing: .buffered, defer: false)
      panel.isReleasedWhenClosed = false
      panel.isOpaque = false
      panel.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(0.22)
      panel.ignoresMouseEvents = true
      panel.level = .floating
      panel.orderFrontRegardless()
      if animated {
        NSAnimationContext.runAnimationGroup(
          { context in
            context.duration = 0.23
            panel.animator().alphaValue = 0
          }, completionHandler: { panel.close() })
      } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { panel.close() }
      }
    }
  }

  extension Settings {
    func showSnapshots(_ rows: SettingsRows) {
      let p = workspace.p
      let enabled = p.snapShotEnabled == true
      rows.section("Snapshots")
      snapshotToggle(
        rows, "Enable snapshots", "Capture the active window into a chat draft.",
        \.snapShotEnabled, defaultValue: false, enabled: true)
      let allowed = workspace.live && CGPreflightScreenCaptureAccess()
      let open = rows.action("Open System Settings", for: "Screen Recording") {
        if let url = URL(
          string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        {
          NSWorkspace.shared.open(url)
        }
      }
      rows.item(
        "Screen Recording",
        allowed ? "Allowed" : "Allow Fox to capture windows in System Settings.",
        icon: "rectangle.dashed.badge.record", controls: [open])
      rows.item("Shortcut", "Press both Shift keys together.", icon: "keyboard")
      snapshotToggle(
        rows, "Include app text in snapshots",
        "Include text and controls when the app makes them available.",
        \.snapShotIncludeAccessibility, defaultValue: false, enabled: enabled)
      let sound =
        p.snapShotPlaySound == false
        ? "Off" : p.snapShotSound == "click" ? "Click" : "Whoosh (Default)"
      let picker = Choice("Capture sound", ["Off", "Whoosh (Default)", "Click"], sound) {
        [weak self] name in
        self?.change {
          $0.snapShotPlaySound = name != "Off"
          $0.snapShotSound = name == "Click" ? "click" : "soft-pop"
        }
      }
      picker.isEnabled = enabled
      rows.picker(
        "Capture sound", picker, state: "Choose the sound played when capture starts.",
        icon: "speaker.wave.2")
      snapshotToggle(
        rows, "Flash captured window", "Show a gentle cue on the captured window.",
        \.snapShotFlash, defaultValue: true, enabled: enabled)
      snapshotToggle(
        rows, "Animate snapshots", "Animate captured windows into your draft.",
        \.snapShotAnimations, defaultValue: true, enabled: enabled)
    }

    private func snapshotToggle(
      _ rows: SettingsRows, _ title: String, _ description: String,
      _ key: WritableKeyPath<Preferences, Bool?>, defaultValue: Bool, enabled: Bool
    ) {
      rows.item(
        title, description, icon: "camera.viewfinder",
        controls: [
          SettingsSwitch(title, on: workspace.p[keyPath: key] ?? defaultValue, enabled: enabled) {
            [weak self] value in self?.change { $0[keyPath: key] = value }
          }
        ])
    }
  }
#endif
