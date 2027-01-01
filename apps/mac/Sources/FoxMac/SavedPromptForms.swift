import AppKit
import FoxKit

extension SavedPrompt.Place {
  @MainActor var title: String {
    switch self {
    case .project: NativeStrings.text("This project")
    case .shared: NativeStrings.text("Project files")
    case .all: NativeStrings.text("All projects")
    }
  }
}

@MainActor final class SavePromptForm: NSObject, NSTextFieldDelegate {
  private static let places = [SavedPrompt.Place.project, .all, .shared]
  let form: SettingsForm
  let name: NSTextField
  let text: NSTextView
  let place: Choice?
  private let preview: NSTextField
  private let prompts: SavedPrompts
  private let editing: SavedPrompt?
  private let saved: (SavedPrompt) -> Void
  private var seen: SavedPrompt?
  private var busy = false

  init(_ style: Style, _ prompts: SavedPrompts, text words: String, project: String?, editing: SavedPrompt? = nil,
    saved: @escaping (SavedPrompt) -> Void) {
    self.prompts = prompts
    self.editing = editing
    self.saved = saved
    seen = editing
    form = SettingsForm(style, title: editing.map { "/" + $0.name } ?? "Save as prompt")
    if let editing { name = NSTextField(string: editing.name) } else { name = form.field("Name") }
    preview = style.label("", -2, style.muted)
    if editing == nil { form.block(preview, height: 16) }
    text = form.multiline("Text", value: words.trimmingCharacters(in: .whitespacesAndNewlines))
    form.note("Write a name in braces, such as {file}, to be asked for it.")
    if editing == nil, prompts.project != nil, let project {
      let titles = [said("Only in %1$@", project), NativeStrings.text("In all projects"),
        NativeStrings.text("In the project's files, to share with Git")]
      let choice = Choice("Where the prompt is offered", titles, titles[0]) { _ in }
      form.add("Where the prompt is offered", choice, height: 28)
      place = choice
    } else {
      place = nil
    }
    super.init()
    name.delegate = self
    place?.choose = { [weak self] _ in self?.changed() }
    form.finish { [weak self] in
      Task { await self?.save() }
      return ""
    }
  }

  var problem: String { form.problemText }
  var verb: String { form.verbTitle }
  private var prompt: SavedPrompt {
    SavedPrompt(place: editing?.place ?? place.map { Self.places[max(0, $0.indexOfSelectedItem)] } ?? .all,
      name: editing?.name ?? SavedPrompt.name(name.stringValue), text: text.string.trimmingCharacters(in: .whitespacesAndNewlines))
  }

  func controlTextDidChange(_ notification: Notification) { changed() }

  private func changed() {
    let name = prompt.name
    preview.stringValue = name.isEmpty ? "" : "/" + name
    form.verbTitle = NativeStrings.text("Save")
    form.tell("")
  }

  func save() async {
    let prompt = prompt
    guard !busy else { return }
    guard !prompt.name.isEmpty, !prompt.text.isEmpty else { return form.tell(NativeStrings.text("Give the prompt a name and a text.")) }
    guard prompt.text.utf16.count <= SavedPrompt.longest else { return form.tell(NativeStrings.text("This text is too long for a prompt.")) }
    busy = true
    defer { busy = false }
    do {
      let replaces = seen?.name == prompt.name && seen?.place == prompt.place ? seen?.text : nil
      switch try await prompts.save(prompt, replaces: replaces) {
      case .saved:
        form.dismiss()
        saved(prompt)
      case .exists(let text):
        seen = SavedPrompt(place: prompt.place, name: prompt.name, text: text)
        form.verbTitle = NativeStrings.text("Replace")
        form.tell(said("/%1$@ is there already with this text:", prompt.name) + "\n" + String(text.prefix(500)), calm: true)
      }
    } catch {
      form.verbTitle = NativeStrings.text("Save")
      form.tell(error.localizedDescription)
    }
  }

  func present(on window: NSWindow) {
    changed()
    form.show(on: window) { [self] in _ = self }
  }
}

@MainActor final class PromptBlanksForm {
  let form: SettingsForm
  private(set) var fields = [NSTextField]()
  private let prompt: SavedPrompt
  private let take: (String) -> Void

