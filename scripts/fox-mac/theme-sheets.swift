import AppKit
import ImageIO

guard CommandLine.arguments.count == 4 else {
  fatalError("Supply the old captures, new captures and sheet folders.")
}
let folders = CommandLine.arguments.dropFirst().map { URL(filePath: $0) }
let files = FileManager.default
try files.createDirectory(at: folders[2], withIntermediateDirectories: true)

func pngs(in folder: URL) throws -> [URL] {
  try files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
    .filter { $0.pathExtension == "png" }
    .sorted { $0.lastPathComponent < $1.lastPathComponent }
}

func key(_ name: String) -> String {
  name.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
    .filter(\.isLetter).replacingOccurrences(of: "rospine", with: "rosepine")
}

func thumbnail(_ path: URL) -> CGImage? {
  guard let source = CGImageSourceCreateWithURL(path as CFURL, nil) else { return nil }
  return CGImageSourceCreateThumbnailAtIndex(
    source, 0,
    [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 760,
    ] as CFDictionary)
}

let references = try pngs(in: folders[0])
let native = try pngs(in: folders[1]).filter { $0.lastPathComponent.hasSuffix("-chat.png") }
let pairs = native.compactMap { path -> (String, URL, URL)? in
  let title = String(path.deletingPathExtension().lastPathComponent.dropLast("-chat".count))
  let otherMode =
    title.hasSuffix("-light")
    ? String(title.dropLast("-light".count)) + "-dark"
    : String(title.dropLast("-dark".count)) + "-light"
  let old = [title, otherMode].compactMap { name in
    references.first { key($0.deletingPathExtension().lastPathComponent) == key(name) }
  }.first
  guard let old else {
    print("No reference for \(title)")
    return nil
  }
  return (title, old, path)
}

for start in stride(from: 0, to: pairs.count, by: 3) {
  let rows = pairs[start..<min(pairs.count, start + 3)]
  let rowHeight = 520
  let width = 1544
  let height = rows.count * rowHeight
  guard
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8,
      bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { fatalError("Could not create contact sheet.") }
  context.setFillColor(NSColor.white.cgColor)
  context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
  for (offset, (name, old, new)) in rows.enumerated() {
    let top = CGFloat(height - offset * rowHeight)
    for (side, path) in [old, new].enumerated() {
      let x = CGFloat(8 + side * 772)
      guard let image = thumbnail(path) else {
        fatalError("Could not read \(path.lastPathComponent)")
      }
      let label =
        side == 0 ? "Old · " + old.deletingPathExtension().lastPathComponent : "Native · " + name
      (label as NSString).draw(
        at: NSPoint(x: x, y: top - 23),
        withAttributes: [
          .font: NSFont.systemFont(ofSize: 15, weight: .medium), .foregroundColor: NSColor.black,
        ])
      let scale = min(760 / CGFloat(image.width), 490 / CGFloat(image.height))
      let size = CGSize(width: CGFloat(image.width) * scale, height: CGFloat(image.height) * scale)
      context.draw(
        image, in: CGRect(x: x, y: top - 29 - size.height, width: size.width, height: size.height))
    }
  }
  guard let image = context.makeImage(),
    let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
  else { fatalError("Could not encode contact sheet.") }
  try png.write(to: folders[2].appending(path: rows.first!.0 + ".png"))
}
print("Compared \(pairs.count) native chat captures.")
