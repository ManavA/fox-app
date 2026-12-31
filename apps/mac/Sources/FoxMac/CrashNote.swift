import AppKit

/// Remembers whether Fox ended by itself the last time. Nothing leaves this Mac.
struct CrashNote {
  static let key = "nativeOpenSince"
  let since: Date

  /// Call once at the start. Returns a note when the last run has no clean end.
  static func begin(_ defaults: UserDefaults = .standard, now: Date = .now) -> CrashNote? {
    let earlier = defaults.object(forKey: key) as? Date
    defaults.set(now, forKey: key)
    return earlier.map(CrashNote.init)
  }

  static func end(_ defaults: UserDefaults = .standard) { defaults.removeObject(forKey: key) }

  static var folder: URL {
    FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Logs/DiagnosticReports")
  }

  func report(in folder: URL = CrashNote.folder, program: String = "FoxMac",
    home: String = NSHomeDirectory(), user: String = NSUserName()) -> String? {
    let files = (try? FileManager.default.contentsOfDirectory(at: folder,
      includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
    let newest = files.compactMap { file -> (URL, Date)? in
      guard file.lastPathComponent.hasPrefix(program + "-"), ["ips", "crash"].contains(file.pathExtension),
        let date = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate, date >= since
      else { return nil }
      return (file, date)
    }.max { $0.1 < $1.1 }
    guard let (file, _) = newest, let text = try? String(contentsOf: file, encoding: .utf8) else { return nil }
    return Self.clean(text, home: home, user: user)
  }

  static func clean(_ text: String, home: String, user: String) -> String {
    var text = text
    for path in [home, home.replacingOccurrences(of: "/", with: "\\/")] where home.count > 1 {
      text = text.replacingOccurrences(of: path, with: "~")
    }
    text = text.replacing(/\\?\/(Users|Volumes)\\?\/[^\/\\"\s]+/) { _ in "~" }
    text = text.replacing(/"(crashReporterKey|bootSessionUUID|sleepWakeUUID|incident|incident_id|deviceIdentifierForVendor)"\s*:\s*"[^"]*"/) {
      "\"\($0.output.1)\" : \"\""
    }
    guard user.count > 2 else { return text }
    return text.replacingOccurrences(of: user, with: "user")
  }
}

#if !FOX_STORE
  extension Application {
    /// The words of the line in the sidebar. Nil after a clean end or once it was dismissed.
    var crashLine: String? {
      crashNote == nil ? nil : NativeStrings.text("Fox closed unexpectedly. Your chats are safe.")
    }

    func dismissCrashNote() {
      crashNote = nil
      workspace.needsLayout = true
    }

    func showCrashDetails() {
      guard let crashNote else { return }
      let report = crashNote.report()
      let form = SettingsForm(workspace.s, title: NativeStrings.text("Fox closed unexpectedly"), verb: NativeStrings.text("Done"))
      let field = form.multiline(NativeStrings.text("Report from macOS"),
        value: report ?? NativeStrings.text("macOS did not save a report."))
      field.isEditable = false
      if let report {
        form.block(workspace.s.button(NativeStrings.text("Copy")) { SourceList.copy(report) }, height: 28)
      }
      form.present(on: main) { nil }
      dismissCrashNote()
    }
  }
#endif
