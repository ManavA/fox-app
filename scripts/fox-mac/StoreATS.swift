import Foundation

guard let ats = Bundle.main.object(forInfoDictionaryKey: "NSAppTransportSecurity") as? [String: Bool],
  ats == ["NSAllowsLocalNetworking": true], let url = URL(string: CommandLine.arguments[1])
else { fatalError("Unexpected Store transport policy or test address") }

let session = URLSession(configuration: .ephemeral)
let (body, response) = try await session.data(for: URLRequest(url: url, timeoutInterval: 6))
guard (response as? HTTPURLResponse)?.statusCode == 200, response.url == url,
  body == Data("FoxApp ATS".utf8)
else { fatalError("Expected the local test response") }
print("NSAllowsLocalNetworking: HTTP 200 from", url.absoluteString)
