import SwiftUI

struct NewChat: View {
  @Environment(Workspace.self) var app
  @Environment(\.dismiss) var dismiss
  @State private var projectID = ""
  @State private var title = ""
  @State private var refs = [BranchList.Ref]()
  @State private var ref: BranchList.Ref?
  @State private var provider = ""
  @State private var model = ""
  @State private var failure = ""
  @State private var creating = false
  @State private var choosingFolder = false
  @State private var addedProject: Project?
  var projects: [Project] {
    let current = app.state.projects
    guard let addedProject, !current.contains(where: { $0.id == addedProject.id }) else { return current }
    return current + [addedProject]
  }
  var project: Project? { projects.first { $0.id == projectID } }
  var providerModels: [Provider.Model] {
    app.models.first { $0.instanceId == provider }?.models ?? []
  }
  var body: some View {
    NavigationStack {
      Form {
        TextField("Chat title", text: $title)
        Picker("Project", selection: $projectID) {
          ForEach(projects) { p in Text(p.name).tag(p.id) }
        }
        if app.remote != nil {
          Button("Choose a folder…") { choosingFolder = true }
        }
        if !refs.isEmpty {
          Picker("Checkout", selection: $ref) {
            Text("Project folder").tag(BranchList.Ref?.none)
            ForEach(refs, id: \.self) { branch in
              Text(branch.name + (branch.current ? " · current" : " · worktree")).tag(
                Optional(branch))
            }
          }
          if let path = ref?.worktreePath { Text(path).font(.footnote).foregroundStyle(.secondary) }
        }
        Picker("Agent", selection: $provider) {
          ForEach(app.models.filter { !$0.models.isEmpty }, id: \.instanceId) { p in
            Text(p.displayName ?? p.driver).tag(p.instanceId)
          }
        }
        Picker("Model", selection: $model) {
          ForEach(providerModels, id: \.slug) { m in Text(m.name).tag(m.slug) }
        }
        if !failure.isEmpty { Text(failure).foregroundStyle(.red) }
      }
      .navigationTitle("New chat")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Create") { create() }.disabled(creating || project == nil || model.isEmpty)
        }
      }
      .sheet(isPresented: $choosingFolder) {
        PhoneProjectFolder { project in
          addedProject = project
          projectID = project.id
        }
      }
      .onAppear { if projectID.isEmpty { projectID = projects.first?.id ?? "" } }
      .onChange(of: app.models.count, initial: true) {
        provider = app.models.first { !$0.models.isEmpty }?.instanceId ?? ""
      }
      .onChange(of: provider) { model = providerModels.first?.slug ?? "" }
      .task(id: projectID) {
        ref = nil
        refs = []
        guard let project else { return }
        if let server = app.remote {
          let result: BranchList? = try? await server.fetch(
            "vcs.listRefs", ["cwd": project.path, "refKind": "local"])
          if !Task.isCancelled {
            refs = result?.refs.filter { $0.current || $0.worktreePath != nil } ?? []
          }
        } else {
          refs = [.init(name: "main", current: true, worktreePath: project.path)]
        }
      }
    }
  }
  func create() {
    guard let project, let server = app.server else { return }
    creating = true
    let id = UUID().uuidString
    let name = title.isEmpty ? "New chat" : title
    Task {
      defer { creating = false }
      do {
        if let remote = server as? RemoteServer {
          try await remote.create(
            project: project, id: id, title: name, ref: ref,
            model: .init(instanceId: provider, model: model))
        } else {
          try await server.send(.newChat(projectID: project.id, id: id, title: name))
        }
        app.selection = id
        dismiss()
      } catch { failure = error.localizedDescription }
    }
  }
}

private struct PhoneProjectFolder: View {
  @Environment(Workspace.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State private var parent = ""
  @State private var root: String?
  @State private var name = ""
  @State private var startsGit = true
  @State private var makesFolder = false
  @State private var folders: [ServerFolder] = []
  @State private var failure = ""
  @State private var busy = false
  let pick: (Project) -> Void

  private var computerKey: String { app.base?.absoluteString ?? app.label }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Picker("Project folder", selection: $makesFolder) {
            Text("Open a folder").tag(false)
            Text("New folder").tag(true)
          }
          .pickerStyle(.segmented)
        }
        if makesFolder {
          Section {
            TextField("Project name", text: $name)
            Toggle("Start Git", isOn: $startsGit)
          }
        }
        Section {
          TextField("Folder path", text: $parent)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
          ForEach(folders, id: \.fullPath) { folder in
            Button(folder.name) { parent = ProjectFolder.path(in: folder.fullPath, named: "") }
          }
        }
        if !failure.isEmpty { Text(failure).foregroundStyle(.red) }
      }
      .disabled(busy)
      .navigationTitle("Project folder")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
        ToolbarItem(placement: .confirmationAction) {
          Button { Task { await submit() } } label: {
            if makesFolder { Text("Create") } else { Text("Open") }
          }
            .disabled(busy || parent.isEmpty || (makesFolder && name.isEmpty))
        }
      }
      .interactiveDismissDisabled(busy)
      .task {
        if let server = app.remote { root = try? await server.projectFolderRoot() }
        if parent.isEmpty { parent = ProjectFolder.lastPlace(on: computerKey) ?? root ?? "~/" }
      }
      .task(id: parent) {
        folders = []
        guard let server = app.remote, !parent.isEmpty else { return }
        let result = try? await server.browseFolders(parent)
        if !Task.isCancelled { folders = result?.entries ?? [] }
      }
    }
  }

  private func submit() async {
    guard !busy, let server = app.remote else { return }
    if makesFolder, !ProjectFolder.validName(name) {
      failure = String(localized: "Choose a different folder name.")
      return
    }
    let entered = parent.trimmingCharacters(in: .whitespacesAndNewlines)
    let location = entered.hasSuffix("/") || entered.hasSuffix("\\") ? ProjectFolder.parent(of: entered) ?? entered : entered
    let path = makesFolder ? ProjectFolder.path(in: location, named: name) : location
    busy = true
    failure = ""
    defer { busy = false }
    do {
      let project: Project
      if makesFolder {
        root = try await server.projectFolderRoot()
        let result = try await server.createProjectFolder(name, in: location == root ? nil : location, initializeGit: startsGit)
        project = result.project
      } else {
        let listing = try await server.browseFolders(entered)
        guard let folder = listing.projectFolder(for: entered, allowCreation: false) else {
          failure = String(localized: "Folder not found. Enter the full server path.")
          return
        }
        if let known = app.state.projects.first(where: { $0.path == folder.path }) {
          project = known
        } else {
          project = try await server.registerDraftProject(UUID().uuidString, title: folder.name,
            path: folder.path, createRoot: false)
        }
      }
      if let place = ProjectFolder.parent(of: project.path) { ProjectFolder.remember(place, on: computerKey) }
      pick(project)
      dismiss()
    } catch {
      failure = ProjectFolder.message(for: error, path: path, computer: app.label) {
        String(localized: String.LocalizationValue($0))
      }
    }
  }
}

