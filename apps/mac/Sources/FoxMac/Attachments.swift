import AppKit
@preconcurrency import AVFoundation
import FoxKit
import UniformTypeIdentifiers

struct Attachment: Codable, Sendable, Equatable {
  struct LegacyFile: Codable, Sendable, Equatable {
    let upload: FoxKit.Attachment?
    let environmentID: String?
  }

  let name: String
  var text = ""
  var bytes: Data?
  var legacyFile: LegacyFile? = nil
  var terminalContext: TerminalMessageContext.Record?
  var pastedLines: Int?
  var deviceScreenshot: Bool?
  var data: Data { bytes ?? Data((terminalContext?.text ?? text).utf8) }
  enum PreviewKind { case image, audio, file }
  var previewKind: PreviewKind {
    if mime.hasPrefix("image/") { return .image }
    if mime.hasPrefix("audio/") { return .audio }
    return .file
  }
  var mime: String {
    if let upload = legacyFile?.upload { return upload.mimeType }
    if let source = CGImageSourceCreateWithData(data as CFData, nil),
      let type = CGImageSourceGetType(source)
    {
      let identifier = type as String
      let standard = [
        "public.png": "image/png", "public.jpeg": "image/jpeg", "com.compuserve.gif": "image/gif",
        "org.webmproject.webp": "image/webp", "public.heic": "image/heic",
      ]
      return standard[identifier] ?? UTType(identifier)?.preferredMIMEType ?? "image/unknown"
    }
    let type = UTType(filenameExtension: (name as NSString).pathExtension)
    return type?.conforms(to: .image) == true
      ? "application/octet-stream" : type?.preferredMIMEType ?? "application/octet-stream"
  }

  static func isFolder(_ url: URL) -> Bool {
    let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .isPackageKey])
    return values?.isDirectory == true && values?.isPackage != true
  }

  func scaledImage(maximum: Int = 2000, resize: Bool = true) -> Self {
    let limit = 10_485_760
    guard let bytes, bytes.count <= 50 * 1024 * 1024, resize || bytes.count > limit,
      let source = CGImageSourceCreateWithData(bytes as CFData, nil),
      CGImageSourceGetCount(source) == 1,
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = properties[kCGImagePropertyPixelWidth] as? Int,
      let height = properties[kCGImagePropertyPixelHeight] as? Int
    else { return self }
    let originalEdge = max(width, height)
    guard originalEdge > maximum && resize || bytes.count > limit else { return self }
    let original = CGImageSourceGetType(source).flatMap { UTType($0 as String) }
    let base = resize ? min(maximum, originalEdge) : originalEdge
    let scales = [1.0, 0.75, 0.55]
    var edges = scales.map { max(1, Int((Double(base) * $0).rounded())) }
    if !resize, originalEdge > maximum {
      edges += scales.map { max(1, Int((Double(maximum) * $0).rounded())) }
        .filter { $0 < (edges.last ?? base) }
    }
    func encode(_ image: CGImage, as type: UTType, quality: Double) -> Self? {
      let resized = NSMutableData()
      guard let writer = CGImageDestinationCreateWithData(resized, type.identifier as CFString, 1, nil)
      else { return nil }
      CGImageDestinationAddImage(writer, image,
        [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
      guard CGImageDestinationFinalize(writer), resized.length <= limit else { return nil }
      let label = type == original ? name
        : (name as NSString).deletingPathExtension + "." + (type.preferredFilenameExtension ?? "jpg")
      return Self(name: label, bytes: resized as Data, deviceScreenshot: deviceScreenshot)
    }
    for edge in edges {
      guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceThumbnailMaxPixelSize: edge,
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
      ] as CFDictionary) else { return self }
      if let original, [.jpeg, .png, .webP].contains(original),
        let fitted = encode(image, as: original, quality: 0.92) { return fitted }
      if original != .jpeg, original != .png,
        let fitted = encode(image, as: .png, quality: 1) { return fitted }
      for quality in [0.85, 0.78, 0.68] {
        if let fitted = encode(image, as: .jpeg, quality: quality) { return fitted }
      }
    }
    return self
  }
  static func read(_ urls: [URL], remaining: Int) throws -> [Self] {
    var budget = remaining
    return try urls.map { url in
      let access = url.startAccessingSecurityScopedResource()
      defer { if access { url.stopAccessingSecurityScopedResource() } }
      guard url.isFileURL,
        try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
      else { throw CocoaError(.fileReadUnknown) }
      let handle = try FileHandle(forReadingFrom: url)
      defer { try? handle.close() }
      let data = try handle.read(upToCount: 52_428_801) ?? Data()
      guard !data.isEmpty else { throw AttachmentProblem.empty(url.lastPathComponent) }
      guard data.count <= 52_428_800 else { throw AttachmentProblem.large }
      guard data.count <= budget else { throw AttachmentProblem.total }
      budget -= data.count
      return Self(name: url.lastPathComponent, bytes: data)
    }
  }
}

