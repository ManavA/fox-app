import CGhostty
import CoreGraphics
import Foundation
import Metal

struct InlineImage {
  let rect: SIMD4<Float>
  let layer: Int
  let bytes: Data
  let width, height: Int

  init?(_ image: FoxImage) {
    let channels: Int
    switch image.format {
    case GHOSTTY_KITTY_IMAGE_FORMAT_RGB: channels = 3
    case GHOSTTY_KITTY_IMAGE_FORMAT_RGBA: channels = 4
    case GHOSTTY_KITTY_IMAGE_FORMAT_GRAY: channels = 1
    case GHOSTTY_KITTY_IMAGE_FORMAT_GRAY_ALPHA: channels = 2
    default: return nil
    }
    let w = Int(image.width)
    let h = Int(image.height)
    width = Int(image.sw)
    height = Int(image.sh)
    guard w <= 8192, h <= 8192, width > 0, height > 0, width * height <= 2_500_000,
      Int(image.sx) + width <= w, Int(image.sy) + height <= h,
      image.pixels.len == w * h * channels, let ptr = image.pixels.ptr
    else { return nil }
    layer = Int(image.layer.rawValue)
    rect = [
      Float(image.col) * 18 + Float(image.x) * 2, Float(image.row) * 38 + Float(image.y) * 2,
      Float(image.w) * 2, Float(image.h) * 2,
    ]
    var rgba = [UInt8](repeating: 255, count: width * height * 4)
    for y in 0..<height {
      for x in 0..<width {
        let from = ((y + Int(image.sy)) * w + x + Int(image.sx)) * channels
        let to = (y * width + x) * 4
        let alpha = channels.isMultiple(of: 2) ? ptr[from + channels - 1] : 255
        for i in 0..<3 {
          rgba[to + i] = UInt8(Int(ptr[from + (channels < 3 ? 0 : i)]) * Int(alpha) / 255)
        }
        rgba[to + 3] = alpha
      }
    }
    bytes = Data(rgba)
  }
  func texture(_ device: MTLDevice) -> MTLTexture? {
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba8Unorm, width: width, height: height, mipmapped: false)
    descriptor.storageMode = .shared
    guard let t = device.makeTexture(descriptor: descriptor) else { return nil }
    bytes.withUnsafeBytes {
      t.replace(
        region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0, withBytes: $0.baseAddress!,
        bytesPerRow: width * 4)
    }
    return t
  }
  var bitmap: CGImage? {
    guard let provider = CGDataProvider(data: bytes as CFData) else { return nil }
    return CGImage(
      width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
      provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
  }
}
