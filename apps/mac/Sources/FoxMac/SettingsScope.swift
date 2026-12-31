import Foundation

func distinctDisplayNames(_ names: [String]) -> [String] {
  var used = Set<String>()
  return names.map { name in
    var title = name
    var index = 2
    while !used.insert(title).inserted {
      title = "\(name) (\(index))"
      index += 1
    }
    return title
  }
}
