#if !FOX_STORE
  import AppKit
  import FoxKit

  struct DesktopHandoff: Sendable {
    struct Settings: Decodable, Sendable {
      struct Bounds: Decodable, Sendable {
        let x: Double, y: Double, width: Double, height: Double

        func frame(in screen: CGRect, visible: CGRect) -> CGRect? {
          guard width >= 400, height >= 350, [x, y, width, height].allSatisfy(\.isFinite) else {
            return nil
          }
          let size = CGSize(width: min(width, visible.width), height: min(height, visible.height))
          return CGRect(
            x: min(max(x, visible.minX), visible.maxX - size.width),
            y: min(max(screen.maxY - y - height, visible.minY), visible.maxY - size.height),
            width: size.width, height: size.height)
        }
      }

      var localEnvironmentEnabled: Bool?
      var automaticUpdates: Bool?
      var quitAction: QuitAction?
      var betaUpdates: Bool?
      var mainWindowBounds: Bounds?
      var mainWindowMaximized: Bool?
    }

    private struct Drafts: Decodable {
      struct State: Decodable {
        let draftsByThreadKey: [String: Message]
        let draftThreadsByThreadKey: [String: DraftThread]?
      }
      struct DraftThread: Decodable {
        let environmentId: String
        let promotedTo: Promotion?
        struct Promotion: Decodable {
          let environmentId: String
          let threadId: String
        }
      }
      struct Message: Decodable {
        let prompt: String
        let attachments: [Image]?
        let files: [File]?
      }
      struct Image: Decodable {
        let name: String
        let dataUrl: String
      }
      struct File: Decodable {
        struct Source: Decodable {
          let dataUrl: String?
          let text: String?
        }
        let name, mimeType: String
        let sizeBytes: Int
        let attachmentId, environmentId, dataUrl: String?
        let source: Source?
      }
      let state: State
    }

    let settings: Settings?
    let storage: [String: String]?
    var clientSettings: Data? = nil

    static func loadSettings(_ environment: [String: String]) -> Settings? {
      let home = URL(
        filePath: environment["HOME"] ?? NSHomeDirectory(), directoryHint: .isDirectory)
      guard
        let state = try? LocalOwner.stateDirectory(
          home: home, override: environment["T3CODE_HOME"]),
        let data = try? Data(contentsOf: state.appending(path: "desktop-settings.json"))
      else { return nil }
      return try? JSONDecoder().decode(Settings.self, from: data)
    }

    static func loadClientSettings(_ environment: [String: String]) -> Data? {
      let home = URL(filePath: environment["HOME"] ?? NSHomeDirectory(), directoryHint: .isDirectory)
      guard let state = try? LocalOwner.stateDirectory(home: home, override: environment["T3CODE_HOME"]),
        let data = try? Data(contentsOf: state.appending(path: "client-settings.json")),
        let document = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
      else { return nil }
      let settings = document["settings"] ?? document
      guard let values = settings as? [String: Any] else { return nil }
      return try? JSONSerialization.data(withJSONObject: values)
    }

    private var savedClientSettings: [String: Any]? {
      let data = clientSettings ?? storage?["t3code:client-settings:v1"].map { Data($0.utf8) }
      guard let data else { return nil }
      return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    static func loadStorage(_ environment: [String: String], resources: URL?) -> [String: String]? {
      guard let resources else { return nil }
      let engine = resources.appending(path: "engine")
      let script = engine.appending(path: "import-desktop.mjs")
      guard FileManager.default.isReadableFile(atPath: script.path) else { return nil }
      let profile: URL
      if let explicit = environment["T3CODE_DESKTOP_USER_DATA_DIR"], !explicit.isEmpty {
        profile = URL(filePath: explicit, directoryHint: .isDirectory)
      } else {
        guard environment["T3CODE_HOME"] == nil else { return nil }
        profile = URL(
          filePath: environment["HOME"] ?? NSHomeDirectory(), directoryHint: .isDirectory
        )
        .appending(path: "Library/Application Support/Fox")
      }
      let storage = profile.appending(path: "Local Storage/leveldb", directoryHint: .isDirectory)
      guard FileManager.default.fileExists(atPath: storage.appending(path: "CURRENT").path) else {
        return [:]
      }
      let process = Process()
      process.executableURL = engine.appending(path: "bin/node")
      process.arguments = [script.path, storage.path]
      process.environment = [
        "PATH": "/usr/bin:/bin", "HOME": environment["HOME"] ?? NSHomeDirectory(),
      ]
      process.standardInput = FileHandle.nullDevice
      process.standardError = FileHandle.nullDevice
      let output = Pipe()
      process.standardOutput = output
      do {
        try process.run()
        let bytes = try output.fileHandleForReading.readToEnd() ?? Data()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { return nil }
        return try JSONDecoder().decode([String: String].self, from: bytes)
      } catch { return nil }
    }

    func preferences(_ original: Preferences) -> Preferences {
      var result = original
      result.quitAction = settings?.quitAction ?? result.quitAction
      let theme = storage?["t3code:theme"]
      let storedMode = storage?["t3code:theme-appearance-mode"].flatMap { Mode(rawValue: $0.capitalized) }
      if let theme {
        if let look = Look(rawValue: theme) {
          result.look = look
        } else if Mode(rawValue: theme.capitalized) != nil {
          result.look = Look(rawValue: "fox-t3-code") ?? result.look
        }
        let follows = storage?["t3code:theme-follow-system"]
        if let storedMode {
          result.mode = storedMode
        } else if follows == "true" || follows == nil
          && (theme == "system" || result.look == .fox || result.look == .oled)
        {
          result.mode = .system
        } else if theme == "t3-chat-dark" || theme == "dark" {
          result.mode = .dark
        } else if theme == "light" || theme == "system" {
          result.mode = .light
        } else {
          result.mode = result.look.defaultMode
        }
      } else if let storedMode {
        result.mode = storedMode
      }
      if let halves = storage?["t3code:theme-halves:v1"],
        let values = try? JSONDecoder().decode([String: String].self, from: Data(halves.utf8))
      {
        result.lightTheme = values["light"].flatMap(Look.init(rawValue:)).flatMap { $0.light != nil ? $0.id : nil }
        result.darkTheme = values["dark"].flatMap(Look.init(rawValue:)).flatMap { $0.dark != nil ? $0.id : nil }
      }
      if let value = storage?["t3code.hiddenNavigationEntries"],
        let entries = try? JSONDecoder().decode(Set<NavigationEntry>.self, from: Data(value.utf8))
      {
        result.hiddenNavigationEntries = entries.isEmpty ? nil : entries
      }
      if let settings = savedClientSettings {
        result.needsYouAlert = (settings["needsYouAlert"] as? String).flatMap(AlertMode.init)
        result.doneAlert = (settings["doneAlert"] as? String).flatMap(AlertMode.init)
        result.failedAlert = (settings["failedAlert"] as? String).flatMap(AlertMode.init)
        result.confirmThreadDelete = settings["confirmThreadDelete"] as? Bool
        result.confirmTerminalClose = settings["confirmTerminalClose"] as? Bool
        result.confirmThreadUnpin = settings["confirmThreadUnpin"] as? Bool
        result.confirmThreadArchive = settings["confirmThreadArchive"] as? Bool
        result.sidebarProjectSortOrder = (settings["sidebarProjectSortOrder"] as? String).flatMap(ProjectSortOrder.init)
        result.sidebarProjectGroupingMode = (settings["sidebarProjectGroupingMode"] as? String)
          .flatMap(ProjectGroupingMode.init)
        result.sidebarProjectGroupingOverrides = (settings["sidebarProjectGroupingOverrides"] as? [String: String])?
          .compactMapValues(ProjectGroupingMode.init)
        result.sidebarWorkingShelfEnabled = settings["sidebarWorkingShelfEnabled"] as? Bool
        result.hostRequestNotificationsEnabled = settings["hostRequestNotificationsEnabled"] as? Bool
        result.usageLimitsShowUsed = settings["usageLimitsShowUsed"] as? Bool
        result.confirmQuit = (settings["confirmQuit"] as? String).flatMap(QuitShortcut.init)
        result.language = settings["language"] as? String
        result.telemetryTier = (settings["telemetryTier"] as? String).flatMap(GeneralTelemetryTier.init)
        result.telemetryTierUpdatedAt = settings["telemetryTierUpdatedAt"] as? String
        result.appLook = (settings["look"] as? String).flatMap(AppLook.init) ?? result.appLook
        result.chatWidth = (settings["chatWidth"] as? String).flatMap(ChatWidth.init) ?? result.chatWidth
        result.appearanceContrast = settings["appearanceContrast"] as? Int ?? result.appearanceContrast
        result.glassOpacity = settings["glassOpacity"] as? Int ?? result.glassOpacity
        result.sharedPanelWidth = settings["sharedPanelWidth"] as? Bool ?? result.sharedPanelWidth
        result.htmlPreviewWidth = settings["htmlPreviewWidth"] as? String ?? result.htmlPreviewWidth
        result.effortDisplay = settings["effortDisplay"] as? String ?? result.effortDisplay
        result.mathRenderingEnabled = settings["mathRenderingEnabled"] as? Bool ?? result.mathRenderingEnabled
        result.panelAnimationDurationMs = settings["panelAnimationDurationMs"] as? Int ?? result.panelAnimationDurationMs
        result.environmentIdentificationMode = settings["environmentIdentificationMode"] as? String ?? result.environmentIdentificationMode
        result.sidebarRowLayout = settings["sidebarRowLayout"] as? [String: [String]] ?? result.sidebarRowLayout
        result.fontFamilySans = settings["fontFamilySans"] as? String ?? result.fontFamilySans
        result.fontFamilyCode = settings["fontFamilyCode"] as? String ?? result.fontFamilyCode
        result.fontFamilyComposer = settings["fontFamilyComposer"] as? String ?? result.fontFamilyComposer
        result.fontFamilyTerminal = settings["fontFamilyTerminal"] as? String ?? result.fontFamilyTerminal
        result.fontSizeInterface = settings["fontSizeInterface"] as? Int ?? result.fontSizeInterface
        result.fontSizeCode = settings["fontSizeCode"] as? Int ?? result.fontSizeCode
        result.fontSizePrompt = settings["fontSizePrompt"] as? Int ?? result.fontSizePrompt
        result.fontSizeTerminal = settings["fontSizeTerminal"] as? Int ?? result.fontSizeTerminal
        result.fontSmoothing = settings["fontSmoothing"] as? Bool ?? result.fontSmoothing
        result.codeTheme = settings["codeTheme"] as? String ?? result.codeTheme
        result.wordWrap = settings["wordWrap"] as? Bool ?? result.wordWrap
        result.terminalThemeID = settings["terminalColors"] as? String ?? result.terminalThemeID
        result.terminalReadableColors = settings["terminalReadableColors"] as? Bool ?? result.terminalReadableColors
        result.terminalCursorStyle = settings["terminalCursorStyle"] as? String ?? result.terminalCursorStyle
        result.terminalCursorBlink = settings["terminalCursorBlink"] as? Bool ?? result.terminalCursorBlink
        result.terminalLook = settings["terminalLook"] as? Bool ?? result.terminalLook
        result.confirmTerminalPaste = settings["confirmTerminalPaste"] as? Bool ?? result.confirmTerminalPaste
        result.confirmTerminalClose = settings["confirmTerminalClose"] as? Bool ?? result.confirmTerminalClose
        result.terminalOptionAsAlt = settings["terminalOptionAsAlt"] as? String ?? result.terminalOptionAsAlt
        if let shortcut = settings["quickTerminalShortcut"], JSONSerialization.isValidJSONObject(shortcut),
          let data = try? JSONSerialization.data(withJSONObject: shortcut)
        {
          result.quickTerminalShortcut = try? JSONDecoder().decode(AttentionShortcut.self, from: data)
        }
        result.optionMeta = (settings["terminalOptionAsAlt"] as? Bool) ?? result.optionMeta
        result.timestampFormat = (settings["timestampFormat"] as? String).flatMap(TimestampFormat.init)
        result.attentionPanelEnabled = settings["attentionPanelEnabled"] as? Bool
        if let shortcut = settings["attentionPanelShortcut"],
          JSONSerialization.isValidJSONObject(shortcut), let data = try? JSONSerialization.data(withJSONObject: shortcut)
        {
          result.attentionPanelShortcut = try? JSONDecoder().decode(AttentionShortcut.self, from: data)
        }
        result.diffLayout = (settings["diffLayout"] as? String).flatMap(DiffLayoutPreference.init)
        result.richTextComposer = settings["composerRichTextEnabled"] as? Bool
        result.followUpBehavior = (settings["followUpBehavior"] as? String).flatMap(FollowUpBehavior.init)
        result.showSkillsInSlashMenu = settings["showSkillsInSlashMenu"] as? Bool
        result.sideThreadOpenTarget = (settings["sideThreadOpenTarget"] as? String).flatMap(SideThreadTarget.init)
        result.fileLinkOpenTarget = (settings["fileLinkOpenTarget"] as? String).flatMap(FileLinkTarget.init)
        result.showTabs = (settings["windowLayout"] as? String).map { $0 == "tabs" }
        result.pinnedWorkspacePane = (settings["pinnedWorkspacePane"] as? String).flatMap(PinnedChatPane.init)
        result.openChatAtLastMessage = settings["openThreadsAtLastUserMessage"] as? Bool
        result.chatDetail = (settings["chatDetail"] as? String).flatMap(ChatDetail.init) ?? result.chatDetail
        result.toolCallVisibility = (settings["toolCallVisibility"] as? String).flatMap(ToolCallVisibility.init)
        result.diffIgnoreWhitespace = settings["diffIgnoreWhitespace"] as? Bool
        result.diffFilesCollapsed = settings["diffFilesCollapsed"] as? Bool
        result.diffColors = (settings["diffColorScheme"] as? String).flatMap(DiffColors.init)
        result.proactivePanelsEnabled = settings["proactivePanelsEnabled"] as? Bool
        result.pullRequestLinksOpenInApp = settings["pullRequestLinksOpenInApp"] as? Bool
        result.screenReaderAnnouncements =
          (settings["screenReaderAnnouncements"] as? String).flatMap(ScreenReaderAnnouncements.init)
        result.screenReaderWindowTitle = settings["screenReaderWindowTitle"] as? Bool
        if let prefix = (settings["terminalPrefixKey"] as? String).flatMap(TerminalPrefixChoice.init(rawValue:)) {
          result.keyboardTerminalPrefix = prefix
        }
        if let mode = (settings["sendShortcut"] as? String).flatMap(SendShortcut.init) {
          result.sendShortcut = mode
          result.sendReturn = mode != .modifier
        }
      }
      if let stored = storage?["t3.pullRequests.preferences"],
        let preferences = try? JSONDecoder().decode(PullRequestListPreferences.self, from: Data(stored.utf8)) {
        result.pullRequestList = preferences
      }
      if let stored = storage?["t3code:usage-page-preferences:v1"],
        let preferences = try? JSONSerialization.jsonObject(with: Data(stored.utf8)) as? [String: Any] {
        result.usageReportDays = preferences["windowDays"] as? Int
      }
      return result
    }

    var completedOnboarding: Bool {
      savedClientSettings?["onboardingCompletedAt"] is String
    }

    func drafts(for environment: String)
      -> (threads: [String: SavedWorkspace.Message], unsent: [SavedWorkspace.Message], complete: Bool)
    {

      guard let value = storage?["t3code:composer-drafts:v1"] else { return ([:], [], storage != nil) }
      guard let state = try? JSONDecoder().decode(Drafts.self, from: Data(value.utf8)).state
      else { return ([:], [], false) }
      let prefix = environment + ":"
      var result = [String: SavedWorkspace.Message]()
      var unsent = [SavedWorkspace.Message]()
      for (key, message) in state.draftsByThreadKey.sorted(by: { $0.key < $1.key }) {
        let localDraft = state.draftThreadsByThreadKey?[key]
        guard
          localDraft?.environmentId == environment || (localDraft == nil && key.hasPrefix(prefix))
        else { continue }
        func dataURL(_ value: String) -> Data? {
          let url = storage?[value] ?? value
          guard url.hasPrefix("data:"), let comma = url.firstIndex(of: ","),
            url[..<comma].hasSuffix(";base64") else { return nil }
          return Data(base64Encoded: String(url[url.index(after: comma)...]))
        }
        let images = (message.attachments ?? []).map { image in
          if let bytes = dataURL(image.dataUrl) { return Attachment(name: image.name, bytes: bytes) }
          return Attachment(name: image.name, legacyFile: .init(upload: nil, environmentID: nil))
        }
        let files = images + (message.files ?? []).map { file in
          if let bytes = (file.dataUrl ?? file.source?.dataUrl).flatMap(dataURL) {
            return Attachment(name: file.name, bytes: bytes)
          }
          if let text = file.source?.text { return Attachment(name: file.name, text: text) }
          let reference = file.attachmentId.map {
            FoxKit.Attachment(type: .file, id: $0, name: file.name, mimeType: file.mimeType, sizeBytes: file.sizeBytes)
          }
          return Attachment(name: file.name, legacyFile: .init(upload: reference, environmentID: file.environmentId))
        }
        guard !message.prompt.isEmpty || !files.isEmpty else { continue }
        let draft = SavedWorkspace.Message(text: message.prompt, files: files)
        let thread = if let localDraft {
          localDraft.promotedTo.flatMap { $0.environmentId == environment ? $0.threadId : nil }
        } else {
          String(key.dropFirst(prefix.count))
        }
        if let thread, result[thread] == nil {
          result[thread] = draft
        } else {
          unsent.append(draft)
        }
      }
      return (result, unsent, true)
    }
  }
#endif
