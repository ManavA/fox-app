import Foundation

package enum ProjectFolder {
  package static func validName(_ name: String) -> Bool {
    let invalid = CharacterSet(charactersIn: "/\\:*?\"<>|")
    let stem = name.split(separator: ".", omittingEmptySubsequences: false).first.map(String.init) ?? ""
    let device = stem.range(of: "^(?i:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *$",
      options: .regularExpression) != nil
    return !name.isEmpty && name.utf8.count <= 255 && name.utf16.count <= 200
      && !name.hasSuffix(".") && name.last?.isWhitespace == false && !device && name.lowercased() != ".git"
      && name.rangeOfCharacter(from: invalid) == nil
      && !name.unicodeScalars.contains { $0.properties.generalCategory == .control }
  }

  package static func path(in parent: String, named name: String) -> String {
    let separator = parent.hasPrefix("/") || !parent.contains("\\") && !parent.dropFirst().hasPrefix(":") ? "/" : "\\"
    return parent.hasSuffix(separator) ? parent + name : parent + separator + name
  }

  package static func parent(of path: String) -> String? {
    let windows = !path.hasPrefix("/") && (path.contains("\\") || path.dropFirst().hasPrefix(":"))
    guard let split = path.lastIndex(where: { $0 == "/" || (windows && $0 == "\\") }) else { return nil }
    let base = path[..<split]
    return base.isEmpty || (windows && base.last == ":") ? String(path[...split]) : String(base)
  }

  package static func message(for error: any Error, path: String, computer: String,
    translate: (String) -> String) -> String {
    let words: String
    let failure = error as? FoxClientError
    let displayPath = if case .projectFolder(_, _, let folder) = failure { folder ?? path } else { path }
    switch failure {
    case .projectFolder("bad-name", _, _): return translate("Choose a different folder name.")
    case .projectFolder("name-taken", _, _): words = "A folder already exists at %1$@ on %2$@."
    case .projectFolder("no-permission", _, _): words = "Fox can’t create %1$@ on %2$@. It doesn’t have permission."
    case .projectFolder("disk-full", _, _): words = "There’s no room for %1$@ on %2$@."
    case .projectFolder("no-parent", _, _): words = "The place for %1$@ on %2$@ no longer exists."
    case .projectFolder("no-git", _, _): return translate("Git could not start. Turn off Start Git and try again.")
    case .disconnected: return String(format: translate("%@ is disconnected."), computer)
    case .unknownRequest: return String(format: translate("Update Fox on %@ to create a folder."), computer)
    default: words = "Fox couldn’t create %1$@ on %2$@."
    }
    return String(format: translate(words), displayPath, computer)
  }

  package static func lastPlace(on computer: String, defaults: UserDefaults = .standard) -> String? {
    defaults.string(forKey: "lastProjectFolderPlace." + computer)
  }

  package static func remember(_ place: String, on computer: String, defaults: UserDefaults = .standard) {
    defaults.set(place, forKey: "lastProjectFolderPlace." + computer)
  }
}

extension ServerFolders {
  package func projectFolder(for query: String, allowCreation: Bool) -> (path: String, name: String, creates: Bool)? {
    let separator = parentPath.hasPrefix("/") ? "/" : "\\"
    let separators = separator == "/" ? "/" : "/\\"
    let split: (String) -> [Substring] = { path in path.split { separators.contains($0) } }
    if query == "~" || query.hasSuffix("/") || (separator == "\\" && query.hasSuffix("\\")) {
      return (path: parentPath, name: split(parentPath).last.map(String.init) ?? parentPath, creates: false)
    }
    guard let name = split(query).last.map(String.init) else { return nil }
    if let match = entries.first(where: { $0.name == name }) {
      return (path: match.fullPath, name: match.name, creates: false)
    }
    guard allowCreation, name != ".", name != ".." else { return nil }
    let base = parentPath.hasSuffix(separator) ? parentPath : parentPath + separator
    return (path: base + name, name: name, creates: true)
  }
}