  init(_ style: Style, _ prompt: SavedPrompt, use: @escaping (String) -> Void) {
    self.prompt = prompt
    take = use
    form = SettingsForm(style, title: "/" + prompt.name, verb: "Put into the message")
    form.note(prompt.place.title)
    fields = prompt.blanks.map { form.field($0) }
  }

  func use() {
    let answers = zip(prompt.blanks, fields.map(\.stringValue))
    take(prompt.filled(Dictionary(answers, uniquingKeysWith: { first, _ in first })))
  }

  func present(on window: NSWindow) { form.present(on: window) { [self] in use(); return nil } }
}

final class PromptList: Surface {
  static let rowHeight: CGFloat = 52
  private let style: Style
  private let prompts: SavedPrompts
  private let use: (SavedPrompt) -> Void, edit: (SavedPrompt) -> Void
  private let scroll = OverlayScroll(), content = Surface()
  private let note: NSTextField
  private var items = [(prompt: SavedPrompt, removed: Bool)]()
  var changed: () -> Void = {}
  var report: ((String) -> Void)?

  init(_ style: Style, _ prompts: SavedPrompts, use: @escaping (SavedPrompt) -> Void, edit: @escaping (SavedPrompt) -> Void) {
    self.style = style
    self.prompts = prompts
    self.use = use
    self.edit = edit
    note = NSTextField(wrappingLabelWithString: NativeStrings.text("Loading…"))
    note.font = style.font(-1)
    note.textColor = style.muted
    super.init(frame: .zero)
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = content
    subviews = [scroll, note]
  }
  required init?(coder: NSCoder) { fatalError() }

  var wanted: CGFloat { items.isEmpty ? 40 : min(340, CGFloat(items.count) * Self.rowHeight) }

  func load() async {
    do {
      items = try await prompts.list().map { ($0, false) }
      draw(items.isEmpty ? NativeStrings.text("No saved prompts yet") : nil)
    } catch {
      items = []
      draw(error.localizedDescription)
    }
  }

  private func draw(_ words: String? = nil) {
    note.stringValue = words ?? ""
    note.isHidden = words == nil
    content.subviews = items.enumerated().map { index, item in row(index, item.prompt, removed: item.removed) }
    needsLayout = true
    changed()
  }

  private func row(_ index: Int, _ prompt: SavedPrompt, removed: Bool) -> NSView {
    let row = PromptRow(prompt, removed: removed, style: style)
    func add(_ title: String, _ spoken: String, _ run: @escaping () -> Void) {
      let button = SoftButton(NativeStrings.text(title), .second, style: style, height: 24, action: run)
      button.setAccessibilityLabel(spoken)
      row.addButton(button)
    }
    if removed {
      add("Undo", NativeStrings.text("Undo") + " " + prompt.name) { [weak self] in self?.bringBack(index) }
    } else {
      add("Use", said("Use %1$@", prompt.name)) { [weak self] in self?.use(prompt) }
      add("Edit", said("Edit %1$@", prompt.name)) { [weak self] in self?.edit(prompt) }
      add("Remove", said("Remove %1$@", prompt.name)) { [weak self] in self?.remove(index) }
    }
    return row
  }

  private func remove(_ index: Int) { change(index, removed: true) { try await $0.remove($1) } }

  private func bringBack(_ index: Int) {
    change(index, removed: false) { prompts, prompt in
      if case .exists = try await prompts.save(prompt, replaces: nil) {
        throw FoxClientError.rejected(said("/%1$@ is there already.", prompt.name))
      }
    }
  }

  private func change(_ index: Int, removed: Bool, _ run: @escaping @MainActor (SavedPrompts, SavedPrompt) async throws -> Void) {
    guard items.indices.contains(index) else { return }
    let prompt = items[index].prompt
    Task {
      do {
        try await run(prompts, prompt)
        guard items.indices.contains(index), items[index].prompt == prompt else { return }
        items[index].removed = removed
        draw()
      } catch {
        report?(error.localizedDescription)
      }
    }
  }

  override func layout() {
    super.layout()
    put(note, 0, 8, bounds.width, 24)
    scroll.frame = bounds
    content.frame.size = NSSize(width: bounds.width, height: max(bounds.height, CGFloat(items.count) * Self.rowHeight))
    for (index, row) in content.subviews.enumerated() {
      content.put(row, 0, CGFloat(index) * Self.rowHeight, bounds.width - 4, Self.rowHeight)
    }
  }
}

private final class PromptRow: Surface {
  private let name: NSTextField, place: NSTextField, text: NSTextField
  private var buttons = [NSButton]()

