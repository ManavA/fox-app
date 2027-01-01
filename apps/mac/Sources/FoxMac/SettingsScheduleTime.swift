import AppKit
import FoxKit

/// One line for when a task runs. Its controls follow the chosen kind; the next run stands below.
@MainActor
final class ScheduleTime: Surface, NSTextFieldDelegate {
  static let height: CGFloat = 52
  private static let kinds = [("At a time", "fixed_time"), ("Every", "interval"), ("Once", "once"), ("On webhook", "webhook")]
  private static let units = [("minutes", 1), ("hours", 60), ("days", 1440)]
  private static let sets: [[Int]] = [[], [1, 2, 3, 4, 5], [0, 6]] + (0...6).map { [$0] }

  let kind: Choice
  let time = NSDatePicker(), moment = NSDatePicker()
  let count = LiteralTextField()
  let unit: Choice, days: Choice
  let next: NSTextField
  private let well = Surface()
  private let style: Style
  private let sets: [[Int]]
  private let now: () -> Date
  private let webhook: String?

  init(_ schedule: JSONValue, webhook: String? = nil, style: Style, now: @escaping () -> Date = { .now }) {
    self.webhook = webhook
    self.style = style
    self.now = now
    let type = schedule["type"]?.string
    let chosen = ScheduleText.weekdays(schedule)
    sets = Self.sets + (chosen.count == 7 || Self.sets.contains(chosen) ? [] : [chosen])
    let names = ["Every day", "Weekdays", "Weekends"] + ScheduleText.days
      + (sets.count > Self.sets.count ? [ScheduleText.short(chosen)] : [])
    let minutes = max(1, Int((schedule["everyMs"]?.number ?? 3_600_000) / 60_000))
    let step = Self.units.last { minutes.isMultiple(of: $0.1) } ?? Self.units[0]
    let kinds = webhook == nil ? Self.kinds.dropLast() : Self.kinds[...]
    kind = Choice("Schedule", kinds.map(\.0), kinds.first { $0.1 == type }?.0 ?? Self.kinds[0].0) { _ in }
    unit = Choice("Unit", Self.units.map(\.0), step.0) { _ in }
    days = Choice("Days to run", names, names[sets.firstIndex(of: chosen) ?? 0]) { _ in }
    next = style.label("", -2, style.muted)
    super.init(frame: .zero)
    well.paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    addSubview(well)
    count.stringValue = String(minutes / step.1)
    let clock = (schedule["timeOfDay"]?.string ?? "09:00").split(separator: ":").compactMap { Int($0) }
    let calendar = Calendar.current
    time.dateValue = calendar.date(bySettingHour: clock.first ?? 9, minute: clock.last ?? 0, second: 0, of: now()) ?? now()
    let hour = calendar.dateInterval(of: .hour, for: now())?.end ?? now()
    moment.dateValue = settingsDate(schedule["runAt"]?.string) ?? hour
    for (picker, elements, label) in [
      (time, NSDatePicker.ElementFlags.hourMinute, "Time"), (moment, [.yearMonthDay, .hourMinute], "Date and time"),
    ] as [(NSDatePicker, NSDatePicker.ElementFlags, String)] {
      picker.datePickerElements = elements
      picker.datePickerStyle = .textField
      picker.locale = NativeStrings.locale
      picker.isBezeled = false
      picker.isBordered = false
      picker.drawsBackground = false
      picker.font = style.settingsRowFont
      picker.textColor = style.text
      picker.target = self
      picker.action = #selector(changed)
      picker.setAccessibilityLabel(NativeStrings.text(label))
    }
    count.cell = ProjectNameCell(textCell: count.stringValue)
    count.isEditable = true
    count.isSelectable = true
    count.isBezeled = false
    count.drawsBackground = false
    count.font = style.settingsRowFont
    count.textColor = style.text
    count.alignment = .right
    count.delegate = self
    count.paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    count.setAccessibilityLabel(NativeStrings.text("Number"))
    for choice in [kind, unit, days] {
      choice.useSettingsStyle(style)
      choice.choose = { [weak self] _ in self?.changed() }
      choice.sizeToFit()
    }
    changed()
  }

  required init?(coder: NSCoder) { fatalError() }

  var isDaily: Bool { type == "fixed_time" }
  var isWebhook: Bool { type == "webhook" }
  var switched: () -> Void = {}

  private var type: String { Self.kinds[max(0, kind.indexOfSelectedItem)].1 }

