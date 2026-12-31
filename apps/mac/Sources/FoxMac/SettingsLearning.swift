import FoxKit

@MainActor
struct LearningPage {
  struct Act {
    let action, label: String
    var disabled = false
  }
  struct Row {
    let id, text: String
    let lines: [String]
    let acts: [Act]
    var thread: String?
  }
  struct Group {
    let title: String
    let rows: [Row]
  }

  let shown, advanced: [Group]
  let pastTasks: String?

  init(_ view: JSONValue) {
    let rules = view["lessons"]?.elements ?? []
    let on = view["mode"]?.string != "off"
    let entries = on ? view["entries"]?.elements ?? [] : []
    let tests = view["tests"]
    let use = Act(action: "use-lesson", label: "Use it")
    func inUse(_ rule: JSONValue) -> Bool { rule["on"]?.bool ?? (rule["disabled"]?.bool != true) }
    func off(_ rule: JSONValue) -> Bool { !inUse(rule) && rule["disabled"]?.bool == true }
    func harmful(_ rule: JSONValue) -> Bool { rule["effect"]?.string == "harmful" }
    func tested(_ rule: JSONValue) -> String { rule["tested"]?.bool == true ? "Tested" : "Not tested" }
    func rule(_ rule: JSONValue, _ lines: [String], _ acts: [Act]) -> Row {
      Row(id: rule["id"]?.string ?? "", text: rule["text"]?.string ?? "",
        lines: [NativeStrings.format("From a failed check in %@", rule["project"]?.string ?? "")]
          + (rule["source"]?.string == "repository" ? ["Contains a file name from the project"] : []) + lines,
        acts: acts, thread: rule["threadId"]?.string)
    }
    func removed(_ rows: [JSONValue]) -> [Row] {
      rows.map { item in
        rule(item, (harmful(item) ? ["Its check failed more often with it."] + Self.uses(item) : [])
          + (item["removing"]?.bool == true ? ["Its copy in FoxDB goes when FoxDB is available."] : []),
          [use, Act(action: "forget-lesson", label: "Clear")])
      }
    }
    var kept = Set<String>(), seen = Set<[String]>()
    for entry in entries where entry["status"]?.string == "kept" {
      if seen.insert([entry["projectId"]?.string ?? "", entry["name"]?.string ?? ""]).inserted {
        kept.insert(entry["id"]?.string ?? "")
      }
    }
    let allowed = tests?["allowed"]?.bool == true
    let keep = Act(action: "keep", label: "Use it"), leave = Act(action: "dismiss", label: "Leave")
    let undo = Act(action: "undo", label: "Undo")
    func change(_ entry: JSONValue, _ acts: [Act]) -> Row {
      let name = entry["name"]?.string ?? ""
      var lines = [entry["removed"]?.string.map { NativeStrings.format("Before: %@", $0) }, entry["added"]?.string.map { NativeStrings.format("After: %@", $0) }]
        .compactMap { $0 } + Self.proof(entry)
      if entry["status"]?.string == "waiting", allowed, let reason = view["unavailable"]?.string {
        lines.append(Self.unavailable[reason] ?? reason)
      }
      return Row(id: entry["id"]?.string ?? "", text: entry["summary"]?.string.map { name + ": " + $0 } ?? name,
        lines: lines, acts: acts)
    }
    let live = entries.filter { $0["status"]?.string != "dismissed" }
    let suggested = live.filter {
      $0["writer"]?.bool != true && ["ready", "waiting"].contains($0["status"]?.string)
    }
    let changed = live.filter { $0["writer"]?.bool != true && kept.contains($0["id"]?.string ?? "") }
    let front = Set((suggested + changed).compactMap { $0["id"]?.string })
    shown = [
      Group(title: "Suggested rules", rows: rules.filter { !inUse($0) && $0["disabled"]?.bool != true }.map {
        rule($0, [tested($0)], [use, Act(action: "disable-lesson", label: "Forget")])
      }),
      Group(title: "Rules in use", rows: rules.filter(inUse).map {
        rule($0, [tested($0)] + Self.uses($0), [Act(action: "disable-lesson", label: "Undo")])
      }),
      Group(title: "Turned off by Fox", rows: removed(rules.filter { off($0) && harmful($0) })),
      Group(title: "Suggested skill changes", rows: suggested.map { entry in
        let id = entry["id"]?.string
        let blocked = view["requestedId"]?.string == id || view["unavailable"]?.string != nil
          || tests?["local"]?.bool == true && view["localModel"]?.string == nil
        let trial = allowed && entry["status"]?.string == "waiting"
          ? [Act(action: "try", label: "Try it", disabled: blocked)] : []
        return change(entry, [keep] + trial + [leave])
      }),
      Group(title: "Changed skills", rows: changed.map { change($0, [undo]) }),
    ].filter { !$0.rows.isEmpty }
    advanced = [
      Group(title: "Removed rules", rows: removed(rules.filter { off($0) && !harmful($0) })),
      Group(title: "Past tests", rows: Self.family(live.filter { !front.contains($0["id"]?.string ?? "") }).map { entry in
        let status = entry["status"]?.string
        return change(entry, status == "ready" ? [keep, leave] : status == "waiting" ? [leave]
          : kept.contains(entry["id"]?.string ?? "") ? [undo] : [])
      }),
    ].filter { !$0.rows.isEmpty }
    pastTasks = tests?["pastTasks"]?.number.map {
      NativeStrings.format("Tasks to test with: %1$@ from past work, %2$@ with made-up faults.", String(Int($0)), String(Int(tests?["madeUpTasks"]?.number ?? 0)))
    } ?? "Fox has not counted tasks to test with yet."
  }

