import AppKit
import FoxKit

/// The picture files of projects. A list shows its letters at once, and the picture when it is here.
@MainActor final class ProjectPictures {
  static let shared = ProjectPictures()
  private static let again: TimeInterval = 600
  private static let largest = 4 * 1024 * 1024

  private var images = [String: NSImage]()
  private var asked = [String: Date]()

  private func key(_ project: Project) -> String { [project.id, project.path, project.faviconPath ?? ""].joined(separator: "\n") }

  static func usesFile(_ project: Project) -> Bool { project.projectIcon?.fields.isEmpty != false }

  func image(_ project: Project) -> NSImage? { Self.usesFile(project) ? images[key(project)] : nil }

  func isDue(_ project: Project, now: Date = .now) -> Bool {
    Self.usesFile(project) && asked[key(project)].map { now.timeIntervalSince($0) > Self.again } != false
  }

  /// Whether the lists have something new to show. An error keeps the picture of before.
  func load(_ project: Project, from host: any ProjectSettingsHost) async -> Bool {
    asked[key(project)] = .now
    var input = ["_tag": "project-favicon", "cwd": project.path]
    input["path"] = project.faviconPath
    guard let data = try? await host.projectSettingsAsset(input) else { return false }
    return keep(data, for: project)
  }

  @discardableResult func keep(_ data: Data?, for project: Project) -> Bool {
    let key = key(project)
    let picture = data.flatMap { $0.count <= Self.largest ? NSImage(data: $0) : nil }.flatMap(Self.small)
    asked[key] = .now
    defer { images[key] = picture }
    return picture != nil || images[key] != nil
  }

  /// Small, with round corners, drawn once: a list must not decode a large file for each row.
  private static func small(_ image: NSImage) -> NSImage? {
    let side: CGFloat = 16, pixels = 32
    guard image.size.width > 0, image.size.height > 0,
      let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
    else { return nil }
    rep.size = NSSize(width: side, height: side)
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high
    let scale = side / max(image.size.width, image.size.height)
    let size = NSSize(width: image.size.width * scale, height: image.size.height * scale)
    let rect = NSRect(x: (side - size.width) / 2, y: (side - size.height) / 2, width: size.width, height: size.height)
    NSBezierPath(roundedRect: rect, xRadius: 4, yRadius: 4).addClip()
    image.draw(in: rect)
    let result = NSImage(size: rep.size)
    result.addRepresentation(rep)
    return result
  }
}

extension Workspace {
  /// One after the other, behind the list. A folder that macOS guards is read only while its project is in use.
  func loadProjectPictures() {
    guard picturesTask == nil else { return }
    let pictures = ProjectPictures.shared
    let due = shell.projects.filter { project in
      project.archivedAt == nil && !isScratch(project) && pictures.isDue(project)
        && (project.id == contextChat?.projectID || project.id == focused?.draftProject?.id || !ProjectPlace.needsConsent(project.path))
        && facts(for: project.id).connected && server(for: project.id) is any ProjectSettingsHost
    }
    guard !due.isEmpty else { return }
    picturesTask = Task { [weak self] in
      var changed = false
      for project in due {
        guard let host = self?.server(for: project.id) as? any ProjectSettingsHost else { break }
        if await pictures.load(project, from: host) { changed = true }
      }
      guard let self else { return }
      picturesTask = nil
      guard changed else { return }
      let all = [root] + (root.owner?.children.map(\.workspace) ?? [])
      for workspace in all { workspace.showProjectPictures() }
    }
  }

  private func showProjectPictures() {
    sidebar.update(sidebar.shell, sidebar.active)
    needsLayout = true
  }
}
