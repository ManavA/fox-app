import AppKit
import FoxKit

@MainActor enum ProviderLogo {
  enum Artwork {
    case svg(String, String?)
    case png(String)
  }

  static let size: CGFloat = 16
  private static let cache = NSCache<NSString, NSImage>()

  static func key(driver: String, vendor: String? = nil, model: String? = nil) -> String {
    if let model {
      let slug = model.lowercased().split(separator: "/")
      let name = slug.last.map(String.init) ?? ""
      let family = slug.count > 1 ? String(slug[0]) : ""
      if family == "openai" || name.hasPrefix("gpt-") { return "openai" }
      if family == "anthropic" || name.hasPrefix("claude-") { return "claudeAgent" }
      if family == "google" || name.hasPrefix("gemini-") { return "gemini" }
      if family == "deepseek" || name.hasPrefix("deepseek-") { return "deepseek" }
      if family == "x-ai" || name.hasPrefix("grok-") { return "grok" }
      if name.hasPrefix("muse-") { return "muse" }
    }
    if let vendor, artwork[vendor] != nil { return vendor }
    switch driver {
    case "claude": return "claudeAgent"
    case "xai": return "grok"
    case "openrouter": return "openrouter-driver"
    default: return driver
    }
  }

  static func image(
    _ key: String, name: String, ink: NSColor, dark: Bool
  ) -> NSImage {
    let rgb = String(format: "#%06x", ink.terminalRGB)
    let initial =
      name.split(whereSeparator: { !$0.isLetter && !$0.isNumber })
      .first?.prefix(1).uppercased() ?? "?"
    let token = "\(key):\(dark):\(rgb):\(artwork[key] == nil ? initial : "")" as NSString
    if let image = cache.object(forKey: token) { return image }
    let data: Data?
    switch artwork[key] {
    case .svg(let light, let night):
      let svg = dark ? night ?? light : light
      data = Data(svg.replacingOccurrences(of: "FOX_LOGO_INK", with: rgb).utf8)
    case .png(let encoded): data = Data(base64Encoded: encoded)
    case nil: data = nil
    }
    let slot = NSSize(width: size, height: size)
    let image: NSImage
    if let data, let source = NSImage(data: data), source.size.width > 0, source.size.height > 0 {
      let scale = size / max(source.size.width, source.size.height)
      let width = source.size.width * scale
      let height = source.size.height * scale
      image = NSImage(size: slot, flipped: false) { rect in
        let place = NSRect(
          x: rect.midX - width / 2, y: rect.midY - height / 2, width: width, height: height)
        if key == "gemini" { NSBezierPath(roundedRect: place, xRadius: 3.5, yRadius: 3.5).addClip() }
        source.draw(in: place)
        return true
      }
    } else {
      image = NSImage(size: slot, flipped: false) { rect in
        let glyph = NSAttributedString(
          string: initial,
          attributes: [
            .font: NSFont.systemFont(ofSize: 9, weight: .semibold), .foregroundColor: ink,
          ])
        let badge = rect.insetBy(dx: 1, dy: 1)
        ink.withAlphaComponent(0.14).setFill()
        NSBezierPath(roundedRect: badge, xRadius: 3, yRadius: 3).fill()
        let size = glyph.size()
        glyph.draw(at: NSPoint(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2))
        return true
      }
    }
    cache.countLimit = 384
    cache.setObject(image, forKey: token)
    return image
  }

  static func view(_ image: NSImage, standaloneName: String? = nil) -> NSImageView {
    let view = NSImageView(image: image)
    view.setAccessibilityElement(standaloneName != nil)
    if let standaloneName {
      view.setAccessibilityLabel(standaloneName)
      view.toolTip = standaloneName
    }
    return view
  }
}

extension Provider {
  @MainActor func icon(_ style: Style, model: String? = nil) -> NSImage {
    style.providerIcon(driver: driver, name: title, vendor: vendor, model: model)
  }
}

extension Style {
  var logoInk: NSColor { text }

  func providerIcon(
    driver: String, name: String, vendor: String? = nil, model: String? = nil
  ) -> NSImage {
    ProviderLogo.image(
      ProviderLogo.key(driver: driver, vendor: vendor, model: model),
      name: name, ink: logoInk, dark: dark)
  }
}
