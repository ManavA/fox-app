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
  static let sidebarFooterButton: CGFloat = 28
  static let sidebarEmptySettledBottom: CGFloat = 80
  static let sidebarEmptySettledHeight: CGFloat = 24
  static let sidebarEmptyLabelInset: CGFloat = 22
  static let sidebarEmptyRowHeight: CGFloat = 52
  static let sidebarMetaHeight: CGFloat = 18
  static let sidebarFilterWidth: CGFloat = 28
  static let sidebarFooterInset: CGFloat = 6
  static let sidebarResizeWidth: CGFloat = 6
  static let windowControlsGap: CGFloat = 38
  static let sidebarBrandGap: CGFloat = 36
  static let sidebarBrandHeight: CGFloat = 40
  static let sidebarBrandMinimumWidth: CGFloat = 180
  static let sidebarCountWidth: CGFloat = 24
  static let toolbarProjectMaximum: CGFloat = 180
  static let toolbarProjectInset: CGFloat = 14
  static let toolbarChangesInset: CGFloat = 22
  static let poppedWindow = NSSize(width: 720, height: 820)
  static let promptAttachmentGap: CGFloat = 8
  static let emptyWorkspaceListWidth: CGFloat = 360
  static let emptyWorkspaceListGap: CGFloat = 18
  static let emptyWorkspaceReopenGap: CGFloat = 12
  static let tabInset: CGFloat = 8
  static let tabHeight: CGFloat = 28
  static let chromeControl: CGFloat = 28
  static let toolbarTrailingInset: CGFloat = 8
  static let splitControlWidth: CGFloat = 58
  static let sidebarToggleY: CGFloat = 6
  static let tabCloseSize = NSSize(width: 28, height: 28)
  static let tabCloseInset: CGFloat = 4
  static let tabCloseSlot = tabCloseSize.width + tabCloseInset
  static let tabGap: CGFloat = 4
  static let tabMinimumWidth: CGFloat = 72
  static let tabMaximumWidth: CGFloat = 220
  static let tabMaximumMonoWidth: CGFloat = 310
  static let tabFade: CGFloat = 20
  static let toolbarGap: CGFloat = 4
  static let toolbarGroupGap: CGFloat = 16
  static let contextSymbolX: CGFloat = 9
  static let contextLabelX: CGFloat = 27
  static let contextTrailing: CGFloat = 13
  static let toolbarSymbolX: CGFloat = 6
  static let toolbarLabelX: CGFloat = 22
  static let composerActionBaseline: CGFloat = 38
  static let composerActionHeight = chromeControl
  static let codeHeaderTrailingInset: CGFloat = 8
  static let codeHeaderGap: CGFloat = 4
  static let jumpSize = chromeControl
  static let jumpMargin: CGFloat = 12
  static let sidebarAttentionRoom: CGFloat = 32
  static let jumpGap: CGFloat = 4
  static let jumpLane: CGFloat = 40
  static let tabPadding: CGFloat = 12
  static let tabCloseGap: CGFloat = 4
  static let sidebarRowHeight: CGFloat = 36
  static let projectRowHeight: CGFloat = 40

  static let column: CGFloat = 1400
  static let narrowColumn: CGFloat = 780
  static let chatGutter: CGFloat = 48
  static let mediumChatGutter: CGFloat = 24
  static let compactChatGutter: CGFloat = 12
  static let sidebarBreakpoint: CGFloat = 768
  static let bodyLineHeight: CGFloat = 24.75
  static let promptLineHeight: CGFloat = 22.75
  static let promptInset: CGFloat = 12
  static let promptRadius: CGFloat = 16
  static let messageGap: CGFloat = 24
  static let runStepsGap: CGFloat = 8
  static let pictureHeight: CGFloat = 192
  static let pictureWidth: CGFloat = 320
  static let promptFoldHeight: CGFloat = 352
  static let promptFoldedHeight: CGFloat = 176
  static let runHeaderHeight: CGFloat = 35.75
  static let runHeaderLeading: CGFloat = 4
  static let runHeaderTextTop: CGFloat = 5
  static let runBodyGap: CGFloat = 13.25
  static let stepInset: CGFloat = 16
  static let stepSymbolInset: CGFloat = 11
  static let stepChevronInset: CGFloat = 2
  static let stepTextInset: CGFloat = 37
  static let stepTrailingInset: CGFloat = 24
  static let stepPitch: CGFloat = 24
  static let stepTail: CGFloat = 2
  static let stepParagraphGap: CGFloat = 17
  static let answerRuleGap: CGFloat = 16
  static let answerInset: CGFloat = 8
  static let answerHeadingHeight: CGFloat = 16
  static let answerBodyOffset: CGFloat = 33
  static let listIndent: CGFloat = 20
  static let listMarkerType: CGFloat = 19
  static let listSpacing: CGFloat = 4
  static let tableLineHeight: CGFloat = 23.1
  static let tableHeaderPadding: CGFloat = 8.3
  static let tableBodyPadding: CGFloat = 6.7
  static let tableOuterPadding: CGFloat = 5.6
  static let tableCellPadding: CGFloat = 12
  static let tableCopySpace: CGFloat = 28
  static let tableNaturalWidth: CGFloat = 320
  static let tableWordWidth: CGFloat = 240
  nonisolated static let splitContentMinimum: CGFloat = 760
  static let messageBottomGap: CGFloat = 8
  static let conversationTopGap: CGFloat = 24
  static let composerTranscriptGap: CGFloat = 6
  static let pickerGroupTop: CGFloat = 8
  static let pickerHeaderGap: CGFloat = 4
  static let pickerContentInset: CGFloat = 16
  static let composerHeight: CGFloat = 112
  static let composerGrowth: CGFloat = 157
  static let composerShare: CGFloat = 0.4
  static let compactComposerHeight: CGFloat = 84
  static let composerTextInset: CGFloat = 16
  static let composerActionInset: CGFloat = 8
  static let sendSize: CGFloat = 32

  static let composerCompactThreshold: CGFloat = 355
  static let composerQueueRow: CGFloat = 28
  static let findWidth: CGFloat = 352
  static let findHeight: CGFloat = 38
  static let findInset: CGFloat = 12
  static let findStackedWidth: CGFloat = 240
  static let composerSessionHeight: CGFloat = 25
  static let composerWarningHeight: CGFloat = 18
  static let composerAttachmentHeight: CGFloat = 60
  static let composerPicture: CGFloat = 48
  static let approvalCommandMaximum: CGFloat = 132
  static let composerBottomInset: CGFloat = 19
  static let composerStatusHeight: CGFloat = 29
  static let composerTextTop: CGFloat = 16
  static let promptTopLead: CGFloat = 2.5
  static let composerAttachmentTextTop: CGFloat = 72
  static let composerEditorInset: CGFloat = 11
  static let composerEditorBottom: CGFloat = 45
  static let composerSendRestingSlot: CGFloat = 52
  static let composerSendWorkingSlot: CGFloat = 123
  static let composerQuestionSlot: CGFloat = 163
  static let composerAlternateSendSlot: CGFloat = 25
  static let composerOverflowWidth: CGFloat = 26
  static let composerMicrophoneWidth: CGFloat = 24
  static let composerToolGap: CGFloat = 11
  static let composerResumeWidth: CGFloat = 78
  static let composerModelPadding: CGFloat = 15
  static let composerModelLeadingClearance: CGFloat = 42
  static let composerContextGap: CGFloat = 4
  static let composerContextHeight: CGFloat = 26
  static let chatDetailsWidth: CGFloat = 96
  static let chatDetailsHeight: CGFloat = 28
  static let proofInset: CGFloat = 9
  static let proofIconGap: CGFloat = 6
  static let proofLabelHeight: CGFloat = 18
  static let proofHeaderHeight: CGFloat = 34
  static let proofEvidenceGap: CGFloat = 4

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
  static let codeHeaderBadge: CGFloat = 16
  static let codeBaselineStep: CGFloat = 20
  static let codeBottomPadding: CGFloat = 10
  static let blockGap: CGFloat = 16
  static let proofTopGap: CGFloat = 16
  static let detailsTopGap: CGFloat = 8

  static let foldSymbol: CGFloat = 9
  static let symbolTextGap: CGFloat = 4
  static let stoppedAnswerGap: CGFloat = 13
  static let fileBadgeGap: CGFloat = 2
  static let detailsSymbolInset: CGFloat = 6
  static let outputBottomPadding: CGFloat = 8
  static let disclosureSymbol: CGFloat = 12
  static let sidebarTitleOffset: CGFloat = 90
  static let compactSymbol: CGFloat = 14
  static let standardSymbol: CGFloat = 16
  static let utilitySymbol: CGFloat = 20
  static let thinStroke: CGFloat = 1.25
  static let focusWidth: CGFloat = 2
  static let sidebarGrainOpacity: CGFloat = 0.035
  static let t3ChatGrainOpacity: CGFloat = 7 / 255
  static let symbolWeight: NSFont.Weight = .light

  static func chatInset(for width: CGFloat) -> CGFloat {
    if width >= 960 { return chatGutter }
    return width >= 640 ? mediumChatGutter : compactChatGutter
  }

  static func chatColumn(in width: CGFloat, maximum: CGFloat) -> CGRect {
    let column = max(0, min(maximum, width - 2 * chatInset(for: width)))
    return CGRect(x: (width - column) / 2, y: 0, width: column, height: 0)
  }

  nonisolated static func hairline(scale: CGFloat) -> CGFloat { 1 / max(1, scale) }

  static func hairline(in window: NSWindow?) -> CGFloat {
    hairline(scale: window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 1)
  }
}
