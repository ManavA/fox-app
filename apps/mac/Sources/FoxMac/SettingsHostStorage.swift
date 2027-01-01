import AppKit
import FoxKit

extension Settings {
  private func size(_ value: JSONValue?) -> String {
    Int64(value?.number ?? 0).formatted(.byteCount(style: .file).locale(NativeStrings.locale))
  }

  /// What the last cleanup did, and on request each thing it removed or kept.
  func cleanupReportRows(_ host: HostPage) {
    let rows = host.rows, method = "server.getStorageCleanupReport"
    if let reason = host.failure(method) { return host.unavailable("Could not read the last cleanup", reason) }
    guard let report = host.answer(method), let counts = report["counts"] else {
      return rows.item("Last run", host.waiting ? "" : "Cleanup hasn't run yet.")
    }
    func count(_ key: String) -> Int { Int(counts[key]?.number ?? 0) }
    let failed = count("failed"), entries = report["entries"]?.elements ?? [], open = hostState.showsCleanup
    rows.item("Last run", NativeStrings.format(failed > 0 ? "%1$@ removed, %2$@ kept, %3$@ failed" : "%1$@ removed, %2$@ kept",
      String(count("removed")), String(count("kept")), String(failed)),
      details: [settingsRelativeDate(report["finishedAt"]?.string),
        report["bytesFreed"] == nil ? nil : NativeStrings.format("%@ freed", size(report["bytesFreed"]))].compactMap { $0 },
      controls: entries.isEmpty ? [] : [host.button(open ? "Hide" : "Show", for: "what was removed") { [weak self] in
        self?.hostState.showsCleanup.toggle()
        self?.redrawHostPage()
      }])
    guard open else { return }
    for entry in entries {
      let path = entry["path"]?.string, kind = entry["kind"]?.string
      let name = kind == "worktree" ? path.map { URL(filePath: $0).lastPathComponent } ?? NativeStrings.text("Folder copies")
        : NativeStrings.text(kind == "logs" ? "Old logs" : "Browser pictures")
      let outcome = entry["outcome"]?.string
      let bytes = entry["bytesFreed"] ?? entry["bytes"]
      rows.item(name, entry["reason"]?.string ?? "",
        details: [entry["threadTitle"]?.string, path, bytes?.number == nil ? nil : size(bytes)].compactMap { $0 },
        status: NativeStrings.text(outcome == "removed" ? "Removed" : outcome == "failed" ? "Failed" : "Kept"))
    }
    if let more = report["omittedCount"]?.number, more > 0 { rows.item(NativeStrings.format("%@ more", String(Int(more)))) }
  }

  /// The database of this computer and the copies that updates left. Both ask before anything goes.
  func databaseRows(_ host: HostPage, on target: SourceTarget) {
    let rows = host.rows, method = "server.getDatabaseStorage", gigabyte = 1_073_741_824.0
    let computer = target.label, id = target.id
    guard let server = target.host,
      host.answer("server.getConfig", on: id)?["environment"]?["capabilities"]?["databaseStorage"]?.bool == true else { return }
    rows.section(NativeStrings.format("Space of Fox on %@", computer))
    let pending = hostState.reclaimingDatabase[id] != nil
    if hostState.reclaimingDatabase[id]?.accepted == true { hostState.polls = true }
    if let reason = host.failure(method, on: id), !pending {
      return host.unavailable("Could not read the space Fox uses", reason)
    }
    guard let storage = host.answer(method, on: id)?.fields, let total = storage["databaseBytes"]?.number else {
      return rows.item(hostState.loaded.contains(id) ? "This computer does not say how much space Fox uses." : "Reading the space Fox uses…")
    }
    let free = storage["reclaimableBytes"]?.number ?? 0
    let able = (storage["incrementalVacuumEnabled"]?.bool == true ? storage["canReclaimIncremental"] : storage["canReclaim"])?.bool == true
    let reason = host.writeBlock("environment:maintain", on: target), worth = free >= gigabyte
    let object = host.environments.count > 1 ? computer : "database"
    var controls: [NSView] = [], note: String? = pending ? "Restarting Fox…" : nil
    if worth, able {
      let minutes = max(1, Int(((total - free) / gigabyte / 2).rounded(.up)))
      controls = [host.button("Give back…", for: object, enabled: !pending, reason: reason) {
        host.confirm(NativeStrings.format("Give back %1$@ on %2$@?", self.size(storage["reclaimableBytes"]), computer),
          NativeStrings.format("Fox on %1$@ stops, rebuilds its database and starts again. It is away for about %2$@ min. Running agents stop.",
            computer, String(minutes)), "Restart and give back") {
          guard self.hostState.reclaimingDatabase[id] == nil else { return }
          self.hostState.reclaimingDatabase[id] = .init(previousFailure: storage["reclaimFailure"]?.string,
            until: .now.addingTimeInterval(Double(minutes + 2) * 60))
          self.redrawHostPage()
          self.hostMutation(rows, refreshOnSuccess: false) {
            do { _ = try await server.projectSettingsRequest("server.reclaimDatabaseSpace", [:]) }
            catch {
              self.hostState.reclaimingDatabase[id] = nil
              throw error
            }
            self.hostState.reclaimingDatabase[id]?.accepted = true
            if rows.superview === self { self.loadHostPage(rows, forced: true) }
          }
        }
      }]
    } else if !pending, worth, let command = storage["compactCommand"]?.string {
      note = "Stop Fox on this computer, then run the copied command there."
      controls = [host.button("Copy command", for: "database") { SourceList.copy(command) }]
    }
    rows.item("Database", NativeStrings.format("%1$@, %2$@ of it is empty", size(storage["databaseBytes"]), size(storage["reclaimableBytes"])),
      details: pending ? [] : [storage["reclaimFailure"]?.string.map { NativeStrings.format("The last attempt failed: %@", $0) }].compactMap { $0 },
      controls: controls, status: note)
    guard let copies = storage["safetyCopies"]?.fields, let count = copies["count"]?.number, count > 0 else { return }
    let old = copies["oldCount"]?.number ?? 0
    rows.item("Copies from before updates", NativeStrings.format("%1$@ copies, %2$@", String(Int(count)), size(copies["bytes"])),
      controls: old == 0 ? [] : [host.button("Remove old copies…", for: host.environments.count > 1 ? computer : "Fox", enabled: !pending,
        destructive: true, reason: reason) {
        host.confirm(NativeStrings.format("Remove %1$@ old copies, %2$@?", String(Int(old)), self.size(copies["oldBytes"])),
          [computer, NativeStrings.text("Fox keeps the newest three and all from the last 14 days. Removed copies cannot be brought back.")].joined(separator: "\n"), "Remove") {
          host.call("server.removeOldSafetyCopies", on: target)
        }
      }], status: old == 0 ? "All of them are recent, so Fox keeps them." : nil)
  }
}
