import Foundation

extension Tour {
  static let find = TourStep("Press ⌘K and type what you want, for example “%1$@” or “%2$@”.", .search, names: ["Theme", "Computers"])
  private static let agent = "For your own work: an agent that is set up."
  private static let connected = "For your own work: a computer with Fox that is connected."

  static func cards(_ edition: TourEdition, offers: Set<TourCard.Offer>) -> [TourCard] {
    var list = all.filter { card in card.offer.map(offers.contains) ?? true }
    guard edition != .direct else { return list }
    list.removeAll { ["local-models", "terminals", "computer", "super-agent", "voice"].contains($0.id) }
    // The edition with the engine runs its own agent, but no groups and no tasks at set times.
    let remote = edition == .store ? ["changes", "race", "commander", "models", "tasks"] : ["race", "commander", "tasks"]
    for index in list.indices {
      if remote.contains(list[index].id) { list[index].needs = connected }
      guard list[index].id == "beside" else { continue }
      list[index].text = "Put the changes or a web page beside a chat."
      list[index].steps[1] = .init("Each chat is a tab at the top. Drag a tab to move it, and press + for a new one.", .tabs)
    }
    if let phone = list.firstIndex(where: { $0.id == "phone" }) { list.insert(list.remove(at: phone), at: 0) }
    return list
  }

