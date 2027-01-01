import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor struct FreeModelTests {
  private func model(_ json: String) throws -> Provider.Model { try JSONDecoder().decode(Provider.Model.self, from: Data(json.utf8)) }

  @Test func aFreeModelHasAMarkInsteadOfTheWord() throws {
    let named = try model(#"{"slug":"opencode/big","name":"Big Pickle (Free)"}"#)
    let priced = try model(#"{"slug":"x","name":"Small","inputPrice":0,"outputPrice":0}"#)
    let paid = try model(#"{"slug":"y","name":"Freedom","inputPrice":0,"outputPrice":2}"#)
    #expect(named.isFree && named.rowName == "Big Pickle" && priced.isFree && priced.rowName == "Small")
    #expect(!paid.isFree && paid.rowName == "Freedom")
  }

  @Test func onlyOwnFreeModelsMakeTheProviderFree() throws {
    func headline(_ models: String, driver: String = "opencode") throws -> String {
      ProviderSummary(try JSONDecoder().decode(JSONValue.self, from: Data(
        #"{"instanceId":"o","driver":"\#(driver)","installed":true,"status":"ready","models":[\#(models)]}"#.utf8))).headline
    }
    let free = #"{"slug":"opencode/big","name":"Big Free"}"#
    #expect(try headline(free + #",{"slug":"mine/x","name":"X","isCustom":true}"#) == "Ready, free models")
    #expect(try headline(free + #",{"slug":"other/x","name":"X Free"}"#) == "Available")
    #expect(try headline("") == "Available" && headline(free, driver: "codex") == "Available")
  }
}
