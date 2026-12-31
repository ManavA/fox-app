import Foundation

package struct UsageReport: Codable, Equatable, Sendable {
  package struct Tokens: Codable, Equatable, Sendable {
    package var uncachedInputTokens = 0, cachedInputTokens = 0, cacheCreationTokens = 0, outputTokens = 0
    package var reasoningTokens = 0
    package init() {}
    package var total: Int { uncachedInputTokens + cachedInputTokens + cacheCreationTokens + outputTokens }
    static func += (a: inout Self, b: Self) {
      a.uncachedInputTokens += b.uncachedInputTokens
      a.cachedInputTokens += b.cachedInputTokens
      a.cacheCreationTokens += b.cacheCreationTokens
      a.outputTokens += b.outputTokens
      a.reasoningTokens += b.reasoningTokens
    }
    package init(from decoder: Decoder) throws {
      let fields = try decoder.container(keyedBy: CodingKeys.self)
      uncachedInputTokens = try fields.decode(Int.self, forKey: .uncachedInputTokens)
      cachedInputTokens = try fields.decode(Int.self, forKey: .cachedInputTokens)
      cacheCreationTokens = try fields.decode(Int.self, forKey: .cacheCreationTokens)
      outputTokens = try fields.decode(Int.self, forKey: .outputTokens)
      reasoningTokens = try fields.decodeIfPresent(Int.self, forKey: .reasoningTokens) ?? 0
    }
  }
  package struct Split: Codable, Equatable, Sendable {
    package var input = 0.0, cacheRead = 0.0, cacheWrite = 0.0, output = 0.0
    package var sum: Double { input + cacheRead + cacheWrite + output }
  }
  package struct Bucket: Codable, Equatable, Sendable {
    package let provider, model: String
    package let day, hourStart, sourcePath, costSource: String?
    package let totals: Tokens
    package let costUsd: Double
    package let cacheSavingsUsd, fastCostUsd, ultrafastCostUsd, speedPremiumUsd: Double?
    package let categoryCostUsd: Split?
    package let records, unpricedRecords, unpricedTokens, pricedCachedInputTokens: Int?
    var savingsKnown: (some: Bool, all: Bool) {
      let cached = totals.cachedInputTokens
      if let priced = pricedCachedInputTokens { return (priced > 0, priced >= cached) }
      let known = unpricedRecords ?? 0 == 0
        && (categoryCostUsd.map { costUsd - $0.sum < 1e-5 } ?? (costSource == "modelPriced"))
      return (known || cacheSavingsUsd ?? 0 != 0, known)
    }
  }
  package struct Source: Codable, Equatable, Sendable {
    package struct Fingerprint: Codable, Equatable, Sendable {
      package let hostId, provider, resolvedHomePath, volumeId: String
      package let physicalSourceId: String?
      var keys: [String] {
        let folder = [hostId, provider, resolvedHomePath, volumeId].joined(separator: "\0")
        return [folder] + (physicalSourceId.map { ["id\0" + provider + "\0" + $0] } ?? [])
      }
    }
    package let status: String
    package let fingerprint: Fingerprint?
    package let distinctSessions: Int?
    package let refreshing: Bool?
    package let message: String?
  }
  package struct Request: Codable, Equatable, Sendable {
    package let provider, instanceId, driver: String
    package let paths: [String]
  }

  package let contractVersion: Int?
  package let readAt: String?
  package var buckets: [Bucket]
  package var sources: [Source]
  package var accessRequests: [Request]?

  package var refreshing: Bool { sources.contains { $0.refreshing == true } }
}

package struct UsageWindow: Equatable, Sendable {
  package let days: Int
  package let now: Date
  package let calendar: Calendar

  package init(days: Int, now: Date = .now, calendar: Calendar = .current) {
    self.days = days
    self.now = now
    self.calendar = calendar
  }

  package var hourly: Bool { days == 1 }

  package func name(_ date: Date) -> String {
    let parts = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
  }

  package var dates: [Date] {
    let count = hourly ? 24 : days, unit = hourly ? Calendar.Component.hour : .day
    let last = calendar.dateInterval(of: unit, for: now)?.start ?? now
    return (0..<count).reversed().compactMap { calendar.date(byAdding: unit, value: -$0, to: last) }
  }

  package func input(refresh: Bool) -> [String: JSONValue] {
    let dates = dates
    var fields: [String: JSONValue] = ["sinceDay": .string(name(dates[0])), "untilDay": .string(name(now)),
      "timeZone": .string(calendar.timeZone.identifier)]
    if hourly {
      fields["resolution"] = .string("hour")
      fields["sinceTime"] = .string(dates[0].ISO8601Format())
      fields["untilTime"] = .string(now.ISO8601Format())
    }
    if refresh { fields["awaitRefresh"] = .bool(true) }
    return fields
  }
}