  init(_ prompt: SavedPrompt, removed: Bool, style: Style) {
    name = style.label(removed ? said("/%1$@ removed", prompt.name) : "/" + prompt.name, -1, removed ? style.muted : style.text, .medium)
    place = style.label(removed ? "" : prompt.place.title, -2, style.muted)
    text = style.label(removed ? "" : prompt.text.split(whereSeparator: \.isWhitespace).prefix(60).joined(separator: " "), -2, style.muted)
    super.init(frame: .zero)
    name.lineBreakMode = .byTruncatingMiddle
    text.lineBreakMode = .byTruncatingTail
    subviews = [name, place, text]
  }
  required init?(coder: NSCoder) { fatalError() }
  func addButton(_ button: NSButton) { buttons.append(button); addSubview(button) }

  override func layout() {
    super.layout()
    var right = bounds.width
    for button in buttons.reversed() {
      let wide = ceil(button.intrinsicContentSize.width)
      right -= wide
      put(button, right, 6, wide, 24)
      right -= 6
    }
    let wide = min(ceil(name.fittingSize.width), max(0, right))
    put(name, 0, 8, wide, 18)
    let rest = right - wide - 8
    place.isHidden = rest < 50
    put(place, wide + 8, 9, max(0, rest), 16)
    put(text, 0, 29, bounds.width, 16)
  }
}

extension Conversation {
  static let promptPrefix = "prompt:"
  static func promptValue(_ prompt: SavedPrompt) -> String { promptPrefix + prompt.place.rawValue + ":" + prompt.name }

  /// An older server keeps no prompts, and a device that may only watch sends none.
  var savedPrompts: SavedPrompts? {
    guard online, place.workspaceCapabilities?.savedPrompts == true, place.permissions.contains("orchestration:operate"),
      let host = server as? any ProjectSettingsHost else { return nil }
    return SavedPrompts(host, project: isScratchChat ? nil : draftProject.map { ComputerID.split($0.id).id })
  }

  /// Puts the text where the cursor is, with a space to the words beside it.
  func insertSavedPrompt(_ text: String) {
    guard !draft.sending, !draft.pendingLaunch else { return }
    let range = editor.selectedRange(), words = editor.string as NSString
    func apart(_ place: Int) -> Bool {
      guard place >= 0, place < words.length else { return false }
      return UnicodeScalar(words.character(at: place)).map { !CharacterSet.whitespacesAndNewlines.contains($0) } ?? true
    }
    let value = (apart(range.location - 1) ? " " : "") + text + (apart(NSMaxRange(range)) ? " " : "")
    editor.insertText(NSAttributedString(string: value, attributes: editor.typingAttributes), replacementRange: range)
    window?.makeFirstResponder(editor)
  }

  func use(_ prompt: SavedPrompt, insert: @escaping (String) -> Void) {
    guard !prompt.blanks.isEmpty else { return insert(prompt.text) }
    guard let window else { return }
    PromptBlanksForm(s, prompt, use: insert).present(on: window)
  }

  func savePrompt(_ text: String) {
    guard let savedPrompts, let window else { return }
    SavePromptForm(s, savedPrompts, text: text, project: draftProject?.name) { [weak self] prompt in
      self?.report?(said("Saved as /%1$@", prompt.name))
    }.present(on: window)
  }

  func showSavedPrompts() {
    guard let savedPrompts, let window else { return }
    let form = SettingsForm(s, title: "Saved prompts", verb: "Done")
    let list = PromptList(s, savedPrompts) { [weak self] prompt in
      form.dismiss()
      self?.use(prompt) { self?.insertSavedPrompt($0) }
    } edit: { [weak self] prompt in
      form.dismiss()
      guard let self else { return }
      SavePromptForm(s, savedPrompts, text: prompt.text, project: draftProject?.name, editing: prompt) { [weak self] _ in
        self?.showSavedPrompts()
      }.present(on: window)
    }
    form.block(list, height: list.wanted)
    list.changed = { [weak list, weak form] in if let list { form?.resize(list, to: list.wanted) } }
    list.report = { [weak form] in form?.tell($0) }
    let text = draft.text
    form.second = (text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "New prompt" : "Save this message",
      { [weak self] in self?.savePrompt(text) })
    form.present(on: window) { nil }
    Task { await list.load() }
  }
}
