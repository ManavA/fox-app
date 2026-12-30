import AVFoundation
import AppKit
import FoxKit

extension Settings {
  func showVoice(_ rows: SettingsRows) {
    loadFeaturePage(
      rows, section: "Transcription",
      load: { server in
        async let catalog = server.settingsVoiceModels()
        async let cleanup = try? server.settingsCleanupModel()
        return try await (catalog, cleanup)
      }
    ) { settings, rows, server, info in
      settings.voiceContent(rows, server, catalog: info.0, cleanup: info.1)
    }
    if !workspace.connected { voiceDevice(rows) }
  }

  func voiceContent(
    _ rows: SettingsRows, _ server: RemoteServer, catalog: VoiceModelCatalog, cleanup: FoxModel?
  ) {
    voiceModels(rows, server, catalog: catalog)
    voiceCleanup(rows, server, selected: cleanup)
    rows.section("Microphone")
    voiceDevice(rows)
  }

  private func voiceDevice(_ rows: SettingsRows) {
    let microphone = workspace.live ? AVCaptureDevice.default(for: .audio)?.localizedName : "System default"
    let sound = rows.action("Sound settings", for: "microphone") {
      if let url = URL(string: "x-apple.systempreferences:com.apple.Sound-Settings.extension") {
        NSWorkspace.shared.open(url)
      }
    }
    rows.item(
      "Microphone", microphone ?? "No input device available",
      icon: "mic", controls: [sound])
  }

  private func voiceModels(_ rows: SettingsRows, _ server: RemoteServer, catalog: VoiceModelCatalog)
  {
    if catalog.models.isEmpty { rows.item("No models available", icon: "waveform") }
    for model in catalog.models {
      var actions: [NSView] = []
      func action(_ title: String, _ action: VoiceModelAction) -> ActionButton {
        let button = rows.action(title, for: model.name) { [weak self, weak rows] in
          guard let self, let rows else { return }
          let change = {
            self.hostAction(rows) {
              _ = try await server.settingsVoiceModels(action: action, id: model.id)
            }
          }
          if action == .remove {
            confirm(
              "Remove “" + model.name + "”?", message: "You can download it again.",
              action: "Remove",
              perform: change)
          } else {
            change()
          }
        }
        button.isEnabled = canWriteHostSettings()
        return button
      }
      switch model.state {
      case "installed":
        if !model.active { actions.append(action("Use", .select)) }
        actions.append(action("Remove", .remove))
      case "downloading", "verifying": actions.append(action("Cancel", .cancel))
      default: actions.append(action("Download", .download))
      }
      let state = model.active ? "Selected" : model.state.capitalized
      let translation = model.supportsTranslation ? " · Translate" : ""
      let size = Int64(exactly: model.size.rounded()).map {
        ByteCountFormatter.string(fromByteCount: $0, countStyle: .file)
      }
      let subtitle = [model.name, size, state + translation].compactMap { $0 }.joined(separator: " · ")
      rows.item(model.active || catalog.models.count == 1 ? "Model" : model.name, subtitle, controls: actions)
    }
  }

  private func voiceCleanup(_ rows: SettingsRows, _ server: RemoteServer, selected: FoxModel?) {
    rows.section("Cleanup")
    let models = workspace.providers.flatMap { provider in
      provider.models.map { model in
        (
          provider.title + " · " + model.name,
          FoxModel(instanceId: provider.instanceId, model: model.slug)
        )
      }
    }
    let titles = ["Automatic"] + models.map { $0.0 }
    let index =
      models.firstIndex { $0.1.instanceId == selected?.instanceId && $0.1.model == selected?.model }
      .map { $0 + 1 } ?? 0
    let choice = Choice("Cleanup model", titles, titles[index]) { [weak self, weak rows] value in
      guard let self, let rows, let index = titles.firstIndex(of: value) else { return }
      hostAction(rows) {
        try await server.updateSettingsCleanupModel(index == 0 ? nil : models[index - 1].1)
      }
    }
    choice.isEnabled = canWriteHostSettings() && !models.isEmpty
    rows.picker(
      "Cleanup model", choice, state: "Choose a dedicated model for cleaning up dictated text.",
      icon: "text.bubble")
  }
}