package struct UsageTotals: Equatable, Sendable {
  package struct Row: Equatable, Sendable {
    package let provider: String
    package var model: String?
    package var cost = 0.0, tokens = UsageReport.Tokens(), records = 0, unpriced = 0, unpricedTokens = 0
    package var sessions = 0
    package var costKnown: Bool { records == 0 || unpriced < records }
    package var perMillion: Double? {
      let priced = tokens.total - unpricedTokens
      return priced <= 0 || !costKnown ? nil : cost / Double(priced) * 1_000_000
    }
    package var cacheHit: Double? {
      let input = tokens.uncachedInputTokens + tokens.cachedInputTokens + tokens.cacheCreationTokens
      return input == 0 ? nil : Double(tokens.cachedInputTokens) / Double(input)
    }
  }
  package struct Period: Equatable, Sendable {
    package let date: Date
    package var cost = [String: Double](), tokens = [String: Int]()
    package func value(_ provider: String, tokens counting: Bool) -> Double {
      counting ? Double(tokens[provider] ?? 0) : cost[provider] ?? 0
    }
    package func total(tokens counting: Bool) -> Double {
      counting ? Double(tokens.values.reduce(0, +)) : cost.values.reduce(0, +)
    }
  }

  package var cost = 0.0, tokens = UsageReport.Tokens(), sessions = 0, savings = 0.0
  package var savingsPriced = false, savingsUnknown = false
  package var split = UsageReport.Split()
  package var fast = 0.0, ultrafast = 0.0, premium = 0.0, reported = 0, unpriced = 0, records = 0
  package var providers = [Row](), models = [Row](), periods = [Period]()
  package var duplicates = [String](), outdated = [String](), newer = [String]()

  package init(_ answers: [(name: String, report: UsageReport)], window: UsageWindow,
    hidden: Set<String> = [], model: (provider: String, name: String)? = nil)
  {
    let valid = answers.filter { (4...6).contains($0.report.contractVersion ?? 6) }
    outdated = answers.filter { ($0.report.contractVersion ?? 6) < 4 }.map(\.name)
    newer = answers.filter { ($0.report.contractVersion ?? 6) > 6 }.map(\.name)
    var owned = [Set<String>](repeating: [], count: valid.count)
    var openProviders = [Set<String>](repeating: [], count: valid.count)
    var claimed = Set<String>(), counts = [String: Int]()
    let order = valid.indices.sorted { (valid[$0].report.readAt ?? "") > (valid[$1].report.readAt ?? "") }
    for status in ["ok", "partial", "failed"] {
      for index in order {
        for source in valid[index].report.sources where source.status == status {
          guard let print = source.fingerprint else { continue }
          let repeated = print.keys.contains(where: claimed.contains)
          claimed.formUnion(print.keys)
          if repeated {
            duplicates.append(valid[index].name + ": " + print.resolvedHomePath)
            continue
          }
          owned[index].insert(print.provider + "\0" + print.resolvedHomePath)
          openProviders[index].insert(print.provider)
          counts[print.provider, default: 0] += source.distinctSessions ?? 0
        }
      }
    }
    let dates = window.dates
    var periods = dates.map { Period(date: $0) }
    var places = [String: Int]()
    for (index, date) in dates.enumerated() { places[window.hourly ? date.ISO8601Format() : window.name(date)] = index }
    var rows = [String: Row](), makers = [String: Row]()
    for (index, answer) in valid.enumerated() {
      let marked = answer.report.sources.contains { $0.fingerprint != nil }
      for bucket in answer.report.buckets where !hidden.contains(bucket.provider) {
        if let model, model.provider != bucket.provider || model.name != bucket.model { continue }
        if marked {
          guard bucket.sourcePath.map({ owned[index].contains(bucket.provider + "\0" + $0) })
            ?? openProviders[index].contains(bucket.provider) else { continue }
        }
        cost += bucket.costUsd
        tokens += bucket.totals
        if bucket.totals.cachedInputTokens > 0 {
          savings += bucket.cacheSavingsUsd ?? 0
          savingsPriced = savingsPriced || bucket.savingsKnown.some
          savingsUnknown = savingsUnknown || !bucket.savingsKnown.all
        }
        fast += bucket.fastCostUsd ?? 0
        ultrafast += bucket.ultrafastCostUsd ?? 0
        premium += bucket.speedPremiumUsd ?? 0
        records += bucket.records ?? 0
        unpriced += bucket.unpricedRecords ?? 0
        if bucket.costSource == "providerReported" { reported += bucket.records ?? 0 }
        if let part = bucket.categoryCostUsd {
          split.input += part.input
          split.cacheRead += part.cacheRead
          split.cacheWrite += part.cacheWrite
          split.output += part.output
        }
        let key = bucket.provider + "\0" + bucket.model
        func add(_ row: inout Row) {
          row.cost += bucket.costUsd
          row.tokens += bucket.totals
          row.records += bucket.records ?? 0
          row.unpriced += bucket.unpricedRecords ?? 0
          row.unpricedTokens += bucket.unpricedTokens ?? (bucket.records ?? 0 > 0
            ? bucket.totals.total * (bucket.unpricedRecords ?? 0) / (bucket.records ?? 1) : 0)
        }
        add(&rows[key, default: Row(provider: bucket.provider, model: bucket.model)])
        add(&makers[bucket.provider, default: Row(provider: bucket.provider)])
        let slot = window.hourly
          ? PageText.date(bucket.hourStart).flatMap { places[$0.ISO8601Format()] } : bucket.day.flatMap { places[$0] }
        if let slot {
          periods[slot].cost[bucket.provider, default: 0] += bucket.costUsd
          periods[slot].tokens[bucket.provider, default: 0] += bucket.totals.total
        }
      }
    }
    for (provider, count) in counts where !hidden.contains(provider) && count > 0 && model == nil {
      sessions += count
      makers[provider, default: Row(provider: provider)].sessions = count
    }
    self.periods = periods
    let ranked: (Row, Row) -> Bool = {
      ($0.cost, $0.tokens.total, $1.model ?? $1.provider) > ($1.cost, $1.tokens.total, $0.model ?? $0.provider)
    }
    models = rows.values.sorted(by: ranked)
    providers = makers.values.filter { $0.cost > 0 || $0.tokens.total > 0 }.sorted(by: ranked)
  }

  package var savingsText: String {
    if records == 0 || savingsUnknown && !savingsPriced { return "Unavailable" }
    return UsageText.usd(savings) + (savingsUnknown ? " (partial)" : "")
  }

  package func ranked(_ rows: [Row], tokens counting: Bool) -> [Row] {
    counting ? rows.sorted { ($0.tokens.total, $0.cost) > ($1.tokens.total, $1.cost) } : rows
  }
}

