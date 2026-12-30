import AppKit
import FoxKit
import SwiftUI

@MainActor struct ComposerModelPicker: View {
  let catalog: [Provider]
  let style: Style
  let choose: (FoxModel) -> Void
  let setUp: () -> Void
  @State var selection: FoxModel?
  @State private var providerID: String?
  @State private var query = ""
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
    guard query.isEmpty else {
      return catalog.flatMap { agent in
        agent.models.filter {
          $0.name.localizedStandardContains(query) || $0.slug.localizedStandardContains(query)
            || agent.title.localizedStandardContains(query)
        }.map { (agent, $0) }
      }
    }
    return provider.map { agent in agent.models.map { (agent, $0) } } ?? []
  }

  var body: some View {
    HStack(alignment: .top, spacing: 0) {
      VStack(spacing: 8) {
        ScrollView {
          VStack(spacing: 4) {
            ForEach(catalog, id: \.instanceId) { agent in
              Button {
                providerID = agent.instanceId
                query = ""
              } label: {
                Image(nsImage: agent.icon(style))
                  .resizable().scaledToFit().frame(width: 16, height: 16)
                  .frame(width: 32, height: 32)
                  .background(agent.instanceId == provider?.instanceId
                    ? Color(nsColor: style.hover) : .clear, in: RoundedRectangle(cornerRadius: 6))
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
      .frame(width: 43)
      Divider()
      VStack(alignment: .leading, spacing: 6) {
        TextField("Search models…", text: $query)
          .textFieldStyle(.roundedBorder)
          .focused($searchFocused)
          .accessibilityLabel("Search models")
          .padding(.bottom, 3)
        ScrollView {
          VStack(alignment: .leading, spacing: 2) {
            if models.isEmpty { Text("No matching models").foregroundStyle(.secondary).padding(8) }
            ForEach(Array(models.enumerated()), id: \.offset) { _, entry in
              let (agent, model) = entry
              let selected = selection?.instanceId == agent.instanceId && selection?.model == model.slug
              Button {
                providerID = agent.instanceId
                let next = (selected ? selection : nil)
                  ?? FoxModel(instanceId: agent.instanceId, model: model.slug)
                selection = next
                choose(next)
              } label: {
                HStack(spacing: 8) {
                  Image(nsImage: agent.icon(style, model: model.slug))
                    .resizable().scaledToFit().frame(width: 14, height: 14)
                    .accessibilityHidden(true)
                  Text(model.name).lineLimit(1)
                  if selected { Image(systemName: "checkmark").accessibilityHidden(true) }
                  Spacer(minLength: 0)
                }
                .padding(.horizontal, 6)
                .frame(height: 29)
                .background(selected ? Color(nsColor: style.hover) : .clear,
                  in: RoundedRectangle(cornerRadius: 6))
              }
              .buttonStyle(.plain)
              .accessibilityAddTraits(selected ? .isSelected : [])
            }
          }
        }
      }
      .padding(10)
      .frame(width: 307)
      Divider()
      ScrollView {
        VStack(alignment: .leading, spacing: 8) {
          if let model = selectedModel, let selection {
            ForEach(model.options, id: \.id) { option in
              let title = option.role == "reasoning" || option.id == "effort" ? "Reasoning" : option.label
              Text(title).font(.callout).foregroundStyle(.secondary)
              Divider()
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
      .frame(width: 184)
    }
    .foregroundStyle(Color(nsColor: style.text))
    .background(Color(nsColor: style.panel))
    .frame(width: 536, height: 364)
    .onAppear { searchFocused = true }
  }

  private func choice(_ title: String, value: ModelValue, option: Provider.Option, selection: FoxModel)
    -> some View
  {
    let current = selection.options?.first { $0.id == option.id }?.value ?? option.currentValue
    return Button {
      let settings = (selection.options ?? []).filter { $0.id != option.id }
      let next = FoxModel(instanceId: selection.instanceId, model: selection.model,
        options: settings + [ModelSetting(option.id, value)])
      self.selection = next
      choose(next)
    } label: {
      HStack {
        Text(title)
        Spacer()
        if current == value { Image(systemName: "checkmark").accessibilityHidden(true) }
      }
      .padding(.horizontal, 6)
      .frame(height: 27)
      .background(current == value ? Color(nsColor: style.hover) : .clear, in: RoundedRectangle(cornerRadius: 6))
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(current == value ? .isSelected : [])
  }
}
