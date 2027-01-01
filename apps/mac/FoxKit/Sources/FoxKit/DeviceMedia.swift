import Foundation

package struct DeviceMedia: Sendable {
  package let httpBase, wsBase: URL
  package let ticket: String

  package init(base: URL, hubPath: String, ticket: String) throws {
    guard hubPath == "/api/device-hub", let scheme = base.scheme,
      scheme == "http" || scheme == "https", base.host != nil
    else { throw FoxClientError.invalidEndpoint }
    let http = base.appending(path: String(hubPath.dropFirst()))
    var websocket = URLComponents(url: http, resolvingAgainstBaseURL: false)
    websocket?.scheme = scheme == "https" ? "wss" : "ws"
    guard let ws = websocket?.url else { throw FoxClientError.invalidEndpoint }
    httpBase = http
    wsBase = ws
    self.ticket = ticket
  }

  package func screenshot(platform: String, host: String, device: String) throws -> URLRequest {
    let vendor = platform == "ios" ? "serve-sim" : "serve-emu"
    let path = httpBase.appending(path: "vendor/" + vendor + "/api/screenshot")
    var url = URLComponents(url: path, resolvingAgainstBaseURL: false)
    url?.queryItems = [
      .init(name: "device", value: device),
      .init(name: "hostId", value: host),
      .init(name: "wsTicket", value: ticket),
    ]
    let query = url?.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    url?.percentEncodedQuery = query
    guard let target = url?.url else { throw FoxClientError.invalidEndpoint }
    var request = URLRequest(url: target, timeoutInterval: 20)
    request.httpMethod = "POST"
    return request
  }
}

extension RemoteServer {
  package func deviceMedia(hubPath: String) async throws -> DeviceMedia {
    try await link.link.deviceMedia(hubPath: hubPath)
  }

  package func deviceScreenshot(hubPath: String, platform: String, host: String, device: String) async throws -> Data {
    try await link.link.deviceScreenshot(hubPath: hubPath, platform: platform, host: host, device: device)
  }
}
