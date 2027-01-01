import AppKit
import Metal

struct Paint {
  var rect: SIMD4<Float>
  let color: UInt32
  let glyph: Glyph?
  var image: InlineImage? = nil
}

struct Viewport {
  /// How much taller a line is than its letters.
  var lineStretch: Float = 1
  var block = false
  var hideCursor = false
  var highlightInput = false
  var cursorIsActive = true
  var caret: Int?
  var panX = 0, panY = 0
  var markedSelection = NSRange(location: 0, length: 0)
  func contains(_ index: Int, width: Int, cols: Int) -> Bool {
    guard let selection else { return false }
    guard block else { return selection.overlaps(index...(index + width - 1)) }
    guard (selection.lowerBound / cols...selection.upperBound / cols).contains(index / cols) else {
      return false
    }
    let a = selection.lowerBound % cols
    let b = selection.upperBound % cols
    return (min(a, b)...max(a, b)).overlaps(index % cols...(index % cols + width - 1))
  }
  var selection: ClosedRange<Int>?
  var search = ""
  var marked = ""
  var offset: Float = 0
  var commandMarks = true
  var commandGutter = 0

  func highlights(_ row: [Cell]) -> (matches: Set<Int>, links: [Int: URL]) {
    guard !search.isEmpty || row.contains(where: { $0.text == ":" }) else { return ([], [:]) }
    var matches = Set<Int>()
    var links = [Int: URL]()
    var indices = [Int]()
    var text = ""
    for (i, c) in row.enumerated() {
      indices.append(contentsOf: repeatElement(i, count: c.text.utf16.count))
      text += c.text
    }
    if !search.isEmpty {
      var start = text.startIndex
      while let r = text.range(of: search, options: .caseInsensitive, range: start..<text.endIndex),
        !r.isEmpty
      {
        let span = NSRange(r, in: text)
        matches.formUnion(indices[span.location..<NSMaxRange(span)])
        start = r.upperBound
      }
    }
    if text.contains("://") {
      for m in text.matches(of: /https?:\/\/[^\s<>"']+/) {
        let r = NSRange(m.range, in: text)
        if let url = URL(string: String(m.output)) {
          for i in indices[r.location..<NSMaxRange(r)] { links[i] = url }
        }
      }
    }
    return (matches, links)
  }
  func paints(_ screen: DisplayFrame) -> [Paint] {
    let f = screen.frame
    var result = [Paint]()
    var backgrounds = [Paint]()
    func fill(_ x: Float, _ y: Float, _ w: Float, _ h: Float, _ color: UInt32, _ g: Glyph? = nil) {
      // Letters keep their shape in a taller line. Frames and blocks still meet.
      if let g, lineStretch > 1, !g.fillsCell {
        let tall = h / lineStretch
        result.append(Paint(rect: [x, y + (h - tall) / 2, w, tall], color: color, glyph: g))
        return
      }
      result.append(Paint(rect: [x, y, w, h], color: color, glyph: g))
    }
    var rows = screen.cells
    let extra = offset > 0 && screen.top > 0
    if extra { rows.insert(screen.above, at: 0) }
    for (indexInFrame, row) in rows.enumerated() {
      let r = indexInFrame - (extra ? 1 : 0)
      let y = Float(r * 38) + offset
      let (matches, links) = highlights(row)
      for (i, c) in row.enumerated() where c.width > 0 {
        let x = Float(i * 18)
        let w = Float(c.width * 18)
        let index = (screen.top + r) * screen.size.cols + i
        let selected = contains(index, width: c.width, cols: screen.size.cols)
        let cursor: Int32
        if let caret { cursor = caret == index ? 3 : -1 }
        else if !hideCursor, Int(f.x) == i && Int(f.y) == r, f.shape >= 0 {
          cursor = cursorIsActive ? f.shape : 3
        } else { cursor = -1 }
        var fg = highlightInput && c.input ? screen.inputColor : c.fg
        var bg = selected ? screen.selection : matches.contains(i) ? 0x82591c : c.bg
        if cursor == 1 {
          fg = bg
          bg = f.cursor
        }
        if bg != f.background {
          backgrounds.append(Paint(rect: [x, y, w, 38], color: bg, glyph: nil))
        }
        if c.flags & 32 == 0 {
          if c.text != " " && !c.text.isEmpty {
            fill(x, y, w, 38, fg, Glyph(text: c.text, width: c.width, traits: c.flags & 3))
          }
          if c.flags & 64 != 0 { fill(x, y + 20, w, 2, fg) }
          if c.flags & 128 != 0 { fill(x, y, w, 2, fg) }
          let style = (c.flags >> 8) & 7
          let ink = style == 0 ? 0x81bcff : c.underline
          switch style {
          case 3:
            for j in 0..<Int(w) {
              fill(x + Float(j), y + 34 + round(2 * sin(Float(j) * Float.pi / 4.5)), 1, 2, ink)
            }
          case 4, 5:
            let step = style == 4 ? 6 : 9
            for j in stride(from: 0, to: Int(w), by: step) {
              fill(x + Float(j), y + 34, Float(step - 3), 2, ink)
            }
          default:
            if style == 2 { fill(x, y + 31, w, 2, ink) }
            if style > 0 || c.linked || links[i] != nil { fill(x, y + 35, w, 2, ink) }
          }
        }
        switch cursor {
        case 0: fill(x, y, 3, 38, f.cursor)
        case 2: fill(x, y + 34, w, 4, f.cursor)
        case 3:
          fill(x, y, w, 2, f.cursor)
          fill(x, y + 36, w, 2, f.cursor)
          fill(x, y, 2, 38, f.cursor)
          fill(x + w - 2, y, 2, 38, f.cursor)
        default: break
        }
      }
    }
    var mx = Float(f.x) * 18
    var my = Float(f.y) * 38 + offset
    var position = 0
    for ch in marked {
      let w = Self.columns(ch)
      if mx + Float(w * 18) > Float(screen.size.cols * 18) {
        mx = 0
        my = min(my + 38, Float((screen.size.rows - 1) * 38))
      }
      let y = my
      fill(
        mx, y, Float(w * 18), 38, NSLocationInRange(position, markedSelection) ? 0x315785 : 0x253852
      )
      position += String(ch).utf16.count
      fill(mx, y, Float(w * 18), 38, 0xffffff, Glyph(text: String(ch), width: w, traits: 0))
      fill(mx, y + 35, Float(w * 18), 2, 0xb0cffd)
      mx += Float(w * 18)
    }
    func images(_ layer: Int) -> [Paint] {
      screen.images.filter { $0.layer == layer }.map {
        Paint(rect: $0.rect + SIMD4<Float>(0, offset, 0, 0), color: 0xffffff, glyph: nil, image: $0)
      }
    }
    var all = images(0) + backgrounds + images(1) + result + images(2)
    if panX != 0 || panY != 0 || commandGutter > 0 {
      for i in all.indices {
        all[i].rect += SIMD4<Float>(Float(commandGutter - panX * 18), -Float(panY * 38), 0, 0)
      }
    }
    if commandMarks, panX == 0 {
      for (row, status) in screen.marks {
        let y = Float((row - screen.top - panY) * 38) + offset
        let prominent = status == .failed
        let ink: UInt32 = switch status {
        case .failed: screen.theme.ansi?[1] ?? 0xc05754
        case .succeeded: screen.theme.ansi?[2] ?? 0x398053
        case .running, .unknown: Cell.dim(screen.theme.foreground, over: screen.theme.background)
        }
        all.append(Paint(rect: [0, y + (prominent ? 2 : 11), commandGutter > 0 ? 6 : 3, prominent ? 34 : 16], color: ink, glyph: nil))
      }
    }
    return all
  }
  static func columns(_ ch: Character) -> Int {
    guard let scalar = ch.unicodeScalars.first else { return 1 }
    let n = scalar.value
    return scalar.properties.isEmojiPresentation || ch.unicodeScalars.contains("\u{fe0f}")
      || (0x2e80...0xa4cf).contains(n) || (0xac00...0xd7a3).contains(n)
      || (0xff01...0xff60).contains(n) || (0x20000...0x3ffff).contains(n) ? 2 : 1
  }
}

private struct Quad {
  var rect, uv, color: SIMD4<Float>
}

final class Renderer {
  @MainActor static let shared = Result { try Renderer() }
  @MainActor static let fallback = try? Renderer(device: nil)
  static let shader = """
    #include <metal_stdlib>
    using namespace metal;
    struct Quad { float4 rect, uv, color; };
    struct V { float4 position [[position]]; float2 uv; float4 color; };
    vertex V tile(uint i [[vertex_id]],uint k [[instance_id]],device const Quad *q [[buffer(0)]],constant float2 &size [[buffer(1)]]) {
      float2 p = float2(i&1,i>>1);
      float2 pos = (q[k].rect.xy + p*q[k].rect.zw)/size;
      return {float4(pos*float2(2,-2)+float2(-1,1),0,1),q[k].uv.xy+p*q[k].uv.zw,q[k].color};
    }
    fragment float4 ink(V in [[stage_in]], texture2d<float> atlas [[texture(0)]]) {
      if(in.uv.x<0) return in.color;
      constexpr sampler s(coord::pixel,filter::nearest);
      float4 c = atlas.sample(s,in.uv);
      return c.r==c.g && c.g==c.b ? c*in.color : c;
    }
    """
  let device: MTLDevice?
  private let queue: MTLCommandQueue?
  private let pipeline: MTLRenderPipelineState?
  private let atlas: GlyphAtlas
  init(device: MTLDevice? = MTLCreateSystemDefaultDevice(), family: String = "Menlo", grayscale: Bool = true) throws {
    self.device = device
    queue = device?.makeCommandQueue()
    atlas = GlyphAtlas(device, family: family, grayscale: grayscale)
    guard let device else {
      pipeline = nil
      return
    }
    let library = try device.makeLibrary(source: Self.shader, options: nil)
    let d = MTLRenderPipelineDescriptor()
    d.vertexFunction = library.makeFunction(name: "tile")
    d.fragmentFunction = library.makeFunction(name: "ink")
    let a = d.colorAttachments[0]!
    a.pixelFormat = .bgra8Unorm
    a.isBlendingEnabled = true
    a.sourceRGBBlendFactor = .one
    a.sourceAlphaBlendFactor = .one
    a.destinationRGBBlendFactor = .oneMinusSourceAlpha
    a.destinationAlphaBlendFactor = .oneMinusSourceAlpha
    pipeline = try device.makeRenderPipelineState(descriptor: d)
  }
  private func color(_ c: UInt32) -> SIMD4<Float> {
    [Float(c >> 16) / 255, Float(c >> 8 & 255) / 255, Float(c & 255) / 255, 1]
  }
  private func batches(_ paints: [Paint], _ body: (ArraySlice<Paint>) -> Void) {
    var start = 0
    while start < paints.count {
      var end = start + 1
      if paints[start].image == nil {
        while end < paints.count && end - start < 728 && paints[end].image == nil { end += 1 }
      }
      let batch = paints[start..<end]
      start = end
      atlas.prepare(batch.compactMap(\.glyph))
      body(batch)
    }
  }
  @discardableResult func draw(
    _ screen: DisplayFrame, _ view: Viewport, to target: MTLTexture, scale: Float,
    drawable: CAMetalDrawable? = nil, cellScale: SIMD2<Float> = [1, 1]
  ) -> Bool {
    guard let device, let pipeline, let command = queue?.makeCommandBuffer() else { return false }
    let paints = view.paints(screen)
    let bg = color(screen.frame.background)
    let pass = MTLRenderPassDescriptor()
    let a = pass.colorAttachments[0]!
    a.texture = target
    a.loadAction = .clear
    a.storeAction = .store
    a.clearColor = MTLClearColorMake(Double(bg.x), Double(bg.y), Double(bg.z), 1)
    guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return false }
    encoder.setRenderPipelineState(pipeline)
    var size = SIMD2<Float>(Float(target.width), Float(target.height)) * 2 / scale / cellScale
    encoder.setVertexBytes(&size, length: 8, index: 1)
    batches(paints) { batch in
      let image = batch.first?.image
      let quads = batch.map { p in
        var uv = SIMD4<Float>(-1, 0, 0, 0)
        if let image { uv = [0, 0, Float(image.width), Float(image.height)] }
        if let g = p.glyph, let slot = atlas.slot(g) {
          let (x, y) = GlyphAtlas.origin(slot)
          uv = [Float(x), Float(y), p.rect.z, p.rect.w]
        }
        return Quad(rect: p.rect, uv: uv, color: color(p.color))
      }
      guard
        let buffer = device.makeBuffer(
          bytes: quads, length: quads.count * MemoryLayout<Quad>.stride)
      else { return }
      encoder.setVertexBuffer(buffer, offset: 0, index: 0)
      encoder.setFragmentTexture(image?.texture(device) ?? atlas.texture, index: 0)
      encoder.drawPrimitives(
        type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: quads.count)
    }
    encoder.endEncoding()
    if let drawable { command.present(drawable) }
    command.commit()
    if drawable == nil {
      command.waitUntilCompleted()
      return command.status == .completed
    }
    return true
  }

