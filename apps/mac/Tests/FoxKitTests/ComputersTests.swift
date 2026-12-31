import Foundation
import Testing

@testable import FoxKit

@Suite struct ComputerMarks {
  @Test func marksSurviveTheTripThroughJSON() throws {
    let id = ComputerID.join("computer-b", "chat-1")
    #expect(ComputerID.split(id).computer == "computer-b" && ComputerID.local(id) == "chat-1")
    #expect(ComputerID.split("chat-1").computer == nil && ComputerID.join(nil, "chat-1") == "chat-1")
    let sent = try JSONEncoder().encode(["threadId": id, "text": "a \\u001eb\\u001f \"quoted\" é"])
    let plain = try ComputerID.strip(sent)
    #expect(plain.computer == "computer-b")
    #expect(try JSONDecoder().decode([String: String].self, from: plain.json)
      == ["threadId": "chat-1", "text": "a \\u001eb\\u001f \"quoted\" é"])
  }

  @Test func oneRequestNeverNamesTwoComputers() throws {
    let both = try JSONEncoder().encode([ComputerID.join("a", "1"), ComputerID.join("b", "1")])
    #expect(throws: FoxClientError.self) { try ComputerID.strip(both) }
    #expect(ComputerID.namesOwnItem(Data(#"{"threadId":"1","group":"\u001eb\u001fg"}"#.utf8)))
    #expect(!ComputerID.namesOwnItem(Data(#"{"threadId":"\u001eb\u001f1","projectId":""}"#.utf8)))
    let same = try JSONEncoder().encode([ComputerID.join("a", "1"), ComputerID.join("a", "2")])
    #expect(try ComputerID.strip(same).computer == "a")
  }

  @Test func repliesMarkOnlyReferences() throws {
    let reply = Data(#"{"threadId":"t","text":"\"threadId\":\"x\"","empty":{"projectId":""},"id":"t"}"#.utf8)
    let marked = String(decoding: ComputerID.mark(reply, "b"), as: UTF8.self)
    #expect(marked
      == #"{"threadId":"\u001eb\u001ft","text":"\"threadId\":\"x\"","empty":{"projectId":""},"id":"t"}"#)
    #expect(ComputerID.mark(reply, nil) == reply)
  }

  @Test func shellReferencesStayTogether() {
    var chat = Chat(id: "c", projectID: "p", title: "Route", status: .idle, updatedAt: .now)
    chat.parentID = "lead"
    let shell = ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample")], chats: [chat],
      groups: [ChatGroup(id: "lead", title: "Group", workerIDs: ["c"])])
    let marked = shell.marked("b")
    #expect(marked.chats[0].projectID == marked.projects[0].id)
    #expect(marked.chats[0].parentID == marked.groups[0].id && marked.groups[0].workerIDs == [marked.chats[0].id])
    #expect(marked.projects[0].path == "/sample" && shell.marked(nil) == shell)
  }
}