enum AttachmentProblem: Error, Equatable {
  case large, total, empty(String)

  @MainActor var words: String {
    switch self {
    case .large: NativeStrings.text("This file is larger than 50 MB.")
    case .total: NativeStrings.text("Files can be 80 MB together.")
    case .empty(let name): said("%1$@ is empty.", name)
    }
  }
}

final class PreviewButton: NSButton {
  private var popover: NSPopover?
  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    popover?.appearance = effectiveAppearance
  }
  var saveMarkup: ((Data) -> Bool)?
  var external: URL?
  var fileDrag: FileDrag?
  override func mouseDown(with event: NSEvent) {
    if fileDrag?.begin(from: self, event: event) != true { super.mouseDown(with: event) }
  }
  private var player: AVAudioPlayer?
  var isAudio: Bool { player != nil }
  var data: Data?
  var task: Task<Void, Never>?
  deinit { task?.cancel() }
  let pictureName: String
  private let style: Style
  init(_ name: String, style: Style) {
    pictureName = name
    self.style = style
    super.init(frame: .zero)
    title = name
    toolTip = name
    font = style.font(-2, .medium)
    isBordered = false
    contentTintColor = style.accent
    imagePosition = .imageLeading
    imageScaling = .scaleProportionallyDown
    alignment = .left
    lineBreakMode = .byTruncatingMiddle
    target = self
    action = #selector(preview)
  }
  required init?(coder: NSCoder) { fatalError() }
  func show(_ data: Data) {
    self.data = data
    if let audio = try? AVAudioPlayer(data: data) {
      player = audio
      image = NSImage(systemSymbolName: "play.circle", accessibilityDescription: nil)
      setAccessibilityLabel("Play " + title)
      imageScaling = .scaleNone
      return
    }
    if let source = CGImageSourceCreateWithData(data as CFData, nil),
      let cg = CGImageSourceCreateThumbnailAtIndex(
        source, 0,
        [
          kCGImageSourceThumbnailMaxPixelSize: 1200,
          kCGImageSourceCreateThumbnailFromImageAlways: true,
          kCGImageSourceCreateThumbnailWithTransform: true,
        ] as CFDictionary)
    {
      image = NSImage(cgImage: cg, size: .zero)
    } else {
      image = NSImage(systemSymbolName: "doc", accessibilityDescription: nil)
      imageScaling = .scaleNone
    }
  }
  @objc func preview() {
    if let player {
      if player.isPlaying { player.pause() } else { player.play() }
      return
    }
    if let url = external {
      external = nil
      title = "Loading…"
      task = Task { [weak self] in
        do {
          let session = URLSession(configuration: .ephemeral)
          defer { session.invalidateAndCancel() }
          let (stream, response) = try await session.bytes(from: url)
          guard response.mimeType?.hasPrefix("image/") == true else {
            throw FoxClientError.invalidFrame
          }
          var data = Data()
          for try await b in stream {
            guard data.count < 10_485_760 else { throw FoxClientError.invalidFrame }
            data.append(b)
          }
          self?.title = "Preview"
          self?.show(data)
        } catch {
          self?.external = url
          self?.title = "Retry image"
        }
      }
      return
    }
    guard let data else { return }
    if isPicture { PictureViewer.open(self, style: style); return }
    let pop = NSPopover()
    pop.animates = Motion.enabled
    let vc = NSViewController()
    let v = NSTextView.scrollableTextView()
    let text = v.documentView as? NSTextView
    text?.isEditable = false
    text?.string =
      String(data: data.prefix(65536), encoding: .utf8) ?? title + " • " + String(data.count)
      + " bytes"
    vc.view = v
    vc.view.frame.size = NSSize(width: 480, height: 320)
    pop.contentViewController = vc
    pop.behavior = .transient
    pop.appearance = effectiveAppearance
    popover = pop
    pop.show(relativeTo: bounds, of: self, preferredEdge: .maxY)
  }
}

