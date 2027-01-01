import AppKit
import FoxKit

extension Settings {
  /// What failed or took long inside Fox, each with the ID that finds it in the logs.
  func traceRows(_ host: HostPage) {
    let rows = host.rows, method = "server.getTraceDiagnostics"
    rows.section("Failures and slow steps")
    if let reason = host.failure(method) { return host.unavailable("Could not read the traces", reason) }
    guard let answer = host.answer(method) else { return rows.item("Reading the traces…") }
    func time(_ value: JSONValue?) -> String {
      let milliseconds = value?.number ?? 0
      let units: Set<Duration.UnitsFormatStyle.Unit> = milliseconds < 1000 ? [.milliseconds] : [.minutes, .seconds]
      let short = milliseconds >= 1000 && milliseconds < 10_000
      return Duration.milliseconds(milliseconds)
        .formatted(.units(allowed: units, width: .narrow, fractionalPart: .show(length: short ? 1 : 0)).locale(NativeStrings.locale))
    }
    func count(_ key: String) -> String { String(Int(answer[key]?.number ?? 0)) }
    rows.item("Since the logs began", NativeStrings.format("%1$@ failed, %2$@ took longer than %3$@",
      count("failureCount"), count("slowSpanCount"), time(answer["slowSpanThresholdMs"])))
    if answer["partialFailure"]?["value"]?.bool == true {
      rows.item("Some trace files could not be read.")
    } else if answer["error"]?["value"] != nil {
      rows.item("Could not read the traces")
    }
    func list(_ key: String, _ title: String, _ detail: @escaping (JSONValue) -> String) {
      let entries = answer[key]?.elements ?? []
      guard !entries.isEmpty else { return }
      host.fold(title) {
        for entry in entries {
          let name = entry["name"]?.string ?? "", trace = entry["traceId"]?.string ?? ""
          rows.item(name, detail(entry), details: [settingsRelativeDate(entry["endedAt"]?.string)].compactMap { $0 },
            controls: [host.button("Copy ID", for: name) { SourceList.copy(trace) }])
        }
      }
    }
    list("latestFailures", "Latest failures") { ($0["cause"]?.string ?? "") + " · " + time($0["durationMs"]) }
    list("slowestSpans", "Slowest steps") { time($0["durationMs"]) }
  }
}