  static let all: [TourCard] = [
    .init(id: "beside", group: .work, symbol: "rectangle.split.2x1", hue: .blue, title: "Two things side by side",
      text: "Put a terminal, the changes or a web page beside a chat.", offer: .beside, steps: [
        .init("Press the marked button and choose what opens beside the chat, for example “%1$@”. Drag the line between the two to change their size. A chat that has begun also offers its files and its changes.", .split, names: ["Files"]),
        .init("Each chat and terminal is a tab at the top. Drag a tab to move it, and press + for a new one. On a narrow screen the tabs are a menu.", .tabs),
      ]),
    .init(id: "changes", group: .work, symbol: "plus.forwardslash.minus", hue: .green, title: "See and undo changes",
      text: "Look at every line that an agent changed, and take back what you do not want.", needs: agent, steps: [
        .init("Press the marked button. It shows what this chat changed.", .example),
      ]),
    .init(id: "race", group: .work, symbol: "flag.checkered", hue: .orange, title: "Several agents on one task",
      text: "Give two or more agents the same task, compare, and keep the best result.",
      needs: "For your own work: two agents that are set up.", offer: .race, steps: [
        .init("Write a task, open the marked menu and choose “%1$@”. Each agent works in its own copy of the project.", .race, names: ["Race this task"]),
        .init("An agent can also lead a group. Ask for it in a chat: \"Start a group: one agent for the tests, one for the docs.\" Here you choose what its workers use.", .setting(.threads, "Swarm workers")),
      ]),
    .init(id: "commander", group: .work, symbol: "point.3.connected.trianglepath.dotted", hue: .purple, title: "Commander",
      text: "A plan that carries a change of one project into your others.",
      needs: "For your own work: Git, and an agent that is set up.", offer: .commander, since: 2, steps: [
        .init("This plan is for two small sample projects: when the prices change, the shop gets the new prices. Read when it starts, what the agent does and what Fox checks.", .plan),
        .init("If Workflows are off, turn them on in the plan. Then press “%1$@”. A recorded agent does it one time in a copy of the shop, and Fox runs the check itself.", .planTry, names: ["Try once"]),
        .init("Press “%1$@”. Only you can do that: an agent can write a plan, but not turn it on.", .planOn, names: ["Turn on"]),
        .init("Now change the prices. If the plan is on, it starts by itself and shows its result. Nothing is added to the shop until you do it.", .plan, button: "Change the prices"),
      ]),
    .init(id: "models", group: .work, symbol: "cpu", hue: .indigo, title: "Model, thinking and speed",
      text: "Choose which model answers, how long it thinks and how fast it is.", needs: agent, offer: .agent, steps: [
        .init("Press the marked button to choose the agent, the model, the thinking and the speed. You can change them in the middle of a chat.", .model),
      ]),
    .init(id: "permissions", group: .work, symbol: "checkmark.shield", hue: .teal, title: "What an agent may do",
      text: "Decide for each chat whether an agent asks before it acts.", offer: .chat, steps: [
        .init("The marked button shows what this chat may do. Press it to change that.", .permission),
        .init("This is the choice for every new chat.", .setting(.threads, "Permissions")),
      ]),
    .init(id: "memory", group: .know, symbol: "tray.full", hue: .purple, title: "Shared memory",
      text: "Decisions from earlier chats stay with the project, whichever agent answers.",
      needs: "For your own work: FoxDB, which setup installs with one button.", offer: .memory, steps: [
        .init("The saved decisions are here. You can search them, and see a map of the code.", .memory),
      ]),
    .init(id: "skills", group: .know, symbol: "wand.and.stars", hue: .pink, title: "Skills",
      text: "Short instructions that agents follow for a kind of work, such as a review.", offer: .skills, steps: [
        .init("Fox gives its skills to every agent that can take them. Here you choose.", .setting(.agents, "Fox skills")),
        .init("Your own skills are here. In a chat, type $ to use one.", .setting(.agents, "Saved skills")),
      ]),
    .init(id: "tasks", group: .know, symbol: "calendar.badge.clock", hue: .red, title: "Scheduled tasks",
      text: "An agent does a task at the times you choose, such as every morning.",
      needs: "For your own work: an agent, and a computer that is awake at that time.", offer: .tasks, steps: [
        .init("Press “%1$@”, write the task, and choose the days and the time. Each run is a chat that you can read later.", .setting(.scheduling, "New task"), names: ["New task"]),
      ]),
    .init(id: "learning", group: .know, symbol: "graduationcap", hue: .orange, title: "Learning",
      text: "When a check fails, Fox can suggest a short rule for the next chats.",
      needs: "For your own work: a project with checks.", offer: .learning, steps: [
        .init("Turn learning on here. You read each suggestion first, and no agent gets a rule that you did not choose.", .setting(.learning, "Learning and getting better")),
      ]),
    .init(id: "decisions", group: .know, symbol: "point.3.connected.trianglepath.dotted", hue: .blue, title: "Decision engine",
      text: "Small choices that Fox makes on your computer, such as which worker needs you.", offer: .decisions, steps: [
        .init("Rules decide first. A local model can help when the rules have no answer. Here you turn each choice on or off.", .setting(.decisionEngine, "Use local model decisions")),
      ]),
    .init(id: "local-models", group: .know, symbol: "memorychip", hue: .graphite, title: "Local models",
      text: "Models that run on your own computer, for small choices, titles and messages.",
      needs: "For your own work: free space and memory. The page shows how much.", offer: .decisions, steps: [
        .init("The first line shows what this computer can run. Nothing is downloaded until you choose a model.", .setting(.localModels, "This computer")),
      ]),
    .init(id: "terminals", group: .computer, symbol: "terminal", hue: .graphite, title: "Terminals",
      text: "A terminal beside your chat, on the same computer and in the same folder.", offer: .terminal, steps: [
        .init("Press the marked button and choose “%1$@”. Then type a command.", .split, names: ["Terminal"]),
      ]),
    .init(id: "computer", group: .computer, symbol: "cursorarrow.rays", hue: .blue, title: "Computer control",
      text: "Agents can see and use the apps on your computer.", steps: [
        .init("Turn it on here. Fox leads you through the permissions, one at a time. It stays off until you do.", .setting(.permissions, "Computer control")),
        .init("While an agent is in control, a small window with a \"Stop\" button stays on the screen. After you press it, no agent gets control back until you send a new message.", .setting(.permissions, "Computer control")),
      ]),
    .init(id: "super-agent", group: .computer, symbol: "bolt.fill", hue: .red, title: "Super agent mode",
      text: "One switch that gives every agent all permissions, in every chat.",
      needs: "Only the Fox desktop app can turn it on, and it asks you first.", offer: .superAgent, steps: [
        .init("Leave this off for now. While it is on, agents ask nothing: they can sign in, buy, send and delete in your name. You can turn it off at any time in the sidebar.", .setting(.general, "Super agent mode")),
      ]),
    .init(id: "browser", group: .computer, symbol: "globe", hue: .teal, title: "Web page beside the chat",
      text: "Open the page you build beside the chat, and point at what should change.", offer: .browser, steps: [
        .init("Press the marked button and choose “%1$@”.", .split, names: ["Preview"]),
      ]),
    .init(id: "phone", group: .computer, symbol: "iphone", hue: .green, title: "Phone and other computers",
      text: "Read and answer your chats from a phone, or work on another computer.",
      needs: "For your own work: a phone in the same network, or Tailscale.", offer: .phone, steps: [
        .init("Pair a phone here. It opens Fox in its browser, with nothing to install.", .setting(.access, "Phone or tablet")),
        .init("Other computers that run Fox are here.", .setting(.computers, "Computers in this window")),
      ]),
    .init(id: "voice", group: .computer, symbol: "mic", hue: .pink, title: "Speak instead of typing",
      text: "Dictate a message. The text waits for you to read it before you send it.",
      needs: "For your own work: a microphone.", steps: [
        .init("Your speech becomes text with the microphone shown here.", .setting(.voice, "Microphone")),
      ]),
    .init(id: "detail", group: .look, symbol: "text.alignleft", hue: .indigo, title: "How much you see",
      text: "Show only the answers, every step, or the full output.", steps: [
        .init("Choose another amount here. Your chats change at once.", .setting(.chat, "How much text to show")),
      ]),
    .init(id: "look", group: .look, symbol: "paintpalette", hue: .purple, title: "Colors and style",
      text: "Choose colors, light or dark, and how the steps of an agent are drawn.", steps: [
        .init("Point at a theme to see all of Fox in it, and click to keep it.", .setting(.appearance, "Theme")),
        .init("Here you choose how the steps of an agent are drawn, for example like a terminal.", .setting(.appearance, "Style")),
      ]),
    .init(id: "pull-requests", group: .look, symbol: "arrow.triangle.branch", hue: .green, title: "Pull requests",
      text: "Read, comment on and merge the pull requests of your projects.",
      needs: "For your own work: a project on GitHub, GitLab or a similar service.", steps: [
        .init("Your pull requests are listed here once a project has one. You can ask an agent to review one before you do.", .pulls),
      ]),
    .init(id: "usage", group: .look, symbol: "chart.bar.xaxis", hue: .orange, title: "Usage and limits",
      text: "See what your agents used, and how much of your plan is left.",
      needs: "For your own work: agents that you used before.", steps: [
        .init("What your agents used and what is left of your plans is here.", .usage),
      ]),
  ]
}
