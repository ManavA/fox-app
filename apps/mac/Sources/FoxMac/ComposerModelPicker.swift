import AppKit
import FoxKit
import SwiftUI

@MainActor struct ComposerModelPicker: View {
  let catalog: [Provider]
  let style: Style
  let choose: (FoxModel) -> Void
  let setUp: () -> Void
  let saveFavorites: (Set<String>) -> Void
  let permissionNames: [String]
  let changePermission: (String) -> Void
  let remember: (FoxModel) -> FoxModel
  let toggleMultiple: (([FoxModel]) -> Void)?
  @State var multiple: [FoxModel]?
  @State var favorites: Set<String>
  @State var permission: String
  @State var selection: FoxModel?
  @State private var providerID: String?
  @State private var query = ""
  @State private var showingFavorites = false
  @State private var hoveredEffort: String?
  @State private var hoveredModel: String?
  var initialHoveredEffort: String? = nil
  @FocusState private var searchFocused: Bool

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
          ForEach(model.options.filter(isFooterOption), id: \.id) { option in
            footerOption(option, selection)
          }
        }
        Spacer()
        Menu {
          ForEach(permissionNames, id: \.self) { name in
            Button {
              permission = name
              changePermission(name)
            } label: {
              if permission == name { Label(name, systemImage: "checkmark") }
              else { Text(name) }
            }
          }
        } label: {
          Label(permission, systemImage: "lock.slash")
            .font(.callout).foregroundStyle(Color(nsColor: style.muted))
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
      }
      .padding(.horizontal, 12)
      .frame(height: 44)
    }
    .frame(width: 554, height: 392)
    .font(.system(size: 14, weight: .regular))
    .foregroundStyle(Color(nsColor: style.text))
    .background(Color(nsColor: style.panel), in: shape)
    .clipShape(shape)
    .overlay { shape.strokeBorder(Color(nsColor: style.windowLine), lineWidth: 1 / max(1, displayScale)) }
    .onAppear { searchFocused = true; hoveredEffort = initialHoveredEffort }
  }

  private var columns: some View {
    HStack(alignment: .top, spacing: 0) {
      VStack(spacing: 8) {
        ScrollView {
          VStack(spacing: 4) {
            Button {
              showingFavorites = true
              query = ""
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
                query = ""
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
      Divider()
      VStack(alignment: .leading, spacing: 6) {
        Label {
          TextField("Search models…", text: $query).textFieldStyle(.plain)
        } icon: {
          Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
        }
          .focused($searchFocused)
          .accessibilityLabel("Search models")
          .padding(.bottom, 3)
        Rectangle().fill(Color(nsColor: style.accent).opacity(0.65)).frame(height: 1)
          .padding(.bottom, 5)
        ScrollView {
          VStack(alignment: .leading, spacing: 2) {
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
              .background(selected ? Color(nsColor: style.panel.mixed(toward: style.text, amount: 0.08)) : .clear,
                in: RoundedRectangle(cornerRadius: 4))
              .onHover { over in
                if over { hoveredModel = identifier }
                else if hoveredModel == identifier { hoveredModel = nil }
              }
            }
          }
        }
      }
      .padding(10)
      .frame(width: 315)
      Divider()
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
              .font(.callout).foregroundStyle(.secondary)
              Divider().padding(.bottom, 14)
              if option.type == "boolean" {
                choice("On", value: .toggle(true), option: option, selection: selection)
                choice("Off", value: .toggle(false), option: option, selection: selection)
              } else {
                ForEach(option.options ?? [], id: \.id) {
                  choice($0.label, value: .choice($0.id), option: option, selection: selection)
                }
              }
            }
          }
        }
        .padding(10)
      }
      .frame(width: 193)
    }
  }

  private func modelChoice(_ agent: Provider, _ model: Provider.Model, selected: Bool, index: Int) -> some View {
    let button = Button {
      providerID = agent.instanceId
      let next = remember(FoxModel(instanceId: agent.instanceId, model: model.slug))
      if let toggleMultiple, NSApp.currentEvent?.modifierFlags.contains(.shift) == true {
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
    } label: {
      HStack(spacing: 6) {
        Image(nsImage: agent.icon(style, model: model.slug))
          .resizable().scaledToFit().frame(width: 14, height: 14)
          .accessibilityHidden(true)
        Text(model.name).lineLimit(1)
        if selected { Image(systemName: "checkmark").accessibilityHidden(true) }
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

  @ViewBuilder private func footerOption(_ option: Provider.Option, _ selection: FoxModel) -> some View {
    let current = selection.options?.first { $0.id == option.id }?.value ?? option.currentValue
    if option.type == "boolean" {
      let enabled = current == .toggle(true)
      Button {
        change(option, to: .toggle(!enabled), in: selection)
      } label: {
        Label(option.label, systemImage: option.id == "ultracode" ? "point.3.connected.trianglepath.dotted" : "bolt")
          .padding(.horizontal, 7)
          .padding(.vertical, 4)
          .background(Color(nsColor: enabled ? style.pressed : style.panel.mixed(toward: style.text, amount: 0.18)), in: RoundedRectangle(cornerRadius: 6))
      }
      .font(.callout)
      .buttonStyle(.plain)
      .accessibilityAddTraits(enabled ? .isSelected : [])
    } else {
      Menu {
        ForEach(option.options ?? [], id: \.id) { value in
          Button(value.label) { change(option, to: .choice(value.id), in: selection) }
        }
      } label: {
        Text(option.options?.first { .choice($0.id) == current }?.label ?? option.label)
      }
      .menuStyle(.borderlessButton)
      .fixedSize()
    }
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
    return Button {
      change(option, to: value, in: selection)
    } label: {
      HStack {
        Text(title)
        Spacer()
        if current == value { Image(systemName: "checkmark").accessibilityHidden(true) }
      }
      .padding(.horizontal, 6)
      .frame(height: 31)
      .background((hoveredEffort ?? initialHoveredEffort) == title
        ? Color(nsColor: style.panel.mixed(toward: style.text, amount: 0.09)) : .clear,
        in: RoundedRectangle(cornerRadius: 4))
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(current == value ? .isSelected : [])
    .onHover { over in
      if over { hoveredEffort = title }
      else if hoveredEffort == title { hoveredEffort = nil }
    }
  }
}
