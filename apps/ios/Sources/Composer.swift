import PhotosUI
import SwiftUI

struct Camera: UIViewControllerRepresentable {
  let picked: (UIImage?) -> Void
  class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    let parent: Camera
    init(_ parent: Camera) { self.parent = parent }
    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.picked(nil) }
    func imagePickerController(
      _ picker: UIImagePickerController,
      didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
    ) { parent.picked(info[.originalImage] as? UIImage) }
  }
  func makeCoordinator() -> Coordinator { Coordinator(self) }
  func makeUIViewController(context: Context) -> UIImagePickerController {
    let controller = UIImagePickerController()
    controller.sourceType = .camera
    controller.delegate = context.coordinator
    return controller
  }
  func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
}

struct Composer: View {
  @Environment(Workspace.self) var app
  let chat: Chat
  @State private var photo: PhotosPickerItem?
  @State private var image: UIImage?
  @State private var camera = false
  @State private var busy = false
  @Environment(\.dynamicTypeSize) var typeSize
  @FocusState private var focus: Bool
  var active: Bool { chat.status == .working || chat.activeRunID != nil }
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if let image {
        Button {
          self.image = nil
        } label: {
          HStack {
            Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: 72, maxHeight: 72)
            Label("Remove photo", systemImage: "xmark.circle")
          }
        }
      }
      TextField(
        "Message",
        text: Binding(get: { app.drafts[chat.id] ?? "" }, set: { app.drafts[chat.id] = $0 }),
        axis: .vertical
      )
      .lineLimit(1...(typeSize.isAccessibilitySize ? 3 : 7)).focused($focus).textFieldStyle(
        .roundedBorder)
      HStack(spacing: 4) {
        PhotosPicker(selection: $photo, matching: .images) {
          Label("Choose photo", systemImage: "photo").frame(minWidth: 44, minHeight: 44)
        }
        if UIImagePickerController.isSourceTypeAvailable(.camera) {
          Button("Camera", systemImage: "camera") { camera = true }
        }
        Menu {
          ForEach(app.models, id: \.instanceId) { provider in
            Section(provider.displayName ?? provider.driver) {
              ForEach(provider.models, id: \.slug) { model in
                Button(model.name) {
                  Task {
                    await app.send(
                      .selectModel(
                        chat.id, .init(instanceId: provider.instanceId, model: model.slug)))
                  }
                }
              }
            }
          }
        } label: {
          Label(chat.model?.model ?? "Model", systemImage: "cpu").labelStyle(.titleAndIcon)
            .lineLimit(1).accessibilityLabel("Choose model")
        }
        Spacer(minLength: 0)
        if active {
          Button("Stop", systemImage: "stop.circle.fill", role: .destructive) {
            Task { await app.send(.stop(chat.id)) }
          }
          if let run = chat.activeRunID {
            Button("Steer", systemImage: "arrow.triangle.turn.up.right.circle") {
              submit(.steer(runID: run))
            }.disabled(empty)
          }
        }
        Button(
          active ? "Queue" : "Send",
          systemImage: active ? "text.badge.plus" : "arrow.up.circle.fill"
        ) { submit(active ? .queue : .immediate) }
        .keyboardShortcut(.return, modifiers: .command).disabled(empty)
      }.labelStyle(.iconOnly).font(.title3).buttonStyle(KeyStyle()).dynamicTypeSize(
        ...DynamicTypeSize.xxxLarge)
      if busy { ProgressView("Sending…") }
    }.padding().background(.bar).disabled(busy || !app.ready)
      .task(id: photo) {
        guard let item = photo else { return }
        do {
          guard let data = try await item.loadTransferable(type: Data.self),
            let source = UIImage(data: data)
          else { throw FoxClientError.invalidFrame }
          image = await source.byPreparingThumbnail(ofSize: CGSize(width: 1800, height: 1800))
        } catch { app.problem = "The photo couldn’t be loaded." }
        photo = nil
      }
      .fullScreenCover(isPresented: $camera) {
        Camera { picked in
          camera = false
          if let picked {
            Task {
              image = await picked.byPreparingThumbnail(ofSize: CGSize(width: 1800, height: 1800))
            }
          }
        }
      }
  }
  var empty: Bool {
    image == nil
      && (app.drafts[chat.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }
  func submit(_ mode: Delivery) {
    guard !busy, !empty else { return }
    busy = true
    let generation = app.generation
    let text = app.drafts[chat.id] ?? ""
    Task {
      defer { busy = false }
      do {
        var files = [Attachment]()
        if let image {
          guard let data = image.jpegData(compressionQuality: 0.8) else {
            throw FoxClientError.invalidFrame
          }
          if let server = app.remote, let base = app.base {
            files = [try await server.upload(data, base: base)]
          } else {
            files = [
              Attachment(
                type: .image, id: UUID().uuidString, name: "Photo.jpg", mimeType: "image/jpeg",
                sizeBytes: data.count)
            ]
          }
        }
        guard generation == app.generation else { return }
        if await app.send(.deliver(chat.id, text: text, attachments: files, mode: mode)) {
          app.drafts[chat.id] = ""
          image = nil
        }
      } catch { app.problem = "Couldn’t send the photo. Check the connection and image size." }
    }
  }
}

private struct KeyStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
      .foregroundStyle(configuration.role == .destructive ? Color.red : Color.accentColor).opacity(
        configuration.isPressed ? 0.5 : 1)
  }
}
