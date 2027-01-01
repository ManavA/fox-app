import Foundation
import Testing

@testable import FoxKit

@Test func deviceMediaStaysOnItsServerAndKeepsTheDeviceHost() throws {
  let server = try #require(URL(string: "https://fox.example/link"))
  let access = try DeviceMedia(base: server, hubPath: "/api/device-hub", ticket: "test")
  #expect(access.httpBase.absoluteString == "https://fox.example/link/api/device-hub")
  #expect(access.wsBase.absoluteString == "wss://fox.example/link/api/device-hub")
  let request = try access.screenshot(platform: "android", host: "lab", device: "emulator & 3+4")
  let url = try #require(request.url)
  #expect(request.httpMethod == "POST")
  #expect(url.absoluteString.contains("%2B"))
  #expect(url.path == "/link/api/device-hub/vendor/serve-emu/api/screenshot")
  let query = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
  #expect(query == [
    .init(name: "device", value: "emulator & 3+4"),
    .init(name: "hostId", value: "lab"),
    .init(name: "wsTicket", value: "test"),
  ])
  #expect(throws: FoxClientError.invalidEndpoint) {
    try DeviceMedia(base: server, hubPath: "//other.example/api/device-hub", ticket: "test")
  }
}

@Test func deviceSettingsSendTheNamedHostAndSize() throws {
  let key = DeviceKey(hostId: "lab", deviceId: "phone")
  let input = DeviceSettingRequest(key: key, change: .textSize(.extraLarge))
  let payload = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as? NSDictionary)
  #expect(payload == ["hostId": "lab", "deviceId": "phone", "type": "setTextSize", "value": "extra-large"])
}