struct Inspector: View {
  @Environment(Workspace.self) var app
  @Environment(\.dismiss) var dismiss
  let chat: Chat
  let timeline: ChatViewState
  @State private var tab = "Changes"
  @State private var report: ReadyReport?
  @State private var query = ""
  @State private var entries = [Memories.Entry]()
  @State private var cursor: Int?
  @State private var error = ""
  @State private var loading = false
  var body: some View {
    NavigationStack {
      List {
        Picker("Inspect", selection: $tab) {
          ForEach(["Changes", "Ready", "Memory"], id: \.self) { Text($0) }
        }.pickerStyle(.segmented)
        if tab == "Changes" {
          let edits = timeline.rows.filter { $0.message.role == .diff }
          if edits.isEmpty { Text("No file edits in this chat.") }
          ForEach(edits) { row in WorkRow(chat: chat.id, row: row.message) }
        } else if tab == "Ready" {
          if let report {
            Section(report.branch ?? "Checkout") {
              LabeledContent("State", value: report.state.capitalized)
              LabeledContent("Tests", value: report.tests.status)
              LabeledContent("Callers", value: report.callers.status)
              LabeledContent("Conflicts", value: report.radar.status)
              LabeledContent("Notes", value: report.notes.status)
            }
          }
        } else {
          TextField("Search project memory", text: $query).submitLabel(.search)
          ForEach(entries, id: \.handle) { entry in
            NavigationLink(entry.title) { MemoryDetail(entry: entry, project: chat.projectID) }
          }
          if cursor != nil { Button("More") { Task { await load(cursor) } } }
          if !loading && entries.isEmpty && error.isEmpty { Text("No matching memories.") }
        }
        if loading { ProgressView() }
        if !error.isEmpty { Text(error).foregroundStyle(.secondary) }
      }.navigationTitle(app.sample ? "Sample project" : "Project")
        .toolbar { Button("Done") { dismiss() } }
        .task(id: [tab, query]) { await load(nil) }
    }
  }
  func load(_ offset: Int?) async {
    error = ""
    if offset == nil {
      entries = []
      cursor = nil
    }
    guard tab != "Changes" else {
      loading = false
      return
    }
    loading = true
    defer { if !Task.isCancelled { loading = false } }
    do {
      if tab == "Ready" {
        if let server = app.remote {
          report = try await server.fetch(
            "fox.ready", ["projectId": chat.projectID, "threadId": chat.id])
        } else {
          let passed = ReadyReport.Check(status: "passed")
          report = ReadyReport(
            state: "ready", branch: "main", callers: passed, tests: passed, radar: passed,
            notes: passed)
        }
      } else {
        try await Task.sleep(for: .milliseconds(250))
        if let server = app.remote {
          struct Search: Encodable {
            let projectId, query: String
            let cursor: Int?
            let view = "memory"
          }
          let result: Memories = try await server.fetch(
            "fox.read",
            Search(projectId: chat.projectID, query: String(query.prefix(200)), cursor: offset))
          try Task.checkCancellation()
          entries += result.entries
          cursor = result.nextCursor
        } else {
          entries = [
            Memories.Entry(
              handle: "g:a", title: "Map zoom anchor", kind: "Decision",
              body: "Keep the coordinate under the pinch fixed. Keyboard zoom uses the map centre.")
          ].filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) }
        }
      }
    } catch {
      if !Task.isCancelled {
        self.error = "Unavailable. Check the project index and Fox on your computer."
      }
    }
  }
}
struct MemoryDetail: View {
  @Environment(Workspace.self) var app
  let entry: Memories.Entry
  let project: String
  @State private var detail = ""
  var body: some View {
    ScrollView { Text(detail).textSelection(.enabled).padding() }.navigationTitle(entry.title)
      .task {
        if let server = app.remote {
          let result: Memories? = try? await server.fetch(
            "fox.read", ["projectId": project, "view": "memory", "reference": entry.handle])
          detail = result?.entries.first?.body ?? "Memory unavailable."
        } else {
          detail = entry.body ?? ""
        }
      }
  }
}
