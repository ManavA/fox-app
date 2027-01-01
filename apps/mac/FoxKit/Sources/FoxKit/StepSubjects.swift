import Foundation

/// One of Fox's own tools, known by its name in every agent's spelling.
enum FoxTool {
  static let names = Set("""
    link_pull_request link_pull_requests unlink_pull_request unlink_pull_requests list_thread_pull_requests
    watch_pull_request unwatch_pull_request write_pull_request_guides read_pull_request_guide list_issues
    read_issue create_issue comment_on_issue set_issue_state link_issue unlink_issue list_thread_issues
    pull_request_read pull_request_list pull_request_create pull_request_update pull_request_respond
    pull_request_review ci_logs ci_rerun pull_request_merge orchestrator_capabilities delegate_task
    task_status task_cancel schedule_task list_scheduled_tasks update_scheduled_task delete_scheduled_task
    request_secret create_threads t3_thread_start t3_thread_list t3_thread_read t3_thread_send
    t3_thread_wait t3_workflow_stop t3_background_wait t3_thread_interrupt t3_thread_force_stop
    t3_worktree_handoff t3_worktree_commit t3_worktree_status preview_status preview_open preview_navigate
    preview_dialog preview_snapshot preview_compare preview_act preview_click preview_press preview_type
    preview_hover preview_select preview_drag preview_upload preview_scroll preview_resize preview_evaluate
    preview_wait_for preview_set_appearance preview_recording_start preview_recording_stop computer_apps
    computer_look computer_act computer_task device_list device_open device_screenshot device_close
    run_scheduled_task_now t3_queue t3_pending_request t3_workflow t3_submit_output t3_queue_list
    t3_queue_read t3_queue_edit t3_queue_cancel t3_queue_reorder t3_queue_promote_to_steer
    t3_pending_request_list t3_pending_request_read t3_pending_request_respond t3_thread_configuration
    t3_thread_configure t3_thread_transfer t3_thread_fork t3_thread_merge_back t3_thread_search
    t3_thread_transfers t3_thread_organize t3_thread_group t3_thread_update t3_worktree_list t3_preview_list
    t3_preview_close t3_terminal_list t3_terminal_open t3_terminal_read t3_terminal_type t3_swarm
    t3_terminal_wait t3_environment_read t3_thread_handoff t3_environment_links t3_environment_link
    t3_environment_unlink t3_environment_preferences_update t3_theme_read t3_theme_set t3_widget_set
    t3_widget_list t3_widget_delete t3_mcp_servers_read t3_mcp_server_update t3_thread_launch
    t3_thread_import t3_project_list t3_project_read t3_project_create t3_project_update t3_project_delete
    t3_project_clone t3_attachment_prepare_upload t3_attachment_discard t3_thread_send_attachments
    html_preview html_render send_to_user t3_feedback tool_search
    """.split(whereSeparator: \.isWhitespace).map(String.init))
  private static let servers: Set = ["t3-code", "t3_code", "t3code", "t3-code-direct", "t3_code_direct"]
  private static let done = Pattern(#"\s+(?:complete|completed)\s*$"#)
  private static let mcp = Pattern("^mcp__(.+?)__(.+)$")
  private static let space = Pattern(#"^(?:t3[-_]code[-_]direct|t3-code|t3_code|t3code)(?:[.:/]|\s*·\s*)(.+)$"#)
  private static let prefixed = Pattern(#"^(?:mcp[-_]{1,2})?t3[-_ ]?code(?:__|[-_.:/ ])(.+)$"#)

  static func id(_ tool: String?) -> String? {
    guard let tool else { return nil }
    let label = done.replace(tool, "").trimmed
    if let parts = mcp.groups(label), let server = parts[1], let name = parts[2] {
      return servers.contains(server.lowercased()) && names.contains(name) ? name : nil
    }
    if let name = space.groups(label)?[1] { return names.contains(name) ? name : nil }
    let candidate = prefixed.groups(label)?[1] ?? label
    if names.contains(candidate) { return candidate }
    guard label.lowercased().hasPrefix("t3-code-") else { return nil }
    return names.filter { label.hasSuffix("_" + $0) }.max { $0.count < $1.count }
  }

  /// The tool whose words fit this call: an action tool reads as what it did.
  static func worded(_ tool: String, _ input: [String: JSONValue]) -> String {
    let inner = input["args"]?.record
    func given(_ key: String) -> JSONValue? { [input[key], inner?[key]].lazy.compactMap { $0 == .null ? nil : $0 }.first }
    switch tool {
    case "pull_request_list" where given("query")?.words?.trimmed.isEmpty == false: return "pull_request_search"
    case "t3_mcp_server_update" where input["server"] == .null: return "t3_mcp_server_remove"
    case "t3_thread_configure" where !input.isEmpty && input["modelSelection"] == nil && inner?["modelSelection"] == nil:
      return "t3_thread_configuration"
    case "schedule_task" where given("scheduledTaskId") != nil: return "update_scheduled_task"
    default: break
    }
    guard let action = input["action"]?.words else { return tool }
    let next = switch tool {
    case "preview_act": "preview_" + action
    case "t3_queue", "t3_pending_request": tool + "_" + action
    case "t3_thread_transfer":
      ["fork": "t3_thread_fork", "merge_back": "t3_thread_merge_back", "status": "t3_thread_transfers"][action] ?? tool
    default: tool
    }
    return names.contains(next) ? next : tool
  }

  private static let requestNumber = Pattern(#"/(?:pull|pulls|merge_requests|issues|pull-requests)/([0-9]+)(?:[/?#]|$)"#, [])
  private static let issueKey = Pattern(#"/(?:issue|browse)/([A-Z][A-Z0-9]*-[0-9]+)(?:[/?#]|$)"#, [])

  private static func number(_ input: [String: JSONValue]) -> String? {
    if let found = input["url"]?.words.flatMap({ requestNumber.groups($0)?[1] }) { return "#" + found }
    guard case .number(let value)? = input["number"], value > 0, value.rounded() == value, value < 1e15 else { return nil }
    return "#\(Int(value))"
  }

  static func enteredCommand(_ input: [String: JSONValue]) -> String? {
    guard input["key"]?.words == "enter", let text = input["text"]?.words?.trimmed, !text.isEmpty else { return nil }
    return text
  }

  /// What a call was about: a number, a title or the words looked for. Never a secret's value.
  static func subject(_ tool: String, _ input: [String: JSONValue]) -> String? {
    switch tool {
    case "pull_request_read", "pull_request_update", "pull_request_respond", "pull_request_review", "pull_request_merge",
      "read_pull_request_guide", "ci_logs", "ci_rerun":
      let named = number(input).map { (StepLine.short(input["repository"], 40) ?? "") + $0 }
      let check = tool.hasPrefix("ci_") ? StepLine.short(input["check"], 40) : nil
      let parts = [named, check].compactMap { $0 }
      return parts.isEmpty ? nil : parts.joined(separator: " · ")
    case "link_pull_request", "unlink_pull_request", "watch_pull_request", "unwatch_pull_request":
      return number(input).map { (input["url"]?.words?.contains("/merge_requests/") == true ? "MR " : "PR ") + $0 }
    case "read_issue", "comment_on_issue", "set_issue_state", "link_issue", "unlink_issue":
      if let url = input["url"]?.words { return issueKey.groups(url)?[1] ?? number(input) }
      if case .number(let key)? = input["key"], key.rounded() == key, abs(key) < 1e15 { return "#\(Int(key))" }
      return StepLine.short(input["key"], 40).map { $0.allSatisfy(\.isNumber) ? "#" + $0 : $0 }
    case "list_issues", "pull_request_list", "t3_thread_search", "tool_search": return StepLine.short(input["query"])
    case "pull_request_create", "create_issue", "delegate_task", "schedule_task", "update_scheduled_task",
      "t3_thread_launch", "t3_thread_start", "t3_project_create": return StepLine.short(input["title"])
    case "t3_swarm": return input["action"]?.words == "start" ? StepLine.short(input["title"]) : nil
    case "create_threads":
      let threads = input["threads"]?.entries ?? []
      return StepLine.short(threads.first?.record?["title"]).map { threads.count < 2 ? $0 : $0 + " +\(threads.count - 1)" }
    case "t3_terminal_type": return enteredCommand(input["args"]?.record ?? input)
    case "t3_worktree_commit": return StepLine.short(input["message"])
    case "request_secret": return StepLine.short(input["label"])
    default: return nil
    }
  }
}

/// The name of a Fox tool in any agent's spelling.
package enum FoxStep {
  package static func name(_ tool: String) -> String? { FoxTool.id(tool) }
}

/// What a step was about, for the words that its kind alone does not give.
package enum StepLine: Codable, Equatable, Sendable {
  case fox(tool: String, about: String?)
  case web(query: String?, site: String?)
  case deleted(String)
  case moved(from: String?, to: String)
  case watch(String)
  case toolSearch(String)
  case message(to: String?)
  case stoppedTask
  case image
  case createdChat(String)
  case connected(server: String, tool: String, about: String?)

  /// The first line of a text, short enough to stand in a row.
  static func short(_ value: JSONValue?, _ most: Int = 60) -> String? {
    guard let text = value?.words?.trimmed else { return nil }
    let line = String(text.prefix { !$0.isNewline }).split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return line.isEmpty ? nil : line.cut(most)
  }

  private static func file(_ path: String) -> String {
    path.split { $0 == "/" || $0 == "\\" }.last.map(String.init) ?? path
  }

  private static let mcp = Pattern("^mcp__(.+?)__(.+)$", [])
  private static let dotted = Pattern(#"^([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$"#, [])
  private static let toolPrefix = Pattern("mcp__(?:.+?)__", [])
  private static let machineID = Pattern("^(?=.*[0-9])[A-Za-z0-9_-]{12,}$", [])

  init?(_ item: WireItem) {
    switch item.type {
    case "web_search":
      guard item.title?.has(#"\bgrep\b"#) != true else { return nil }
      let patterns = item.patterns ?? []
      let page = patterns.first.flatMap { $0.trimmed.has("^https?://") ? $0 : nil }
      let site = (page ?? patterns.dropFirst().first { $0.trimmed.has("^https?://") }).map(JSONValue.string)
      self = .web(query: page == nil ? Self.short(patterns.first.map(JSONValue.string)) : nil, site: ComputerWords.host(site))
    case "file_change":
      let change = item.changes?.count == 1 ? item.changes?.first : nil
      guard let path = change?.path ?? item.fileName, !path.isEmpty else { return nil }
      let old = change?.oldPath.flatMap { $0.isEmpty ? nil : $0 }
      switch change?.operation ?? item.operation {
      case "delete", "deleted": self = .deleted(Self.file(path))
      case "move": self = Self.move(old, path)
      case "modify", "modified", "update", "edit":
        guard let old, old != path else { return nil }
        self = Self.move(old, path)
      default: return nil
      }
    case "thread_created":
      guard let title = Self.short(item.title.map(JSONValue.string)) else { return nil }
      self = .createdChat(title)
    case "dynamic_tool":
      let input = item.input?.record ?? [:]
      if let tool = FoxTool.id(item.toolName) {
        self = .fox(tool: FoxTool.worded(tool, input), about: FoxTool.subject(tool, input))
        return
      }
      let wire = item.toolName ?? ""
      switch wire {
      case "Monitor":
        guard let name = Self.short(input["description"]) else { return nil }
        self = .watch(name)
        return
      case "ToolSearch":
        guard let query = input["query"]?.words else { return nil }
        let plain = Self.toolPrefix.replace(query.hasPrefix("select:") ? String(query.dropFirst(7)) : query, "")
        guard let name = Self.short(.string(plain)) else { return nil }
        self = .toolSearch(name)
        return
      case "SendMessage":
        self = .message(to: Self.short(input["to"]).flatMap { Self.machineID.matches($0) ? nil : $0 })
        return
      case "TaskStop":
        self = .stoppedTask
        return
      default: break
      }
      if wire.has(#"(?:^|[._])imagegen$"#) {
        self = .image
        return
      }
      let named = Self.mcp.groups(wire)
      let server = item.toolSource?.kind == "integration" ? item.toolSource?.name
        : named?[1] ?? (item.toolSource == nil ? Self.dotted.groups(wire)?[1] : nil)
      guard let server else { return nil }
      let tool = (named?[2] ?? wire.split(separator: ".").last.map(String.init) ?? wire)
        .replacingOccurrences(of: "_", with: " ").trimmed
      let about = ["q", "query", "target", "path", "name", "title"].lazy.compactMap { key -> String? in
        input[key]?.words?.has("^https?://") == true ? ComputerWords.host(input[key]) : Self.short(input[key])
      }.first ?? ComputerWords.host(input["url"])
      self = .connected(server: server, tool: tool.isEmpty ? wire : tool, about: about)
    default: return nil
    }
  }

  private static func move(_ old: String?, _ path: String) -> Self {
    let name = file(path)
    guard let old else { return .moved(from: nil, to: name) }
    // The same name in another folder: the folder is what changed.
    return .moved(from: file(old), to: file(old) == name ? path : name)
  }
}

/// What a running step is about, as the server sends it for the chat list.
package struct ActivityStep: Decodable, Equatable, Sendable {
  struct Action: Decodable, Equatable, Sendable {
    let kind: String
    let app, site, target, keys: String?
    let count: Int?
  }
  package let kind: String
  package let text, place: String?
  let actions: [Action]?

  package var computerStep: ComputerStep {
    ComputerStep(title: text, actions: (actions ?? []).compactMap { action in
      ComputerAction.Kind(rawValue: action.kind).map {
        ComputerAction($0, place: action.app.map { .init(.app, $0) } ?? action.site.map { .init(.site, $0) },
          target: action.target, keys: action.keys, count: action.count)
      }
    }, place: place.map { .init(.app, $0) }, places: place.map { [.init(.app, $0)] } ?? [])
  }
}

package struct ActivityLine: Decodable, Equatable, Sendable {
  package let threadId, kind, text: String
  package let step: ActivityStep?
  package let at: String
}

extension RemoteServer {
  /// The newest line of each chat that works, also of chats that are not open.
  package func activityLines() -> AsyncThrowingStream<[ActivityLine], Error> {
    decodedStream("orchestration.subscribeActivityLines", [String: String]()) {
      try JSONDecoder().decode(Chunk<[ActivityLine]>.self, from: $0).values
    }
  }

  /// One picture that a step gave back.
  package func stepPicture(chat: ChatID, item: String, index: Int) async throws -> Data {
    struct Asset: Decodable { let relativeUrl: String }
    let resource: JSONValue = .object(["_tag": .string("tool-output-image"), "threadId": .string(chat),
      "itemId": .string(item), "index": .number(Double(index))])
    let asset: Asset = try await read("assets.createUrl", ["resource": resource])
    return try await link.transfer(asset.relativeUrl)
  }
}