extension Conversation {
  struct FileTarget {
    let holder: Draft
    let answer: String?
    let queue: String?
    let environment: String?
  }

  var fileTarget: FileTarget? {
    let environment = place.destination?.environmentID ?? place.serverInfo?.environmentID
    if composerRequest.questionActive {
      guard let holder = composerRequest.answerFiles else { return nil }
      return FileTarget(holder: holder, answer: composerRequest.message?.id, queue: nil, environment: environment)
    }
    return FileTarget(holder: fileDraft, answer: nil, queue: draft.queueEdit?.run, environment: environment)
  }

  func intake(_ board: NSPasteboard) -> Bool {
    if let urls = board.readObjects(
      forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty
    {
      add(urls)
      return true
    }
    if let bytes = board.data(forType: .png)
      ?? board.data(forType: .tiff).flatMap({
        NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:])
      })
    {
      append([Attachment(name: "Paste.png", bytes: bytes)])
      return true
    }
    return false
  }
  func add(_ dropped: [URL]) {
    guard let target = fileTarget else { return }
    add(dropped, to: target)
  }

  func add(_ dropped: [URL], to selection: FileTarget) {
    let target = selection.holder
    let folders = dropped.filter(Attachment.isFolder)
    let urls = dropped.filter { !folders.contains($0) }
    if !folders.isEmpty {
      if selection.answer != nil { report?(NativeStrings.text("An answer can carry files, not folders.")) }
      else if place.destination?.local != false {
        let references = folders.map { Self.fileReference($0.standardizedFileURL.path(percentEncoded: false)) }
        insertComposerReference(references.joined(separator: " ") + " ", to: selection)
      } else { report?(NativeStrings.text("Folders can be attached only to chats on this computer.")) }
    }
    guard !urls.isEmpty else { return }
    guard urls.count + target.files.count <= 100 else {
      report?(NativeStrings.text("Choose up to 100 files."))
      return
    }
    target.loadingFiles += 1
    refresh()
    Task {
      do {
        let resize = resizeImageAttachments
        let files = try await Task.detached {
          let files = try Attachment.read(urls, remaining: 83_886_080)
          return files.map { $0.scaledImage(resize: resize) }
        }.value
        let kept = appendPrepared(files, to: target)
        let shown = draft.visible ?? self
        let answerEnded = selection.answer.map { id in !shown.pendingComposerRequests.contains { $0.id == id } } ?? false
        if kept && (answerEnded || selection.queue != nil && draft.queueFiles !== target) {
          recoverPickedFiles(files)
        }
        finishComposerIntake(success: kept, of: target)
      } catch {
        finishComposerIntake(success: false, of: target)
        report?((error as? AttachmentProblem)?.words ?? said("%1$@ could not be read.", urls.map(\.lastPathComponent).joined(separator: ", ")))
      }
    }
  }
  private func recoverPickedFiles(_ files: [Attachment], text: String = "", environment: String? = nil) {
    guard let workspace else { return }
    let origin = Editor.hasSecretReference(text) ? environment : nil
    workspace.composerStash.insert(.init(text: text, files: files, fresh: false, referenceEnvironment: origin), at: 0)
    workspace.changed?()
    report?(NativeStrings.text("Your attachments are in the stash."))
  }

  @discardableResult
  func append(_ values: [Attachment]) -> Bool {
    guard let target = fileTarget else { return false }
    return appendPrepared(values.map { $0.scaledImage(resize: resizeImageAttachments) }, to: target.holder)
  }

  private func appendPrepared(_ values: [Attachment], to target: Draft) -> Bool {
    guard !draft.pendingLaunch else { return false }
    let all = target.files + values
    guard all.count <= 100, all.reduce(0, { $0 + $1.data.count }) <= 83_886_080,
      values.allSatisfy({ $0.data.count <= 10_485_760 || !$0.mime.hasPrefix("image/") })
    else {
      report?("Limit of 100 files, 10 MB per picture and 80 MB total.")
      return false
    }
    target.files = all
    (draft.visible ?? self).startUploads(of: target)
    draft.visible?.refresh()
    return true
  }
  /// The files on screen belong to the answer, to the waiting message that is being edited, or to the next message.
  var fileDraft: Draft {
    composerRequest.answerFiles ?? (draft.queueEdit == nil ? nil : draft.queueFiles) ?? draft
  }

  func showAttachmentMenu() {
    if composerRequest.questionActive { pick(); return }
    attachmentMenu().popUp(positioning: nil, at: .zero, in: attach)
  }

  func attachmentMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let target = fileTarget
    menu.chatAction("Files…", enabled: target != nil) { [weak self] in
      if let target { self?.pick(target: target) }
    }
    if place.destination?.local == true, let target, target.answer == nil {
      menu.chatAction("Folder…") { [weak self] in self?.pickComposerFolder(target: target) }
    }
    if place.canStoreComposerSecret && place.permissions.contains("orchestration:operate"),
      let target, target.answer == nil {
      menu.chatAction("Secret…") { [weak self] in self?.askForComposerSecret(target: target) }
    }
    if savedPrompts != nil {
      menu.chatAction(NativeStrings.text("Saved prompts")) { [weak self] in self?.showSavedPrompts() }
    }
    addTeamItems(to: menu)
    return menu
  }

  func pickComposerFolder(target: FileTarget) {
    guard let window, place.destination?.local == true else { return }
    let panel = NSOpenPanel()
    panel.prompt = "Attach"
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.directoryURL = (existingCheckout?.worktreePath ?? draftProject?.path).map { URL(filePath: $0) }
    target.holder.loadingFiles += 1
    refresh()
    panel.beginSheetModal(for: window) { outcome in
      if outcome == .OK, let folder = panel.url {
        self.insertComposerReference(Self.fileReference(folder.path) + " ", to: target)
      }
      self.finishComposerIntake(success: true, of: target.holder)
    }
  }

  func appendComposerFolder(_ path: String) {
    guard let target = fileTarget else { return }
    insertComposerReference(Self.fileReference(path) + " ", to: target)
  }

  private func insertComposerReference(_ reference: String, to target: FileTarget) {
    guard target.answer == nil else { return }
    let environment = place.destination?.environmentID ?? place.serverInfo?.environmentID
    guard !draft.sending, !draft.pendingLaunch, draft.queueEdit?.run == target.queue,
      target.environment == environment,
      target.queue == nil || draft.queueFiles === target.holder else {
      recoverPickedFiles([], text: reference, environment: target.environment)
      return
    }
    guard !draft.text.contains(reference) else { return }
    let shown = draft.visible ?? self
    let text = [draft.text, reference].filter { !$0.isEmpty }.joined(separator: " ")
    shown.editor.setPrompt(text, style: shown.s)
    shown.textDidChange(Notification(name: NSText.didChangeNotification))
  }

  func askForComposerSecret(target: FileTarget) {
    guard mayReply, let remote = server as? RemoteServer, let window else { return }
    let form = SettingsForm(s, title: "Attach secret", verb: "Add secret")
    form.note("Fox saves the value on the connected computer and puts a reference in the prompt.")
    let name = form.field("Name, for example API_KEY")
    let value = form.field("Secret value", secure: true)
    form.presentAsync(on: window, onClose: { value.stringValue = "" }, saveAsync: { [weak self] in
      let secret = value.stringValue, key = name.stringValue
      guard Self.validComposerSecretName(key), !secret.isEmpty else { return "Enter a name and a secret value." }
      guard let self else { return nil }
      if let replyBlock { return replyBlock }
      target.holder.loadingFiles += 1
      name.isEditable = false
      value.isEditable = false
      refresh()
      defer {
        name.isEditable = true
        value.isEditable = true
      }
      do {
        let file = try await remote.storeComposerSecret(secret, thread: id)
        guard let reference = Self.composerSecretReference(key, file: file) else { throw FoxClientError.invalidFrame }
        insertComposerReference(reference, to: target)
        value.stringValue = ""
        finishComposerIntake(success: true, of: target.holder)
        return nil
      } catch {
        finishComposerIntake(success: false, of: target.holder)
        return "Could not secure the secret. Try again."
      }
    })
  }

  static func validComposerSecretName(_ name: String) -> Bool {
    name.range(of: #"^[A-Za-z_][A-Za-z0-9_]{0,63}$"#, options: .regularExpression) != nil
  }

  func appendComposerSecret(_ name: String, file: String) {
    guard let target = fileTarget, let reference = Self.composerSecretReference(name, file: file) else { return }
    insertComposerReference(reference, to: target)
  }

  private static func composerSecretReference(_ name: String, file: String) -> String? {
    guard validComposerSecretName(name), !file.contains(where: { $0.isNewline || $0 == "`" }) else { return nil }
    return "\(name) (saved in `\(file)`; read it inside commands and never print it)"
  }

  func uploadComposerFile(
    _ index: Int, of holder: Draft? = nil,
    using upload: (Attachment) async throws -> FoxKit.Attachment
  ) async throws -> FoxKit.Attachment {
    let draft = holder ?? draft
    if let uploaded = draft.currentUpload(index) { return uploaded }
    guard draft.files.indices.contains(index) else { throw FoxClientError.invalidFrame }
    let file = draft.files[index]
    if let running = draft.runningUploads.first(where: { $0.file == file }),
      let done = try? await running.task.value { return done }
    do {
      let result: FoxKit.Attachment
      if let legacy = file.legacyFile {
        let environment = place.destination?.environmentID ?? place.serverInfo?.environmentID
        guard let environment, let reference = legacy.upload, legacy.environmentID == environment else {
          throw FoxClientError.rejected("Reattach \(file.name) to send it from this computer.")
        }
        result = reference
      } else {
        result = try await upload(file)
      }
      if draft.files.indices.contains(index), draft.files[index] == file {
        draft.uploadedFiles[index] = result
        draft.uploadDates[result.id] = .now
        draft.failedUploads[index] = nil
      }
      return result
    } catch {
      if draft.files.indices.contains(index), draft.files[index] == file { draft.failedUploads[index] = error.localizedDescription }
      throw error
    }
  }

  func retryComposerFile(_ index: Int, of holder: Draft? = nil, file: Attachment? = nil) {
    let target = holder ?? fileDraft
    guard target.files.indices.contains(index), file.map({ target.files[index] == $0 }) ?? true,
      mayReply, let remote = server as? any TeamServer, target.loadingFiles == 0, !draft.sending,
      !draft.pendingLaunch else { return }
    target.loadingFiles += 1
    refresh()
    Task {
      do {
        _ = try await uploadComposerFile(index, of: target) { file in
          try await remote.upload(name: file.name, mime: file.mime, data: file.data)
        }
        finishComposerIntake(success: true, of: target)
      } catch {
        finishComposerIntake(success: false, of: target)
        report?("Couldn’t upload the attachment. Try again.")
      }
    }
  }

  /// A file of a waiting message is on the server, so its picture comes from there.
  private func loadSent(_ file: FoxKit.Attachment, into button: PreviewButton, picture: Bool) {
    button.image = s.symbol(picture ? "photo" : "doc", size: 14)
    button.imageScaling = .scaleNone
    guard let remote = server as? any ProjectReader else { return }
    button.task = Task { [weak self, weak button] in
      guard let data = try? await remote.asset(["_tag": "attachment", "attachmentId": file.id]), let self, let button else { return }
      button.show(data)
      if picture { button.image = button.image.map { self.square($0, side: Measures.composerPicture) } }
    }
  }

  private func square(_ image: NSImage, side: CGFloat) -> NSImage {
    let shortest = min(image.size.width, image.size.height)
    guard shortest > 0 else { return image }
    let crop = NSRect(x: (image.size.width - shortest) / 2, y: (image.size.height - shortest) / 2,
      width: shortest, height: shortest)
    return NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
      image.draw(in: rect, from: crop, operation: .copy, fraction: 1)
      return true
    }
  }

  func removeComposerFile(_ index: Int, of holder: Draft? = nil, file: Attachment? = nil) {
    let sending = draft.sending, draft = holder ?? fileDraft
    guard draft.files.indices.contains(index), file.map({ draft.files[index] == $0 }) ?? true,
      !sending, !draft.pendingLaunch, draft.loadingFiles == 0 else { return }
    draft.files.remove(at: index)
    draft.uploadedFiles = draft.uploadedFiles.reduce(into: [:]) { result, entry in
      if entry.key != index { result[entry.key > index ? entry.key - 1 : entry.key] = entry.value }
    }
    draft.failedUploads = draft.failedUploads.reduce(into: [:]) { result, entry in
      if entry.key != index { result[entry.key > index ? entry.key - 1 : entry.key] = entry.value }
    }
    refresh()
  }

  private func saveMarkup(_ bytes: Data, at index: Int, replacing original: Attachment, in holder: Draft) -> Bool {
    guard mayReply, !draft.sending, !draft.pendingLaunch, holder.loadingFiles == 0,
      fileDraft === holder, holder.files.indices.contains(index), holder.files[index] == original else { return false }
    var file = original
    if (file.name as NSString).pathExtension.lowercased() != "png" {
      file = Attachment(name: (file.name as NSString).deletingPathExtension + ".png", bytes: bytes)
    } else {
      file.bytes = bytes
      file.legacyFile = nil
    }
    file = file.scaledImage(resize: resizeImageAttachments)
    holder.files[index] = file
    holder.uploadedFiles[index] = nil
    holder.failedUploads[index] = nil
    holder.runningUploads.filter { $0.file == original }.forEach { $0.task.cancel() }
    holder.runningUploads.removeAll { $0.file == original }
    refresh()
    startUploads()
    return true
  }

  func previews() {
    let draft = fileDraft
    files.isHidden = draft.files.isEmpty
    let travelling = draft.files.map(draft.isUploading)
    let hideDevicePreviews = workspace?.p.broadcastMode == true
    let warnsImages = draft === self.draft && isHero && workspace?.owner?.workspaceKey == nil
    guard displayedHolder !== draft || displayed != draft.files
      || displayedFailedUploads != draft.failedUploads || displayedUploads != travelling
      || hidesDevicePreviews != hideDevicePreviews || displayedImageWarning != warnsImages else { return }
    displayedHolder = draft
    hidesDevicePreviews = hideDevicePreviews
    displayedUploads = travelling
    displayed = draft.files
    displayedFailedUploads = draft.failedUploads
    displayedImageWarning = warnsImages
    let doc = Surface()
    let inline = displaysInlineFile
    let side = Measures.composerPicture
    var x: CGFloat = 0
    for (i, file) in displayed.enumerated() {
      let button = PreviewButton(file.title, style: s)
      let hidden = hideDevicePreviews && file.deviceScreenshot == true
      let picture = file.previewKind == .image
      if hidden {
        button.image = s.symbol("eye.slash", size: 14)
        button.isEnabled = false
        button.toolTip = NativeStrings.text("Device screen is hidden.")
      } else if file.bytes == nil, let sent = file.legacyFile?.upload {
        loadSent(sent, into: button, picture: picture)
      } else {
        button.show(file.data)
      }
      let remove = s.button("Remove " + file.title, "xmark") { [weak self] in self?.removeComposerFile(i, of: draft, file: file) }
      var width = side
      if picture {
        if !hidden {
          button.saveMarkup = { [weak self, weak draft] bytes in
            guard let self, let draft else { return false }
            return saveMarkup(bytes, at: i, replacing: file, in: draft)
          }
        }
        button.imagePosition = .imageOnly
        if !hidden { button.image = button.image.map { square($0, side: side) } }
        button.setAccessibilityLabel(hidden ? button.toolTip : file.name)
        button.paint(s.raised, s.corner(Measures.controlRadius))
        button.layer?.masksToBounds = true
        doc.put(button, x, 6, side, side)
        if warnsImages, !hidden {
          let warning = NativeStrings.text("This image may not be saved with the draft.")
          button.toolTip = ScreenMask.plain(file.name) + "\n" + warning
          button.setAccessibilityHelp(warning)
          if let symbol = s.symbol("exclamationmark.triangle.fill", size: 10) {
            let marker = NSImageView(image: symbol)
            marker.contentTintColor = s.text
            marker.paint(s.raised, s.corner(8), s.line)
            marker.setAccessibilityElement(false)
            doc.put(marker, x + 3, side - 13, 16, 16)
          }
        }
        remove.image = s.symbol("xmark", size: 9)
        remove.contentTintColor = s.text
        remove.paint(s.raised, s.corner(9), s.line)
        doc.put(remove, x + side - 12, 0, 18, 18)
      } else {
        button.font = s.font(-2)
        button.contentTintColor = s.text
        button.imageHugsTitle = true
        width = min(file.pastedLines == nil ? 220 : 280, ceil(button.intrinsicContentSize.width) + 44)
        let height: CGFloat = inline ? 22 : 32
        let y: CGFloat = inline ? 0 : 14
        let chip = Surface()
        chip.paint(s.raised, s.corner(Measures.controlRadius), inline ? nil : s.windowLine)
        doc.put(chip, x, y, width, height)
        chip.put(button, 8, 0, width - 36, height)
        remove.image = s.symbol("xmark", size: 10)
        chip.put(remove, width - 26, (height - 22) / 2, 22, 22)
      }
      if travelling[i] {
        let line = UploadLine(s.accent)
        doc.put(line, x + 4, inline ? 20 : side + 2, width - 8, 2)
      }
      if let failure = draft.failedUploads[i] {
        let title = NativeStrings.text(picture ? "Retry image upload" : "Retry upload")
        let retry = s.button(title, "arrow.clockwise") {
          [weak self] in self?.retryComposerFile(i, of: draft, file: file)
        }
        let detail = hidden ? NativeStrings.text("Device screen is hidden.") :
          [file.name, failure].map { ScreenMask.plain($0) }.joined(separator: "\n")
        retry.toolTip = title + "\n" + detail
        retry.setAccessibilityHelp(detail)
        retry.contentTintColor = s.red
        doc.put(retry, x + width + 4, 17, 26, 26)
        width += 30
      }
      x += width + 12
    }
    doc.frame.size = NSSize(width: x, height: inline ? 22 : side + 6)
    files.documentView = doc
    files.drawsBackground = false
    files.hasHorizontalScroller = !displaysInlineFile
    files.autohidesScrollers = true
  }
}
