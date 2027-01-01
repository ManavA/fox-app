import Foundation

extension Tour {
  static let find = TourStep("Press \"Search\" and type what you want, for example \"text size\". It finds chats, settings and pages of the guide.", .search)
  static let end = TourStep("Write your own task here. Or press “%1$@” to look at the rest.", .end, names: ["See what else Fox can do"])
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
      list[index].steps[1] = .init("Drag a tab to move it. Press + for a new chat.", .tabs)
    }
    if let phone = list.firstIndex(where: { $0.id == "phone" }) { list.insert(list.remove(at: phone), at: 0) }
    return list
  }

  static let all: [TourCard] = [
    .init(id: "beside", group: .work, symbol: "rectangle.split.2x1", hue: .blue, title: "Two things side by side",
      text: "Put a terminal, the changes or a web page beside a chat.", offer: .beside, steps: [
        .init("Press “%1$@” and choose “%2$@”. They open beside the chat, and you can drag the line between the two.", .split, names: ["Split", "Files"]),
        .init("Press a tab to go to that chat or terminal. Drag it to move it, and press + for a new one.", .tabs),
      ]),
    .init(id: "changes", group: .work, symbol: "plus.forwardslash.minus", hue: .green, title: "See and undo changes",
      text: "Look at every line that an agent changed, and take back what you do not want.", needs: agent, steps: [
        .init("Press “%1$@”. Green lines are new, red lines are gone.", .example, names: ["Changes"]),
      ]),
    .init(id: "race", group: .work, symbol: "flag.checkered", hue: .orange, title: "Several agents on one task",
      text: "Give two or more agents the same task, compare, and keep the best result.",
      needs: "For your own work: two agents that are set up.", offer: .race, steps: [
        .init("Write a task, press “%1$@” and choose “%2$@”. Each agent works in its own copy of the project.", .race, names: ["…", "Race this task"]),
        .init("Choose what the workers of a group use. To start a group, ask for one in a chat.", .setting(.threads, "Swarm workers")),
      ]),
    .init(id: "commander", group: .work, symbol: "point.3.connected.trianglepath.dotted", hue: .purple, title: "Commander",
      text: "A plan that carries a change of one project into your others.",
      needs: "For your own work: Git, and an agent that is set up.", offer: .commander, since: 2, steps: [
        .init("Read this sample plan. When the prices change, the shop gets the new prices.", .plan),
        .init("Press “%1$@”. A recorded agent does the work one time, in a copy of the shop.", .planTry, names: ["Try once"]),
        .init("Press “%1$@”. From then on the plan starts by itself when the prices change.", .planOn, names: ["Turn on"]),
        .init("Press “%1$@” in this card. If the plan is on, it starts within a minute and shows its result.", .plan, names: ["Change the prices"], button: "Change the prices"),
      ]),
    .init(id: "models", group: .work, symbol: "cpu", hue: .indigo, title: "Model, thinking and speed",
      text: "Choose which model answers, how long it thinks and how fast it is.", needs: agent, offer: .agent, steps: [
        .init("Press this button to choose the agent and the model. Thinking and speed are beside them, and you can change all of it in the middle of a chat.", .model),
      ]),
    .init(id: "permissions", group: .work, symbol: "checkmark.shield", hue: .teal, title: "What an agent may do",
      text: "Decide for each chat whether an agent asks before it acts.", offer: .chat, steps: [
        .init("Press this button to choose what this chat may do. An agent can ask you first, or work without questions.", .permission),
        .init("Choose here what every new chat may do. Each chat can still have its own choice.", .setting(.threads, "Permissions")),
      ]),
    .init(id: "memory", group: .know, symbol: "tray.full", hue: .purple, title: "Shared memory",
      text: "Save a note once. Later chats can read it, whichever agent answers.",
      needs: "For your own work: FoxDB, which setup installs with one button.", offer: .memory, steps: [
        .init("Read what earlier chats decided. Every agent in this project can use it.", .memory),
      ]),
    .init(id: "skills", group: .know, symbol: "wand.and.stars", hue: .pink, title: "Skills",
      text: "Short instructions that agents follow for a kind of work, such as a review.", offer: .skills, steps: [
        .init("Choose here which skills of Fox your agents get. A skill tells them how to do one kind of work well.", .setting(.agents, "Fox skills")),
        .init("Add your own skills here. In a chat, type $ to use one.", .setting(.agents, "Saved skills")),
      ]),
    .init(id: "tasks", group: .know, symbol: "calendar.badge.clock", hue: .red, title: "Scheduled tasks",
      text: "An agent does a task at the times you choose, such as every morning.",
      needs: "For your own work: an agent, and a computer that is awake at that time.", offer: .tasks, steps: [
        .init("Press \"New task\", write the task, and choose the days and the time. Each run is a chat that you can read later.", .setting(.scheduling, "New task")),
      ]),
    .init(id: "learning", group: .know, symbol: "graduationcap", hue: .orange, title: "Learning",
      text: "When a check fails, Fox can suggest a short rule for the next chats.",
      needs: "For your own work: a project with checks.", offer: .learning, steps: [
        .init("Turn learning on here. Fox then suggests rules after a failed check, and you decide on each one.", .setting(.learning, "Learning and getting better")),
      ]),
    .init(id: "decisions", group: .know, symbol: "point.3.connected.trianglepath.dotted", hue: .blue, title: "Decision engine",
      text: "Small choices that Fox makes on your computer, such as which worker needs you.", offer: .decisions, steps: [
        .init("Turn each small choice of Fox on or off here. Rules decide first, and a local model helps when they have no answer.", .setting(.decisionEngine, "Use local model decisions")),
      ]),
    .init(id: "local-models", group: .know, symbol: "memorychip", hue: .graphite, title: "Local models",
      text: "Models that run on your own computer, for small choices, titles and messages.",
      needs: "For your own work: free space and memory. The page shows how much.", offer: .decisions, steps: [
        .init("Read here which models this computer can run. Nothing is downloaded until you choose a model.", .setting(.localModels, "This computer")),
      ]),
    .init(id: "terminals", group: .computer, symbol: "terminal", hue: .graphite, title: "Terminals",
      text: "A terminal beside your chat, on the same computer and in the same folder.", offer: .terminal, steps: [
        .init("Press “%1$@” and choose “%2$@”. Then type a command.", .split, names: ["Split", "Terminal"]),
      ]),
    .init(id: "computer", group: .computer, symbol: "cursorarrow.rays", hue: .blue, title: "Computer control",
      text: "Agents can see and use the apps on your computer.", steps: [
        .init("Turn this on to let agents use your apps. Fox then asks for each permission, one at a time.", .setting(.permissions, "Computer control")),
        .init("Press “%1$@” in the small window to end the control. That window stays on the screen while an agent uses your computer.", .setting(.permissions, "Computer control"), names: ["Stop"]),
      ]),
    .init(id: "super-agent", group: .computer, symbol: "bolt.fill", hue: .red, title: "Super agent mode",
      text: "One switch that gives every agent all permissions, in every chat.",
      needs: "Only the Fox desktop app can turn it on, and it asks you first.", offer: .superAgent, steps: [
        .init("Leave this off for now. While it is on, agents can buy, send and delete in your name without asking.", .setting(.general, "Super agent mode")),
      ]),
    .init(id: "browser", group: .computer, symbol: "globe", hue: .teal, title: "Web page beside the chat",
      text: "Open the page you build beside the chat, and point at what should change.", offer: .browser, steps: [
        .init("Press “%1$@” and choose “%2$@”. Your page opens beside the chat.", .split, names: ["Split", "Preview"]),
      ]),
    .init(id: "phone", group: .computer, symbol: "iphone", hue: .green, title: "Phone and other computers",
      text: "Read and answer your chats from a phone, or work on another computer.",
      needs: "For your own work: a phone in the same network, or Tailscale.", offer: .phone, steps: [
        .init("Pair your phone here. It opens Fox in its browser, with nothing to install.", .setting(.computers, "Connect a phone")),
        .init("Add another computer that runs Fox here. Then you see its chats beside your own.", .setting(.computers, "Add a computer")),
      ]),
    .init(id: "voice", group: .computer, symbol: "mic", hue: .pink, title: "Speak instead of typing",
      text: "Dictate a message. The text waits for you to read it before you send it.",
      needs: "For your own work: a microphone.", steps: [
        .init("Choose here where your speech becomes text. Then press the microphone below a message and speak.", .setting(.voice, "Microphone")),
      ]),
    .init(id: "detail", group: .look, symbol: "text.alignleft", hue: .indigo, title: "How much you see",
      text: "Show only the answers, every step, or the full output.", steps: [
        .init("Choose how much text you want to see. Your chats change at once.", .setting(.chat, "How much text to show")),
      ]),
    .init(id: "look", group: .look, symbol: "paintpalette", hue: .purple, title: "Colors and style",
      text: "Choose colors, light or dark, and how the steps of an agent are drawn.", steps: [
        .init("Point at a theme to see all of Fox in it. Click to keep it.", .setting(.appearance, "Theme")),
        .init("Choose here how the steps of an agent are drawn. One choice looks like a terminal.", .setting(.appearance, "Style")),
      ]),
    .init(id: "pull-requests", group: .look, symbol: "arrow.triangle.branch", hue: .green, title: "Pull requests",
      text: "Read, comment on and merge the pull requests of your projects.",
      needs: "For your own work: a project on GitHub, GitLab or a similar service.", steps: [
        .init("Look here for the pull requests of your projects. You can ask an agent to review one before you do.", .pulls),
      ]),
    .init(id: "usage", group: .look, symbol: "chart.bar.xaxis", hue: .orange, title: "Usage and limits",
      text: "See what your agents used, and how much of your plan is left.",
      needs: "For your own work: agents that you used before.", steps: [
        .init("See here how much your agents used, and what is left of your plan.", .usage),
      ]),
  ]
}
