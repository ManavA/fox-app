struct SuperAgentState: Equatable {
  static let summary = "Gives every agent all permissions without asking."

  var on = false
  var available = false
  var managed = false
  var asking = false
  var untilQuit = false
  /// Whether the app that shows this runs the server itself. Nil on a server of another computer.
  var here: Bool?
  var known = true
  var waiting = false
  var message: String?

  var usable: Bool { on || available }
  /// Where the switch stands. A press while it waits takes the wish back.
  var switched: Bool { on || waiting || asking }

  var hint: String? {
    if asking { return "Answer the question that Fox shows on this computer." }
    if waiting { return "Waiting for you in System Settings" }
    if on && untilQuit { return "It turns off when Fox closes. This computer cannot keep it on safely." }
    if let message { return message }
    if usable || !known { return nil }
    if managed { return "Your organization does not allow Full access." }
    if here == true { return "Quit Fox, choose Stop everything, then open it again." }
    if here == false { return "Open Settings on the computer that runs Fox to change Full access." }
    return "You can turn it on only in the Fox desktop app, on the computer it is for."
  }
}
