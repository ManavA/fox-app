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
    let picture = Self.picture(data).flatMap { Self.fitted($0) }
    asked[key] = .now
    defer { images[key] = picture }
    return picture != nil || images[key] != nil
  }

  /// A person's own picture. The icon that Fox writes into a new project gives way to the mark of the lists.
  static func picture(_ data: Data?) -> NSImage? {
    guard let data, data.count <= largest, !isMadeByFox(data) else { return nil }
    return NSImage(data: data)
  }

  static func isMadeByFox(_ data: Data) -> Bool {
    guard data.count < 1024, let text = String(data: data, encoding: .utf8) else { return false }
    return text.replacing("\r\n", with: "\n").wholeMatch(of: madeByFox) != nil
  }

  /// The form that the server writes, now and with the dy of before.
  private static var madeByFox: Regex<Substring> {
    /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 64 64">\n  <rect width="64" height="64" rx="14" fill="#[0-9a-f]{6}"\/>\n  <text x="32" y="(?:32" dy="0\.35em|41\.1|43\.2)" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="(?:26|32)" font-weight="600" fill="#ffffff">[^<]{1,16}<\/text>\n<\/svg>\n?/
  }

  /// In a square box with round corners, without its transparent edge, drawn once:
  /// a list must not decode a large file for each row.
  static func fitted(_ image: NSImage, size side: CGFloat = ProjectMark.box) -> NSImage? {
    guard image.size.width > 0, image.size.height > 0, let seen = visible(image) else { return nil }
    let scale = side / max(seen.width, seen.height)
    let shown = NSSize(width: seen.width * scale, height: seen.height * scale)
    let frame = NSRect(x: (side - shown.width) / 2, y: (side - shown.height) / 2, width: shown.width, height: shown.height)
    let whole = NSRect(x: frame.minX - seen.minX * scale, y: frame.minY - seen.minY * scale,
      width: image.size.width * scale, height: image.size.height * scale)
    let radius = min(frame.width, frame.height) / 4
    let result = NSImage(size: NSSize(width: side, height: side))
    for pixels in [1, 2] {
      let rep = bitmap(NSSize(width: side, height: side), scale: CGFloat(pixels)) {
        NSBezierPath(roundedRect: frame, xRadius: radius, yRadius: radius).addClip()
        image.draw(in: whole)
      }
      if let rep { result.addRepresentation(rep) }
    }
    return result.representations.isEmpty ? nil : result
  }

  /// The part of a picture that is not transparent, in its own points.
  private static func visible(_ image: NSImage) -> NSRect? {
    let scale = 64 / max(image.size.width, image.size.height)
    guard let rep = bitmap(image.size, scale: scale, { image.draw(in: NSRect(origin: .zero, size: image.size)) }),
      let data = rep.bitmapData else { return nil }
    var (left, right, top, bottom) = (rep.pixelsWide, -1, rep.pixelsHigh, -1)
    for y in 0..<rep.pixelsHigh {
      for x in 0..<rep.pixelsWide where data[y * rep.bytesPerRow + x * 4 + 3] > 25 {
        (left, right, top, bottom) = (min(left, x), max(right, x), min(top, y), max(bottom, y))
      }
    }
    guard right >= 0 else { return nil }
    let (across, down) = (image.size.width / CGFloat(rep.pixelsWide), image.size.height / CGFloat(rep.pixelsHigh))
    return NSRect(x: CGFloat(left) * across, y: CGFloat(rep.pixelsHigh - 1 - bottom) * down,
      width: CGFloat(right - left + 1) * across, height: CGFloat(bottom - top + 1) * down)
  }

  private static func bitmap(_ size: NSSize, scale: CGFloat, _ draw: () -> Void) -> NSBitmapImageRep? {
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: max(1, Int((size.width * scale).rounded())),
      pixelsHigh: max(1, Int((size.height * scale).rounded())), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
      isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
    rep.size = size
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high
    draw()
    return rep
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