  var value: JSONValue? {
    switch type {
    case "webhook": return .object(["type": .string(type)])
    case "interval":
      guard let number = Int(count.stringValue.trimmingCharacters(in: .whitespaces)), number > 0 else { return nil }
      let minutes = number.multipliedReportingOverflow(by: Self.units[unit.indexOfSelectedItem].1)
      guard !minutes.overflow, minutes.partialValue <= 525_600 else { return nil }
      return .object(["type": .string(type), "everyMs": .number(Double(minutes.partialValue) * 60_000)])
    case "once":
      guard moment.dateValue > now() else { return nil }
      return .object(["type": .string(type), "runAt": .string(ISO8601DateFormatter().string(from: moment.dateValue))])
    default:
      let parts = Calendar.current.dateComponents([.hour, .minute], from: time.dateValue)
      var value: [String: JSONValue] = ["type": .string(type),
        "timeOfDay": .string(String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0))]
      let chosen = sets[max(0, days.indexOfSelectedItem)]
      if !chosen.isEmpty { value["weekdays"] = .array(chosen.map { .number(Double($0)) }) }
      return .object(value)
    }
  }

  var problem: String {
    type == "once" ? "Choose a date and time to come." : "Enter a whole number, up to one year."
  }

  func controlTextDidChange(_ notification: Notification) { changed() }

  @objc private func changed() {
    if isWebhook {
      next.stringValue = webhook.map(NativeStrings.text) ?? ""
      next.textColor = style.muted
      needsLayout = true
      switched()
      return
    }
    let date = value.flatMap { ScheduleText.next($0, after: now()) }
    next.stringValue = date.map { NativeStrings.format("Next run %@", ScheduleText.day($0)) } ?? NativeStrings.text(problem)
    next.textColor = date == nil ? style.red : style.muted
    needsLayout = true
    switched()
  }

  override func layout() {
    super.layout()
    let type = type
    var x: CGFloat = 0
    func place(_ view: NSView, _ width: CGFloat, _ kinds: String...) {
      view.isHidden = !kinds.isEmpty && !kinds.contains(type)
      guard !view.isHidden else { return }
      put(view, x, 0, min(width, bounds.width - x), 28)
      x += width + 8
    }
    well.isHidden = type == "interval" || type == "webhook"
    place(kind, kind.titleWidth)
    for (picker, name) in [(time, "fixed_time"), (moment, "once")] {
      let size = picker.intrinsicContentSize
      picker.isHidden = name != type
      guard !picker.isHidden else { continue }
      put(well, x, 0, size.width + 16, 28)
      put(picker, x + 8, floor((28 - size.height) / 2), size.width, size.height)
      x += size.width + 24
    }
    place(days, days.titleWidth, "fixed_time")
    place(count, 56, "interval")
    place(unit, unit.titleWidth, "interval")
    put(next, 0, 34, bounds.width, 18)
  }
}

extension ScheduleText {
  static func next(_ schedule: JSONValue, after now: Date, calendar: Calendar = .current) -> Date? {
    switch schedule["type"]?.string {
    case "interval": return schedule["everyMs"]?.number.map { now.addingTimeInterval($0 / 1000) }
    case "once": return settingsDate(schedule["runAt"]?.string).flatMap { $0 > now ? $0 : nil }
    default:
      let clock = (schedule["timeOfDay"]?.string ?? "").split(separator: ":").compactMap { Int($0) }
      guard clock.count == 2 else { return nil }
      let chosen = weekdays(schedule)
      return (0...7).lazy.compactMap { offset -> Date? in
        guard let day = calendar.date(byAdding: .day, value: offset, to: now),
          let date = calendar.date(bySettingHour: clock[0], minute: clock[1], second: 0, of: day), date > now,
          chosen.isEmpty || chosen.contains(calendar.component(.weekday, from: date) - 1) else { return nil }
        return date
      }.first
    }
  }

  @MainActor static func day(_ date: Date) -> String {
    let format = DateFormatter()
    format.locale = NativeStrings.locale
    format.dateStyle = .medium
    format.timeStyle = .short
    format.doesRelativeDateFormatting = true
    format.formattingContext = .middleOfSentence
    return format.string(from: date)
  }

  @MainActor static func short(_ chosen: [Int]) -> String {
    chosen.map { String(NativeStrings.text(days[$0]).prefix(3)) }.joined(separator: ", ")
  }
}
