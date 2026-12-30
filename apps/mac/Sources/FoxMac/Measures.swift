import AppKit

@MainActor enum Measures {
  nonisolated static let sidebarWidth: CGFloat = 256
  static let toolbarHeight: CGFloat = 44
  static let sidebarInset: CGFloat = 8
  static let rowInset: CGFloat = 10
  static let sidebarSearchY: CGFloat = 59
  static let sidebarActionsY: CGFloat = 88
  static let sidebarActionPitch: CGFloat = 30
  static let sidebarListY: CGFloat = 154
  static let sidebarFooterButton: CGFloat = 36
  static let sidebarEmptySettledBottom: CGFloat = 80
  static let sidebarEmptySettledHeight: CGFloat = 24
  static let sidebarEmptyLabelInset: CGFloat = 22
  static let sidebarEmptyRowHeight: CGFloat = 52
  static let sidebarMetaHeight: CGFloat = 18
  static let sidebarFilterWidth: CGFloat = 28
  static let tabInset: CGFloat = 8
  static let tabHeight: CGFloat = 28
  static let chromeControl: CGFloat = 28
  static let toolbarTrailingInset: CGFloat = 6
  static let splitControlWidth: CGFloat = 64
  static let sidebarToggleY: CGFloat = 6
  static let tabCloseSize = NSSize(width: 22, height: 23)
  static let tabCloseInset: CGFloat = 3
  static let tabCloseSlot = tabCloseSize.width + tabCloseInset
  static let composerActionBaseline: CGFloat = 38
  static let composerActionHeight = chromeControl
  static let codeHeaderTrailingInset: CGFloat = 8
  static let codeHeaderGap: CGFloat = 4
  static let jumpSize = chromeControl
  static let jumpMargin: CGFloat = 12
  static let tabPadding: CGFloat = 12
  static let tabCloseGap: CGFloat = 8
  static let sidebarRowHeight: CGFloat = 36
  static let projectRowHeight: CGFloat = 40

  static let column: CGFloat = 1088
  static let narrowColumn: CGFloat = 780
  static let chatGutter: CGFloat = 48
  static let compactChatGutter: CGFloat = 16
  static let composerHeight: CGFloat = 112
  static let compactComposerHeight: CGFloat = 84
  static let composerTextInset: CGFloat = 16
  static let composerActionInset: CGFloat = 8
  static let sendSize: CGFloat = 32

  static let highlightRadius: CGFloat = 4
  static let rowRadius: CGFloat = 6
  static let controlRadius: CGFloat = 8
  static let cardRadius: CGFloat = 12
  static let composerRadius: CGFloat = 16
  static let inlineCodeScale: CGFloat = 0.89
  static let inlineCodeVerticalPadding: CGFloat = 0.1
  static let inlineCodeHorizontalPadding: CGFloat = 0.35
  static let codePadding: CGFloat = 14
  static let codeHeaderHeight: CGFloat = 32
  static let codeHeaderControl: CGFloat = 24
  static let codeBadgeSize: CGFloat = 12
  static let codeBadgeType: CGFloat = 7
  static let codeBaselineStep: CGFloat = 20
  static let codeBottomPadding: CGFloat = 12
  static let blockGap: CGFloat = 10
  static let proofTopGap: CGFloat = 36
  static let proofBottomGap: CGFloat = 16
  static let detailsBottomGap: CGFloat = 12
  static let tablePadding: CGFloat = 8

  static let disclosureSymbol: CGFloat = 12
  static let sidebarTitleOffset: CGFloat = 90
  static let compactSymbol: CGFloat = 14
  static let standardSymbol: CGFloat = 16
  static let utilitySymbol: CGFloat = 20
  static let thinStroke: CGFloat = 1.25
  static let focusWidth: CGFloat = 2
  static let sidebarGrainOpacity: CGFloat = 0.018
  static let sidebarMaterialOpacity: CGFloat = 0.05
  static let symbolWeight: NSFont.Weight = .light

  static func chatInset(for width: CGFloat) -> CGFloat {
    width >= 700 ? chatGutter : compactChatGutter
  }

  nonisolated static func hairline(scale: CGFloat) -> CGFloat { 1 / max(1, scale) }

  static func hairline(in window: NSWindow?) -> CGFloat {
    hairline(scale: window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 1)
  }
}
