import Foundation

enum PaletteMatch {
  static let last = 6
  private static let options: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]

  static func rank(_ title: String, _ query: String, also: [String] = []) -> Int? {
    let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !query.isEmpty else { return 0 }
    if let start = title.range(of: query, options: options.union(.anchored)) {
      return start.upperBound == title.endIndex ? 0 : 1
    }
    var rank = 2
    for term in query.split(whereSeparator: \.isWhitespace).map(String.init) {
      if word(term, in: title) != nil { continue }
      if title.range(of: term, options: options) != nil { rank = max(rank, 3) }
      else if also.contains(where: { $0.localizedStandardContains(term) }) { rank = max(rank, 4) }
      else if letters(term, in: title) != nil { rank = max(rank, 5) }
      else if nearly(term, in: title) { rank = max(rank, 6) }
      else { return nil }
    }
    return rank
  }

  static func ranges(_ title: String, _ query: String) -> [Range<String.Index>] {
    query.split(whereSeparator: \.isWhitespace).map(String.init).flatMap { term -> [Range<String.Index>] in
      if let range = word(term, in: title) ?? title.range(of: term, options: options) { return [range] }
      return letters(term, in: title) ?? []
    }
  }

  private static func starts(_ text: String) -> [String.Index] {
    text.indices.filter { index in
      guard text[index].isLetter || text[index].isNumber else { return false }
      guard index > text.startIndex else { return true }
      let before = text[text.index(before: index)]
      return !before.isLetter && !before.isNumber || before.isLowercase && text[index].isUppercase
    }
  }

  private static func word(_ term: String, in text: String) -> Range<String.Index>? {
    starts(text).lazy.compactMap { text.range(of: term, options: options.union(.anchored), range: $0..<text.endIndex) }.first
  }

  private static func letters(_ term: String, in text: String) -> [Range<String.Index>]? {
    guard term.count >= 2 else { return nil }
    let starts = starts(text)
    var found = [Range<String.Index>](), from = text.startIndex
    for letter in term {
      let next = starts.first { $0 >= from && same(text[$0], letter) }
        ?? (found.last.flatMap { $0.upperBound < text.endIndex && same(text[$0.upperBound], letter) ? $0.upperBound : nil })
      guard let next else { return nil }
      found.append(next..<text.index(after: next))
      from = text.index(after: next)
    }
    return found
  }

  private static func same(_ a: Character, _ b: Character) -> Bool { String(a).compare(String(b), options: options) == .orderedSame }

  private static func nearly(_ term: String, in text: String) -> Bool {
    guard term.count >= 4 else { return false }
    let wanted = Array(term.folding(options: options, locale: nil))
    return text.folding(options: options, locale: nil).split { !$0.isLetter && !$0.isNumber }.contains { word in
      (wanted.count - 1...wanted.count + 1).contains { oneEdit(wanted, Array(word.prefix($0))) }
    }
  }

  private static func oneEdit(_ a: [Character], _ b: [Character]) -> Bool {
    let start = zip(a, b).prefix { $0 == $1 }.count
    let first = Array(a.dropFirst(start)), second = Array(b.dropFirst(start))
    return first.dropFirst() == second.dropFirst() || Array(first.dropFirst()) == second || first == Array(second.dropFirst())
      || first.count >= 2 && second.count >= 2 && first[0] == second[1] && first[1] == second[0]
        && first.dropFirst(2) == second.dropFirst(2)
  }
}
