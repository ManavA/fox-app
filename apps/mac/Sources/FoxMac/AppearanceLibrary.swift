import AppKit
import FoxKit

struct AppearanceLibraryGroup {
  let name: String
  var variants: [CustomTheme]
  var published = false

  var searchText: String { ([name] + variants.map(\.name)).joined(separator: " ") }

  static func groups(in preferences: Preferences) -> [Self] {
    var groups = (preferences.environmentAppearanceThemes ?? []).map {
      Self(name: $0.name, variants: [$0], published: true)
    }
    var indices: [String: Int] = [:]
    for theme in preferences.customThemes ?? [] {
      let parts = theme.id.split(separator: ":", maxSplits: 2)
      if parts.count == 3, parts[0] == "open-vsx" {
        let key = String(parts[1])
        if let index = indices[key] {
          groups[index].variants.append(theme)
          continue
        }
        indices[key] = groups.count
      }
      groups.append(Self(name: theme.collectionName ?? theme.name, variants: [theme]))
    }
    return groups
  }

  func apply(to preferences: inout Preferences, slot: Mode) {
    if slot != .dark, let light = variants.first(where: { $0.light != nil }) {
      preferences.chooseTheme(light.look, for: .light)
    }
    if slot != .light, let dark = variants.first(where: { $0.dark != nil }) {
      preferences.chooseTheme(dark.look, for: .dark)
    }
  }

  func swatch(style: Style, activeLight: CustomTheme?, activeDark: CustomTheme?) -> NSImage {
    let light = activeLight?.light ?? variants.compactMap(\.light).first
    let dark = activeDark?.dark ?? variants.compactMap(\.dark).first
    let palettes = [(light, activeLight != nil), (dark, activeDark != nil)].compactMap { colors, selected in
      colors.map { ($0, selected) }
    }
    return NSImage(size: NSSize(width: 19, height: 19), flipped: true) { _ in
      for (index, palette) in palettes.enumerated() {
        let (color, selected) = palette
        let edge: CGFloat = palettes.count == 1 ? 16 : 9
        let frame = CGRect(x: palettes.count == 1 ? 1 : 5, y: palettes.count == 1 ? 1 : CGFloat(index) * 10,
          width: edge, height: edge)
        NSColor(rgb: color.accent).setFill()
        let circle = NSBezierPath(ovalIn: frame.insetBy(dx: 1, dy: 1))
        circle.fill()
        if selected {
          style.text.setStroke()
          circle.stroke()
        }
      }
      return true
    }
  }
}

extension Workspace {
  func acceptAppearanceThemes(_ published: [PublishedAppearanceTheme]) {
    let themes = published.compactMap(CustomTheme.init(published:))
    guard themes != p.environmentAppearanceThemes else { return }
    var next = p
    next.environmentAppearanceThemes = themes
    apply(next)
  }
}