  private static func family(_ entries: [JSONValue]) -> [JSONValue] {
    let ids = Set(entries.compactMap { $0["id"]?.string })
    func branch(_ entry: JSONValue) -> [JSONValue] {
      [entry] + entries.filter { $0["parentId"]?.string == entry["id"]?.string }.flatMap(branch)
    }
    return entries.filter { $0["parentId"]?.string.map { !ids.contains($0) } ?? true }.flatMap(branch)
  }

  private static func uses(_ rule: JSONValue) -> [String] {
    guard let uses = rule["uses"], uses != .null else { return [] }
    func number(_ key: String) -> Int { Int(uses[key]?.number ?? 0) }
    return [NativeStrings.format("Chats that used it and ran the check: %@", String(number("given"))),
      rule["effect"]?.string == "insufficient" ? "Too early to tell"
        : NativeStrings.format("The check failed in %1$@ of %2$@ chats with it, and in %3$@ of %4$@ without it.", String(number("givenFailures")), String(number("given")), String(number("heldOutFailures")), String(number("heldOut")))]
  }

  private static func proof(_ entry: JSONValue) -> [String] {
    let status = entry["status"]?.string ?? "", verdict = entry["verdict"]?.string
    func number(_ value: JSONValue?, _ key: String) -> Int { Int(value?[key]?.number ?? 0) }
    var lines: [String] = []
    if ["undone", "reverted", "reverting"].contains(status) { lines.append("Undone") }
    else if status == "superseded" { lines.append("Superseded") }
    else if verdict == "refused" { lines.append("Refused") }
    else if verdict == "not-proven" { lines.append("No clear gain") }
    else if verdict == "costs-more" { lines.append("Costs more") }
    else if status == "ready" || status == "tested" { lines.append("Passed") }
    else if verdict != "kept" { lines.append("Not tested") }
    let writer = entry["writer"]?.bool == true
    if status == "waiting", !writer, let size = entry["examSize"]?.number, size < 8 {
      lines.append(NativeStrings.format("Tasks to test with: %@. A test needs 8.", String(Int(size))))
    }
    if let problem = entry["problem"]?.string {
      lines.append(NativeStrings.format("The last test could not run: %@", NativeStrings.text(problems[problem] ?? problem)))
    }
    let measure = entry["measure"]
    let decided = number(measure, "of") > 0
    if decided {
      let count = number(measure, "count"), of = number(measure, "of"), without = number(measure, "without")
      let percent = number(measure, "percent")
      switch measure?["by"]?.string {
      case "result": lines.append(NativeStrings.format("Solved %1$@ of %2$@ tasks with it, %3$@ without it", String(count), String(of), String(without)))
      case "habit": lines.append(NativeStrings.format("Kept to it in %1$@ of %2$@ tasks, and in %3$@ without it", String(count), String(of), String(without)))
      default: lines.append(verdict == "not-proven" ? "Same result, no clear difference in work"
        : NativeStrings.format(percent > 0 ? "Same result with %1$@%% more work in %2$@ of %3$@ tasks"
          : "Same result with %1$@%% less work in %2$@ of %3$@ tasks", String(abs(percent)), String(count), String(of)))
      }
    }
    let total = number(entry, "total"), after = number(entry, "candidate"), before = number(entry, "baseline")
    if total > 0 {
      if writer { lines.append(NativeStrings.format("%1$@ of %2$@ children passed", String(after), String(total))) }
      else if let source = entry["testedOn"]?.string {
        lines.append(NativeStrings.format(source == "past" ? "Tested on past work: %1$@ of %2$@" : "Tested on made-up faults: %1$@ of %2$@", String(after), String(total)))
        if !decided { lines.append(NativeStrings.format("Without it: %1$@ of %2$@", String(before), String(total))) }
      } else { lines.append(NativeStrings.format("%1$@ of %2$@ checks before, %3$@ of %2$@ after", String(before), String(total), String(after))) }
    }
    if entry["uncheckable"]?.bool == true {
      lines.append("Cannot be tested further: Fox cannot see whether agents keep to it.")
    }
    return lines
  }

  private static let unavailable = [
    "platform": "Learning needs macOS or Linux.", "bubblewrap": "Bubblewrap is unavailable.",
    "mac-sandbox": "The macOS sandbox is unavailable.", "node": "Node.js is unavailable for checks.",
    "trial-storage": "Trial storage is unavailable.", "codex-setup": "Learning needs the default Codex setup.",
    "codex-sign-in": "Learning needs a Codex subscription sign-in.",
    "codex-usage": "Codex usage limits are unavailable.",
  ]
  private static let problems = [
    "agent-missing": "Codex is not installed.", "agent-settings": "This computer has shared Codex settings.",
    "sign-in": "Codex is not signed in.", "usage-limit": "The Codex usage limit is reached.",
    "agent-failed": "Codex stopped with an error.", "agent-timeout": "Codex reached the time limit.",
    "sandbox": "The sandbox could not start.", "packages": "The project's packages could not be used.",
    "tools": "A program for the tests is missing.", "checkout": "Git could not prepare the files.",
    "judge-timeout": "The tests took too long.", "judge-silent": "The tests gave no result.",
  ]
}