  func bitmap(_ screen: Screen, _ view: Viewport) -> CGImage? {
    bitmap(DisplayFrame(screen), view)
  }
  func bitmap(_ screen: DisplayFrame, _ view: Viewport) -> CGImage? {
    let width = screen.size.cols * 18 + view.commandGutter
    let height = screen.size.rows * 38
    if let device {
      let d = MTLTextureDescriptor.texture2DDescriptor(
        pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
      d.storageMode = .shared
      d.usage = .renderTarget
      guard let t = device.makeTexture(descriptor: d), draw(screen, view, to: t, scale: 2),
        let ctx = CGContext(
          data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
          space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue
            | CGImageAlphaInfo.premultipliedFirst.rawValue)
      else { return nil }
      t.getBytes(
        ctx.data!, bytesPerRow: width * 4, from: MTLRegionMake2D(0, 0, width, height),
        mipmapLevel: 0)
      return ctx.makeImage()
    }
    guard
      let c = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    let list = view.paints(screen)
    func ink(_ rgb: UInt32) {
      let v = color(rgb)
      c.setFillColor(red: CGFloat(v.x), green: CGFloat(v.y), blue: CGFloat(v.z), alpha: 1)
    }
    ink(screen.frame.background)
    c.fill(CGRect(x: 0, y: 0, width: width, height: height))
    batches(list) { batch in
      for p in batch {
        let r = CGRect(
          x: CGFloat(p.rect.x), y: CGFloat(height) - CGFloat(p.rect.y + p.rect.w),
          width: CGFloat(p.rect.z), height: CGFloat(p.rect.w))
        if let image = p.image?.bitmap {
          c.draw(image, in: r)
          continue
        }
        if let g = p.glyph, let index = atlas.slot(g) {
          c.draw(atlas.tinted(index, glyph: g, color: p.color), in: r)
        } else {
          ink(p.color)
          c.fill(r)
        }
      }
    }
    return c.makeImage()
  }
}
