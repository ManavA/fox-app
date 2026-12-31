import AppKit
import FoxKit

extension SourceControlScope {
  func inheritance(
    _ key: String, title: String, field: String? = nil, fallback: JSONValue,
    relatedFields: [String] = [], apply: ((JSONValue, String) -> Void)? = nil, display: @escaping (JSONValue) -> String
  ) -> NSView? {
    let selected = targets.filter { group == nil || !projects($0).isEmpty }
    guard !selected.isEmpty, selected.allSatisfy({ configs[$0.id] != nil }) else { return nil }
    func value(_ settings: [String: JSONValue], _ project: String?) -> JSONValue {
      let effective = SourceControlSettingsValues.value(key, project: project, in: settings)
      if let field { return effective?.fields[field] ?? fallback }
      return effective ?? fallback
    }
    let fields = (field.map { [$0] } ?? []) + relatedFields
    func isOverridden(_ settings: [String: JSONValue], _ project: String) -> Bool {
      let override = ProjectSettingsValues.overrides(project, in: settings)[key]
      if !fields.isEmpty {
        let inherited = SourceControlSettingsValues.value(key, project: nil, in: settings)?.fields ?? [:]
        let current = SourceControlSettingsValues.value(key, project: project, in: settings)?.fields ?? [:]
        return fields.contains { override?.fields[$0] != nil && current[$0] != inherited[$0] }
      }
      return override != nil
    }
    let effective = values(key, field: field, default: fallback)
    let relatedMixed = relatedFields.contains { field in
      let values = values(key, field: field, default: .null)
      return values.contains { $0 != values.first }
    }
    let mixed = relatedMixed || effective.contains { $0 != effective.first }
    let summary = mixed ? "Mixed across selected environments" : group != nil
      ? (hasOverride(key) ? "Overridden for this project" : "Inherited from environment")
      : (effective.first == fallback ? "Built-in default" : "Set on the environment")
    let button = page.workspace.s.button("", "square.3.layers.3d") {}
    button.image = button.image?.withSymbolConfiguration(.init(pointSize: 10, weight: .regular))
    button.contentTintColor = mixed ? page.workspace.s.amber : page.workspace.s.muted
    button.setAccessibilityLabel(summary + ". Show where this value comes from")
    button.toolTip = summary
    button.run = { [weak button, weak page, weak rows] in
      guard let button, let page, let rows else { return }
      let scope = SourceControlScope(page: page, rows: rows, targets: selected, configs: configs, group: group)
      let style = page.workspace.s
      let panel = NSPopover()
      panel.animates = Motion.enabled
      let controller = NSViewController()
      let content = NSStackView()
      content.orientation = .vertical
      content.alignment = .leading
      content.spacing = 7
      content.edgeInsets = NSEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
      @MainActor func line(_ label: String, _ value: String) {
        let full = label + "  ·  " + value
        let compact = full.count > 64 ? String(full.prefix(63)) + "…" : full
        let row = style.label(compact, -2, style.muted)
        row.toolTip = full
        content.addArrangedSubview(row)
      }
      @MainActor func displayed(_ settings: [String: JSONValue], _ project: String?) -> String {
        let description = display(value(settings, project))
        let fields = SourceControlSettingsValues.value(key, project: project, in: settings)?.fields ?? [:]
        let related = relatedFields.compactMap { fields[$0]?.string }.filter { !$0.isEmpty }
        return ([description] + related).joined(separator: " · ")
      }
      content.addArrangedSubview(style.label(title, -1, style.text, .semibold))
      for target in selected {
        let settings = configs[target.id]?.settings ?? [:]
        content.addArrangedSubview(style.label(target.label, -1, style.text, .semibold))
        line("Built-in default", display(fallback))
        line("Environment", displayed(settings, nil))
        let projects = target.shell.projects.filter { project in
          group == nil ? isOverridden(settings, project.id) : scope.projects(target).contains(project.id)
        }
        if group == nil, !projects.isEmpty {
          content.addArrangedSubview(style.label("Overridden by", -2, style.muted))
        }
        for project in projects { line(project.name, displayed(settings, project.id)) }
        if scope.reason(key) == nil {
          if group == nil, !projects.isEmpty {
            content.addArrangedSubview(rows.action(projects.count == 1 ? "Reset it" : "Reset all", for: target.label) { [weak panel] in
              panel?.close()
              scope.save(key, nil, inheritFields: fields, clearing: [target.id: projects.map(\.id)])
            })
          }
          if mixed {
            let sources: [(String, String?)] = group == nil ? [(target.label, nil)] : projects.map { ($0.name, $0.id) }
            for (name, projectID) in sources {
              let current = value(settings, projectID)
              content.addArrangedSubview(rows.action("Apply to all", for: name + " · " + displayed(settings, projectID)) { [weak panel] in
                panel?.close()
                if let apply { apply(current, target.id) }
                else if let field {
                  let full = SourceControlSettingsValues.value(key, project: projectID, in: settings)?.fields ?? [:]
                  let related = full.filter { relatedFields.contains($0.key) }
                  scope.save(key, .object(related.merging([field: current]) { _, value in value }))
                } else { scope.save(key, current) }
              })
            }
          }
        }
      }
      let size = content.fittingSize
      let scroll = NSScrollView()
      scroll.documentView = content
      scroll.hasVerticalScroller = size.height > 450
      scroll.autohidesScrollers = true
      scroll.drawsBackground = false
      content.frame.size = size
      controller.view = scroll
      panel.contentViewController = controller
      panel.contentSize = NSSize(width: max(280, size.width + 16), height: min(450, size.height))
      panel.behavior = .transient
      panel.appearance = style.appearance
      page.sourceControl.inheritancePopover = panel
      panel.show(relativeTo: button.bounds, of: button, preferredEdge: .maxY)
    }
    return button
  }
}
