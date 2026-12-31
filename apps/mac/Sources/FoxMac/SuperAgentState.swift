struct SuperAgentState: Equatable {
  static let summary = "Gives every agent all permissions without asking."

  var on = false
  var available = false
  var managed = false
  var asking = false
  var untilQuit = false
  var here: Bool?

  var usable: Bool { on || available }

  var hint: String? {
    if asking { return "Answer the question that Fox shows on this computer." }
    if on && untilQuit { return "It turns off when Fox closes. This computer cannot keep it on safely." }
    if usable { return nil }
    if managed { return "Your organization does not allow Full access." }
    if here == true { return "This connection does not have permission to change Full access." }
    if here == false { return "Open Settings on the computer that runs Fox to change Full access." }
    return "You can turn it on only in the Fox desktop app, on the computer it is for."
  }
}
