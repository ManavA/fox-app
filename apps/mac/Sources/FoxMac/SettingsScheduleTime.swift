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
  private let original: JSONValue?
  private let paused: Bool
  private let zone: TimeZone?
  private var opened = ""

  /// `saved` keeps a schedule that is not touched as it is, also one that this line cannot show exactly.
  init(_ schedule: JSONValue, webhook: String? = nil, saved: Bool = false, paused: Bool = false, zone: TimeZone? = nil,
    style: Style, now: @escaping () -> Date = { .now }) {
    original = saved ? schedule : nil
    self.paused = paused
    self.zone = zone
    self.webhook = webhook
    self.style = style
    self.now = now
    let type = schedule["type"]?.string
    let chosen = ScheduleText.weekdays(schedule)
    sets = Self.sets + (chosen.count == 7 || Self.sets.contains(chosen) ? [] : [chosen])
    let names = ["Every day", "Weekdays", "Weekends"] + ScheduleText.days
      + (sets.count > Self.sets.count ? [ScheduleText.short(chosen)] : [])
    let minutes = (schedule["everyMs"]?.number ?? 3_600_000) / 60_000
    let step = Self.units.last { minutes.truncatingRemainder(dividingBy: Double($0.1)) == 0 } ?? Self.units[0]
    let kinds = webhook == nil ? Self.kinds.dropLast() : Self.kinds[...]
    kind = Choice("Schedule", kinds.map(\.0), kinds.first { $0.1 == type }?.0 ?? Self.kinds[0].0) { _ in }
    unit = Choice("Unit", Self.units.map(\.0), step.0) { _ in }
    days = Choice("Days to run", names, names[sets.firstIndex(of: chosen) ?? 0]) { _ in }
    next = style.label("", -2, style.muted)
    super.init(frame: .zero)
    next.lineBreakMode = .byWordWrapping
    next.maximumNumberOfLines = 0
    next.cell?.wraps = true
    well.paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    addSubview(well)
    count.stringValue = (minutes / Double(step.1)).formatted(.number.grouping(.never).precision(.fractionLength(0...3)).locale(NativeStrings.locale))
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
    opened = state
    changed()
  }

  required init?(coder: NSCoder) { fatalError() }

  /// The line below wraps when its words are long.
  var wanted: CGFloat {
    let size = next.sizeThatFits(NSSize(width: bounds.width > 1 ? bounds.width : 468, height: .greatestFiniteMagnitude))
    return max(Self.height, 34 + ceil(size.height))
  }
  var isDaily: Bool { type == "fixed_time" }
  var isWebhook: Bool { type == "webhook" }
  var switched: () -> Void = {}

  private var type: String { Self.kinds[max(0, kind.indexOfSelectedItem)].1 }

  private var state: String {
    [type, count.stringValue, "\(unit.indexOfSelectedItem)", "\(time.dateValue)", "\(moment.dateValue)", "\(days.indexOfSelectedItem)"]
      .joined(separator: "|")
  }
  private var untouched: JSONValue? { state == opened ? original : nil }

  var value: JSONValue? {
    if let untouched { return untouched }
    switch type {
    case "webhook": return .object(["type": .string(type)])
    case "interval":
      let text = count.stringValue.trimmingCharacters(in: .whitespaces).replacing(",", with: ".")
      guard let number = Double(text) else { return nil }
      let minutes = number * Double(Self.units[unit.indexOfSelectedItem].1)
      guard (1...525_600).contains(minutes) else { return nil }
      return .object(["type": .string(type), "everyMs": .number((minutes * 60_000).rounded())])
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
    type == "once" ? "Choose a date and time to come." : "Enter a number, from one minute up to one year."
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
    var calendar = Calendar.current
    if let zone { calendar.timeZone = zone }
    let date = value.flatMap { ScheduleText.next($0, after: now(), calendar: calendar) }
    let fine = date != nil || untouched != nil
    if let date, !paused {
      let run = NativeStrings.format("Next run %@", ScheduleText.day(date))
      next.stringValue = (isDaily ? ScheduleText.zone(zone, at: date) : nil).map { run + ". " + said("The time above is in %1$@.", $0) } ?? run
    } else {
      next.stringValue = NativeStrings.text(!fine ? problem : date == nil ? "This time has passed." : "This task is paused. Turn it on in the list.")
    }
    next.toolTip = next.stringValue
    next.textColor = fine ? style.muted : style.red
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
    put(next, 0, 34, bounds.width, max(18, bounds.height - 34))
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

  /// The name of a time zone whose clock differs from the one of this Mac.
  @MainActor static func zone(_ zone: TimeZone?, at date: Date = .now) -> String? {
    guard let zone, zone.secondsFromGMT(for: date) != TimeZone.current.secondsFromGMT(for: date) else { return nil }
    if ["Etc/UTC", "UTC", "GMT"].contains(zone.identifier) { return "UTC" }
    return zone.localizedName(for: .shortGeneric, locale: NativeStrings.locale) ?? zone.identifier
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
