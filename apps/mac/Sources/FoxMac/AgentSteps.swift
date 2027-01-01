#if !FOX_STORE
  import FoxKit
  import SwiftUI

  /// Where a person is on the way to a signed-in agent.
  struct AgentSteps: Equatable {
    let installs: Bool
    let total, current: Int
    var first: Int { installs ? 2 : 1 }

    init(installs: Bool, total: Int, current: Int) {
      (self.installs, self.total, self.current) = (installs, total, current)
    }

    init?(_ row: SetupRow, _ auth: AgentSignIn?, opened: Bool, answered: Bool = false) {
      guard row.enabled, !row.signedIn, row.vendor == nil, row.driver != "github", row.driver != "opencode",
        row.canAuthenticate || SetupCommand.login(row.driver) != nil
      else { return nil }
      installs = row.driver != "cursor"
      let two = auth.map { $0.running && !answered && $0.hasTwoSteps } ?? false
      total = (installs ? 1 : 0) + (two ? 2 : 1)
      current = installs && !row.found ? 1 : (installs ? 2 : 1) + (two && opened ? 1 : 0)
      if total < 2 { return nil }
    }
  }

  extension AgentSignIn {
    /// A page or code to open, then something to enter.
    var hasTwoSteps: Bool {
      guard page != nil else { return false }
      return interaction?.type == "deviceCode" || interaction?.type == "credentials" || interaction?.acceptsCallback == true
    }
  }

  struct AgentStepCount: View {
    let steps: AgentSteps
    let style: Style?
    var body: some View {
      HStack(spacing: 8) {
        Text(said("Step %1$@ of %2$@", String(steps.current), String(steps.total))).font(.callout).foregroundStyle(.secondary)
        HStack(spacing: 3) {
          ForEach(1...steps.total, id: \.self) { step in
            Capsule().fill(step < steps.current ? Color(nsColor: style?.green ?? .systemGreen)
              : step == steps.current ? Color.primary : Color.secondary.opacity(0.3)).frame(width: 16, height: 2)
          }
        }.accessibilityHidden(true)
      }
      .fixedSize()
    }
  }

  struct AgentStep<Content: View>: View {
    let number: Int?
    var done = false
    @ViewBuilder let content: Content
    var body: some View {
      if let number {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
          Group {
            if done { Image(systemName: "checkmark").font(.system(size: 10, weight: .semibold)) }
            else { Text(verbatim: String(number)).font(.callout.monospacedDigit()) }
          }
          .foregroundStyle(.secondary).frame(width: 14)
          .accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 10) { content }
        }
        .accessibilityElement(children: .contain)
      } else {
        content
      }
    }
  }
#endif
