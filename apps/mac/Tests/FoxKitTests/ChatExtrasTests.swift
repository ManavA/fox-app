import Foundation
import Testing

@testable import FoxKit

@Suite struct ChatExtrasTests {
  private func sent(_ value: some Encodable) throws -> [String: JSONValue] {
    try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value)).fields
  }

  @Test func aSecondTryForASideChatRepeatsTheFirstCommand() throws {
    let first = try sent(SideChatInput(from: "map", target: "side")), second = try sent(SideChatInput(from: "map", target: "side"))
    #expect(first == second)
    #expect(first["type"]?.string == "thread.fork" && first["sourceThreadId"]?.string == "map" && first["targetThreadId"]?.string == "side")
    #expect(first["sideChat"]?.bool == true && first["sourcePoint"]?.fields["type"]?.string == "latest_stable")
  }

  @Test func onlyAnUnusedSideChatIsDeleted() throws {
    let input = try sent(UnusedChatInput(threadId: "side"))
    #expect(input["type"]?.string == "thread.delete" && input["onlyIfUnused"]?.bool == true)
  }

  @Test func pullRequestsLinkWatchAndUnlink() throws {
    let key = PullRequestKey(host: "github.com", repository: "fox/map", number: 7)
    var link = PullRequestLinkInput("link", key, chat: "map")
    link.url = "https://github.com/fox/map/pull/7"
    link.source = "manual"
    let input = try sent(link)
    #expect(input["type"]?.string == "thread.pull-request.link" && input["source"]?.string == "manual" && input["watching"] == nil)
    #expect(input["host"]?.string == "github.com" && input["repository"]?.string == "fox/map" && input["number"]?.number == 7)
    let plain = try sent(PullRequestLinkInput("unlink", key, chat: "map"))
    #expect(Set(plain.keys) == ["type", "commandId", "threadId", "host", "repository", "number"])
  }
}
