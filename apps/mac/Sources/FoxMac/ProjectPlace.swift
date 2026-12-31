import Foundation

enum ProjectPlace {
  static func needsConsent(_ path: String) -> Bool {
    path.range(of: #"^(/Volumes/|/Users/[^/]+/(Desktop|Documents|Downloads|Library/Mobile Documents)(/|$))"#,
      options: [.regularExpression, .caseInsensitive]) != nil
  }
}