package enum UsageText {
  package static func usd(_ value: Double) -> String {
    value.formatted(.currency(code: "USD").locale(Locale(identifier: "en_US")))
  }

  package static func tokens(_ count: Int) -> String {
    let value = Double(count)
    guard abs(value) >= 1_000 else { return count.formatted(.number.locale(Locale(identifier: "en_US"))) }
    var unit = 0
    while abs(value) / pow(1_000, Double(unit + 1)) >= 999.5, unit < 3 { unit += 1 }
    let short = value / pow(1_000, Double(unit + 1))
    let digits = abs(short) >= 100 ? 0 : abs(short) >= 10 ? 1 : 2
    let step = pow(10, Double(digits))
    let text = ((short * step).rounded() / step).formatted(
      .number.precision(.fractionLength(0...digits)).locale(Locale(identifier: "en_US")))
    return text + ["K", "M", "B", "T"][unit]
  }

  package static func percent(_ share: Double) -> String {
    let percent = share * 100
    if percent > 0, percent < 0.1 { return "<0.1%" }
    if percent < 100, percent > 99.9 { return ">99.9%" }
    return percent.formatted(.number.precision(.fractionLength(1)).locale(Locale(identifier: "en_US"))) + "%"
  }

  package static let names = ["codex": "Codex", "claude": "Claude Code", "grok": "Grok", "cursor": "Cursor",
    "opencode": "OpenCode", "antigravity": "Antigravity", "pi": "Pi", "muse": "Muse Code",
    "githubCopilot": "GitHub Copilot"]
  package static let colors = ["claude": 0xd97757, "cursor": 0x8b8b8b, "opencode": 0x5b9bbd,
    "antigravity": 0x8c7bd1, "pi": 0x4d9f8a, "githubCopilot": 0xbe62bb, "muse": 0x0866ff]
  package static func name(_ provider: String) -> String { names[provider] ?? provider.capitalized }
  package static func driver(_ provider: String) -> String { provider == "claude" ? "claudeAgent" : provider }

  package static func reads(_ driver: String) -> String {
    switch driver {
    case "claudeAgent", "grok", "antigravity": "Session history and sign-in"
    case "opencode": "Usage database and Go key"
    case "cursor": "Account usage from Grok Build"
    default: "Session history"
    }
  }
}
