import AppKit
import FoxKit
import Observation
import SwiftUI

@MainActor @Observable final class ComposerPickerPermissions {
  struct Mode: Identifiable, Equatable {
    let id: Int
    let denial: String?
    var name: String { NewChatChoices.permissionNames[id] }
    var symbol: String { NewChatChoices.permissionSymbols[id] }
  }

  var modes: [Mode] = []
  var selected: Int = 0
  var enabled = false

  var current: Mode? { modes.first { $0.id == selected } }
}

@MainActor struct ComposerModelPicker: View {
  let catalog: [Provider]
  let style: Style
  let choose: (FoxModel) -> Void
  let setUp: () -> Void
  let saveFavorites: (Set<String>) -> Void
  let permissions: ComposerPickerPermissions
  let permissionSection: (@escaping () -> Void) -> NSView
  let remember: (FoxModel) -> FoxModel
  let toggleMultiple: (([FoxModel]) -> Void)?
  @State var multiple: [FoxModel]?
  @State var favorites: Set<String>
  @State var selection: FoxModel?
  @State private var providerID: String?
  @State private var query = ""
  @State private var showingFavorites = false
  @State private var showingPermissions = false
  @State private var hoveredEffort: String?
  @State private var hoveredModel: String?
  var initialHoveredEffort: String? = nil
  var popupWidth: CGFloat = 554
  var popupHeight: CGFloat = 392
  var dismiss: (() -> Void)? = nil
  @State private var resultIndex: Int?
  @State private var effortIndex: Int?
  @State private var searchFocusRequest = 0

  private var compact: Bool { popupWidth < 554 }

  static func size(in viewport: NSSize) -> NSSize {
    let width = min(554, max(240, viewport.width - 12))
    return NSSize(width: width, height: min(width < 554 ? 470 : 392, max(220, viewport.height - 12)))
  }

  private var effortChoices: [(Provider.Option, String, ModelValue)] {
    (selectedModel?.options ?? []).filter { !isFooterOption($0) }.flatMap { option -> [(Provider.Option, String, ModelValue)] in
      if option.type == "boolean" {
        return [(option, "On", .toggle(true)), (option, "Off", .toggle(false))]
      }
      return option.selectableChoices.map { (option, $0.label, .choice($0.id)) }
    }
  }

  private func searchCommand(_ command: Selector, atEnd: Bool) -> Bool {
    switch command {
    case #selector(NSResponder.moveDown(_:)), #selector(NSResponder.moveUp(_:)):
      let delta = command == #selector(NSResponder.moveDown(_:)) ? 1 : -1
      if let effortIndex, !effortChoices.isEmpty {
        self.effortIndex = (effortIndex + delta + effortChoices.count) % effortChoices.count
      } else if !models.isEmpty {
        let start = resultIndex ?? (delta == 1 ? -1 : 0)
        resultIndex = (start + delta + models.count) % models.count
      }
      return true
    case #selector(NSResponder.moveLeft(_:)) where effortIndex != nil:
      effortIndex = nil
      return true
    case #selector(NSResponder.moveRight(_:)) where atEnd:
      if let index = resultIndex, models.indices.contains(index) {
        let (agent, model) = models[index]
        pickModel(agent, model, extend: false)
      }
      guard !effortChoices.isEmpty else { return false }
      effortIndex = effortChoices.firstIndex { option, _, value in
        (selection?.options?.first { $0.id == option.id }?.value ?? option.currentValue) == value
      } ?? 0
      return true
    case #selector(NSResponder.insertNewline(_:)):
      if let index = effortIndex, effortChoices.indices.contains(index), let selection {
        let (option, _, value) = effortChoices[index]
        change(option, to: value, in: selection)
      } else if let index = resultIndex ?? (query.isEmpty ? nil : models.indices.first),
        models.indices.contains(index) {
        let (agent, model) = models[index]
        pickModel(agent, model, extend: NSApp.currentEvent?.modifierFlags.contains(.shift) == true)
      }
      return true
    case #selector(NSResponder.cancelOperation(_:)):
      dismiss?()
      return dismiss != nil
    default:
      return false
    }
  }

  private var provider: Provider? {
    catalog.first { $0.instanceId == (providerID ?? selection?.instanceId) } ?? catalog.first
  }

