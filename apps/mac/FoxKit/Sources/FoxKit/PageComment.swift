import Foundation

package struct PageElement: Codable, Sendable, Equatable {
  let pageUrl, pageTitle, tagName, selector, htmlPreview: String
  var componentName = WireNull()
  var source = WireNull()
  var styles = ""

  package static func == (a: Self, b: Self) -> Bool {
    a.pageUrl == b.pageUrl && a.pageTitle == b.pageTitle && a.tagName == b.tagName && a.selector == b.selector
      && a.htmlPreview == b.htmlPreview && a.styles == b.styles
  }
}

extension TerminalMessageContext.Record {
  /// A remark about a part of a web page. Without a tag it is about an area.
  package init(page: String, title: String, label: String, comment: String, selector: String, tag: String, html: String) {
    let id = UUID().uuidString.lowercased()
    version = 1
    kind = "preview-annotation"
    contextId = "preview-annotation_" + id
    let clean = label.components(separatedBy: CharacterSet(charactersIn: "[]\\").union(.newlines)).joined(separator: " ")
    self.label = Self.limit(clean.isEmpty ? "Page" : clean, to: 200)
    terminalId = nil
    terminalLabel = nil
    lineStart = nil
    lineEnd = nil
    sectionId = nil
    sectionTitle = nil
    filePath = nil
    rangeLabel = nil
    startIndex = nil
    endIndex = nil
    diff = nil
    fenceLanguage = nil
    let page = Self.limit(page, to: 2048), selector = Self.limit(selector, to: 2048)
    text = [comment, "Page: " + page, selector.isEmpty ? "" : "Element: " + selector]
      .filter { !$0.isEmpty }.joined(separator: "\n")
    annotationId = id
    pageUrl = page
    pageTitle = Self.limit(title, to: 2048)
    self.comment = Self.limit(comment, to: 8000)
    targetSummary = self.label
    styleChanges = []
    if tag.isEmpty {
      regionCount = 1
    } else {
      elements = [PageElement(pageUrl: page, pageTitle: Self.limit(title, to: 2048), tagName: Self.limit(tag, to: 255),
        selector: selector, htmlPreview: Self.limit(html, to: 8000))]
      elementIds = ["element-1"]
    }
  }
}
