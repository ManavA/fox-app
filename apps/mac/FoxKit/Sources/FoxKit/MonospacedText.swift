extension String {
  package var monospacedTextPresentation: String {
    guard unicodeScalars.contains(where: Self.prefersMonospacedPresentation) else { return self }
    var result = String.UnicodeScalarView()
    var afterSymbol = false
    for scalar in unicodeScalars {
      if afterSymbol && (scalar.value == 0xFE0E || scalar.value == 0xFE0F) {
        afterSymbol = false
        continue
      }
      result.append(scalar)
      afterSymbol = Self.prefersMonospacedPresentation(scalar)
      if afterSymbol { result.append("\u{FE0E}") }
    }
    return String(result)
  }

  private static func prefersMonospacedPresentation(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.value {
    case 0x2139, 0x2194...0x2199, 0x21A9...0x21AA, 0x23E9...0x23F3, 0x23F8...0x23FA,
      0x25AA...0x25AB, 0x25B6, 0x25C0, 0x25FB...0x25FE, 0x2611, 0x26A0, 0x26D4,
      0x2705, 0x2714, 0x274C, 0x274E, 0x2753...0x2757, 0x2B05...0x2B07, 0x2B1B...0x2B1C:
      true
    default:
      false
    }
  }
}