  private var selectedModel: Provider.Model? {
    provider.flatMap { agent in
      agent.models.first { agent.instanceId == selection?.instanceId && $0.slug == selection?.model }
    }
  }

  private var models: [(Provider, Provider.Model)] {
    if showingFavorites || !query.isEmpty {
      return catalog.flatMap { agent in
        agent.models.filter {
          (!showingFavorites || favorites.contains(key(agent, $0))) &&
            (query.isEmpty || $0.name.localizedStandardContains(query) || $0.slug.localizedStandardContains(query)
              || agent.title.localizedStandardContains(query))
        }.map { (agent, $0) }
      }
    }
    return provider.map { agent in agent.models.map { (agent, $0) } } ?? []
  }

  private func key(_ agent: Provider, _ model: Provider.Model) -> String {
    agent.instanceId + "\u{1f}" + model.slug
  }

  @Environment(\.displayScale) private var displayScale

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 10)
    VStack(spacing: 0) {
      columns
      Divider()
      HStack {
        if let model = selectedModel, let selection {
          let speed = model.options.first { $0.id == "serviceTier" && $0.type == "select" }
            ?? model.options.first { $0.id == "fastMode" && $0.type == "boolean" }
          if let speed { speedControl(speed, selection) }
          if let ultracode = model.options.first(where: { $0.id == "ultracode" && $0.type == "boolean" }) {
            ultracodeControl(ultracode, selection)
          }
        }
        Spacer()
        if let current = permissions.current {
          Button { showingPermissions.toggle() } label: {
            HStack(spacing: 6) {
              Image(systemName: current.symbol)
              Text(current.name)
              Image(systemName: "chevron.up").font(.system(size: 9))
            }
            .font(.system(size: 12))
            .foregroundStyle(Color(nsColor: style.muted))
            .padding(.horizontal, 7)
            .frame(height: 28)
            .background(showingPermissions ? Color(nsColor: style.hover) : .clear,
              in: RoundedRectangle(cornerRadius: 5))
          }
          .buttonStyle(.plain)
          .disabled(!permissions.enabled)
          .accessibilityLabel("Permissions: " + current.name)
          .fixedSize()
          .popover(isPresented: $showingPermissions, arrowEdge: .bottom) {
            ComposerPermissionSection(makeSection: { permissionSection { showingPermissions = false } })
              .id(permissions.selected)
              .frame(width: 298, height: 202)
          }
        }
      }
      .padding(.horizontal, 12)
      .frame(height: 44)
    }
    .frame(width: popupWidth, height: popupHeight)
    .font(.system(size: 14, weight: .regular))
    .foregroundStyle(Color(nsColor: style.text))
    .background(Color(nsColor: style.dark ? style.panel : style.canvas), in: shape)
    .clipShape(shape)
    .overlay { shape.strokeBorder(Color(nsColor: style.windowLine), lineWidth: 1 / max(1, displayScale)) }
    .onAppear { hoveredEffort = initialHoveredEffort }
    .onChange(of: query) { _, value in
      resultIndex = value.isEmpty || models.isEmpty ? nil : 0
      effortIndex = nil
    }
  }

  private var columns: some View {
    HStack(alignment: .top, spacing: 0) {
      providerRail
      Divider()
      if compact {
        VStack(spacing: 0) {
          modelList
          Divider()
          effortList
        }
        .frame(minWidth: 0, maxWidth: .infinity)
      } else {
        modelList.frame(width: 315)
        Divider()
        effortList.frame(width: 193)
      }
    }
  }

  private var providerRail: some View {
    VStack(spacing: 8) {
      ScrollView {
        VStack(spacing: 4) {
          Button {
            showingFavorites = true
            resetSearch()
          } label: {
            Image(systemName: "star.fill").frame(width: 32, height: 32)
              .background(showingFavorites ? Color(nsColor: style.hover) : .clear,
                in: RoundedRectangle(cornerRadius: 6))
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Favorites")
          Divider()
          ForEach(catalog, id: \.instanceId) { agent in
            Button {
              providerID = agent.instanceId
              if let active = multiple?.first(where: { $0.instanceId == agent.instanceId }) { selection = active }
              showingFavorites = false
              resetSearch()
            } label: {
              Image(nsImage: agent.icon(style))
                .resizable().scaledToFit().frame(width: 16, height: 16)
                .frame(width: 32, height: 32)
                .overlay(alignment: .trailing) {
                  if agent.instanceId == provider?.instanceId && !showingFavorites {
                    Capsule().fill(Color(nsColor: style.accent)).frame(width: 2, height: 20)
                  }
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(agent.title)
            .accessibilityAddTraits(agent.instanceId == provider?.instanceId ? .isSelected : [])
            .help(agent.title)
          }
        }
      }
      Button(action: setUp) {
        Image(systemName: "plus").frame(width: 32, height: 28)
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Set up another agent")
    }
    .padding(.vertical, 7)
    .frame(width: 44)
  }

  private func resetSearch() {
    query = ""
    resultIndex = nil
    effortIndex = nil
    searchFocusRequest += 1
  }

  private var modelList: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        Image(systemName: "magnifyingglass").foregroundStyle(Color(nsColor: style.muted))
        ComposerModelSearch(query: $query, style: style, focusRequest: searchFocusRequest,
          command: searchCommand)
          .frame(height: 17)
      }
      .padding(.bottom, 5)
      Rectangle().fill(Color(nsColor: style.accent).opacity(0.65)).frame(height: 1)
        .padding(.bottom, 5)
      ScrollViewReader { reader in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 2) {
            if models.isEmpty {
              Text(showingFavorites && query.isEmpty ? "No favorites yet" : "No models found")
                .foregroundStyle(.secondary).padding(8)
            }
            ForEach(Array(models.enumerated()), id: \.offset) { index, entry in
              let (agent, model) = entry
              let identifier = key(agent, model)
              let selected = multiple?.contains { $0.pickerKey == identifier } ?? (selection?.pickerKey == identifier)
              HStack(spacing: 5) {
                modelChoice(agent, model, selected: selected, index: index)
                Button {
                  if favorites.remove(identifier) == nil { favorites.insert(identifier) }
                  saveFavorites(favorites)
                } label: {
                  Image(systemName: favorites.contains(identifier) ? "star.fill" : "star")
                    .foregroundStyle(Color(nsColor: style.muted))
                    .opacity(selected || hoveredModel == identifier || favorites.contains(identifier) ? 1 : 0)
                    .frame(width: 22, height: 31)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(favorites.contains(identifier) ? "Remove favorite" : "Add favorite")
                if index < 9 {
                  Text("⌘\(index + 1)").font(.caption2.monospaced())
                    .foregroundStyle(Color(nsColor: style.muted))
                    .padding(.horizontal, 4).padding(.vertical, 2)
                    .background(Color(nsColor: style.hover), in: RoundedRectangle(cornerRadius: 4))
                    .padding(.trailing, 4)
                }
              }
              .padding(.horizontal, 4)
              .background((resultIndex == nil && selected) || (effortIndex == nil && resultIndex == index)
                ? Color(nsColor: style.panel.mixed(toward: style.text, amount: 0.08)) : .clear,
                in: RoundedRectangle(cornerRadius: 4))
              .id(index)
              .onHover { over in
                if over { hoveredModel = identifier }
                else if hoveredModel == identifier { hoveredModel = nil }
              }
            }
          }
        }
        .onChange(of: resultIndex) { _, value in
          if let value { reader.scrollTo(value) }
        }
      }
    }
    .padding(10)
  }

  private var effortList: some View {
    ScrollViewReader { reader in
      ScrollView {
        VStack(alignment: .leading, spacing: 3) {
          if let model = selectedModel, let selection {
            ForEach(model.options.filter { !isFooterOption($0) }, id: \.id) { option in
              let title = option.role == "reasoning" || option.id == "effort" ? "Reasoning" : option.label
              HStack {
                Text(title)
                Spacer()
                Text(model.name).lineLimit(1)
              }
              .font(.system(size: 13)).foregroundStyle(Color(nsColor: style.muted))
              Divider().padding(.top, 8).padding(.bottom, 11)
              if option.type == "boolean" {
                choice("On", value: .toggle(true), option: option, selection: selection)
                choice("Off", value: .toggle(false), option: option, selection: selection)
              } else {
                ForEach(option.selectableChoices, id: \.id) {
                  choice($0.label, value: .choice($0.id), option: option, selection: selection)
                }
              }
            }
          }
        }
        .padding(10)
      }
      .onChange(of: effortIndex) { _, index in
        guard let index, effortChoices.indices.contains(index) else { return }
        let (option, title, _) = effortChoices[index]
        reader.scrollTo(option.id + ":" + title)
      }
    }
  }

  private func pickModel(_ agent: Provider, _ model: Provider.Model, extend: Bool) {
    providerID = agent.instanceId
    let next = remember(FoxModel(instanceId: agent.instanceId, model: model.slug))
    if let toggleMultiple, extend {
      var selected = multiple ?? [selection].compactMap { $0 }
      if let index = selected.firstIndex(where: { $0.pickerKey == next.pickerKey }) {
        if selected.count > 1 { selected.remove(at: index) }
      } else {
        selected.append(next)
      }
      multiple = selected.count > 1 ? selected : nil
      let focused = selected.first { $0.pickerKey == next.pickerKey } ?? selected.first
      selection = focused
      providerID = focused?.instanceId
      toggleMultiple(selected)
    } else {
      let current = selection?.pickerKey == next.pickerKey ? selection ?? next : next
      multiple = nil
      selection = current
      choose(current)
    }
  }

  private func modelChoice(_ agent: Provider, _ model: Provider.Model, selected: Bool, index: Int) -> some View {
    let button = Button {
      pickModel(agent, model, extend: NSApp.currentEvent?.modifierFlags.contains(.shift) == true)
    } label: {
      HStack(spacing: 6) {
        Image(nsImage: agent.icon(style, model: model.slug))
          .resizable().scaledToFit().frame(width: 14, height: 14)
          .accessibilityHidden(true)
        Text(model.name).lineLimit(1)
        if selected { Image(systemName: "checkmark").font(.system(size: 11)).accessibilityHidden(true) }
        Spacer(minLength: 0)
      }
      .frame(height: 31)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
    .help(toggleMultiple == nil ? model.name : "Shift-click to select multiple models")
    return button.keyboardShortcut(index < 9 ? KeyboardShortcut(KeyEquivalent(Character(String(index + 1))),
      modifiers: .command) : nil)
  }

  private func isFooterOption(_ option: Provider.Option) -> Bool {
    ["serviceTier", "fastMode", "ultracode"].contains(option.id)
  }

  struct SpeedChoice: Equatable {
    let label: String
    let id: ModelValue
    let fast: Bool
    let help: String?
  }

  static func speedChoices(_ option: Provider.Option) -> [SpeedChoice] {
    if option.type == "boolean" {
      return [.init(label: "Standard", id: .toggle(false), fast: false, help: nil),
        .init(label: "Fast", id: .toggle(true), fast: true, help: nil)]
    }
    return option.selectableChoices.map {
      let fast = $0.id != "default" && (["fast", "ultrafast", "priority"].contains($0.id)
        || ["Fast", "Ultrafast"].contains($0.label))
      return .init(label: $0.label, id: .choice($0.id), fast: fast, help: $0.description)
    }
  }

  private func speedControl(_ option: Provider.Option, _ selection: FoxModel) -> some View {
    let saved = selection.options?.first { $0.id == option.id }?.value
    let choices = Self.speedChoices(option)
    let current = saved ?? (option.type == "boolean" ? .toggle(false) : option.currentValue ?? choices.first?.id)
    return HStack(spacing: 0) {
      ForEach(Array(choices.enumerated()), id: \.offset) { _, speed in
        Button {
          change(option, to: speed.id, in: selection)
        } label: {
          HStack(spacing: 4) {
            if speed.fast { Image(systemName: "bolt").accessibilityHidden(true) }
            Text(speed.label)
          }
          .padding(.horizontal, 7)
          .frame(height: 26)
          .background(current == speed.id ? Color(nsColor: style.pressed) : .clear,
            in: RoundedRectangle(cornerRadius: 5))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(current == speed.id ? .isSelected : [])
        .help(speed.help ?? speed.label)
      }
    }
    .font(.system(size: 12))
    .padding(2)
    .background(Color(nsColor: style.panel.mixed(toward: style.text, amount: 0.12)),
      in: RoundedRectangle(cornerRadius: 7))
    .accessibilityElement(children: .contain)
    .accessibilityLabel(option.label)
  }

  private func ultracodeControl(_ option: Provider.Option, _ selection: FoxModel) -> some View {
    let current = selection.options?.first { $0.id == option.id }?.value ?? option.currentValue
    let enabled = current == .toggle(true)
    return Button {
      change(option, to: .toggle(!enabled), in: selection)
    } label: {
      Label(option.label, systemImage: "point.3.connected.trianglepath.dotted")
        .padding(.horizontal, 7)
        .padding(.vertical, 4)
        .background(Color(nsColor: enabled ? style.pressed : style.panel.mixed(toward: style.text, amount: 0.18)),
          in: RoundedRectangle(cornerRadius: 6))
    }
    .font(.system(size: 12))
    .buttonStyle(.plain)
    .accessibilityAddTraits(enabled ? .isSelected : [])
  }

  private func change(_ option: Provider.Option, to value: ModelValue, in selection: FoxModel) {
    let settings = (selection.options ?? []).filter { $0.id != option.id }
    let next = FoxModel(instanceId: selection.instanceId, model: selection.model,
      options: settings + [ModelSetting(option.id, value)])
    self.selection = next
    if let toggleMultiple, let multiple {
      let updated = multiple.map { $0.pickerKey == next.pickerKey ? next : $0 }
      self.multiple = updated
      toggleMultiple(updated)
    } else {
      choose(next)
    }
  }

  private func choice(_ title: String, value: ModelValue, option: Provider.Option, selection: FoxModel)
    -> some View
  {
    let current = selection.options?.first { $0.id == option.id }?.value ?? option.currentValue
    let focused = effortIndex.flatMap { effortChoices.indices.contains($0) ? effortChoices[$0] : nil }
    let highlighted = (focused?.0.id == option.id && focused?.2 == value)
      || (hoveredEffort ?? initialHoveredEffort) == title
    return Button {
      change(option, to: value, in: selection)
    } label: {
      HStack {
        Text(title)
        Spacer()
        if current == value { Image(systemName: "checkmark").font(.system(size: 11)).accessibilityHidden(true) }
      }
      .padding(.horizontal, 6)
      .frame(height: 31)
      .background(highlighted
        ? Color(nsColor: style.panel.mixed(toward: style.text, amount: 0.09)) : .clear,
        in: RoundedRectangle(cornerRadius: 4))
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(current == value ? .isSelected : [])
    .id(option.id + ":" + title)
    .onHover { over in
      if over { hoveredEffort = title }
      else if hoveredEffort == title { hoveredEffort = nil }
    }
  }
}

private struct ComposerPermissionSection: NSViewRepresentable {
  let makeSection: () -> NSView

  func makeNSView(context: Context) -> NSView { makeSection() }
  func updateNSView(_ view: NSView, context: Context) {}
}


private struct ComposerModelSearch: NSViewRepresentable {
  @SwiftUI.Binding var query: String
  let style: Style
  let focusRequest: Int
  let command: (Selector, Bool) -> Bool

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeNSView(context: Context) -> NSTextField {
    let field = NSTextField()
    field.isBezeled = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.font = style.font(-1)
    field.textColor = style.text
    field.placeholderAttributedString = NSAttributedString(string: "Search models…",
      attributes: [.font: style.font(-1), .foregroundColor: style.muted])
    field.setAccessibilityLabel("Search models")
    field.delegate = context.coordinator
    return field
  }

  func updateNSView(_ field: NSTextField, context: Context) {
    let coordinator = context.coordinator
    coordinator.parent = self
    if field.stringValue != query { field.stringValue = query }
    if coordinator.focusRequest != focusRequest {
      coordinator.focusRequest = focusRequest
      DispatchQueue.main.async { [weak field] in
        guard let field, let window = field.window else { return }
        window.makeFirstResponder(field)
      }
    }
  }

  final class Coordinator: NSObject, NSTextFieldDelegate {
    var parent: ComposerModelSearch
    var focusRequest: Int?
    init(_ parent: ComposerModelSearch) { self.parent = parent }

    func controlTextDidChange(_ notification: Notification) {
      if let field = notification.object as? NSTextField { parent.query = field.stringValue }
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
      guard !textView.hasMarkedText() else { return false }
      let range = textView.selectedRange()
      return parent.command(selector, range.length == 0 && range.location == textView.string.utf16.count)
    }
  }
}
