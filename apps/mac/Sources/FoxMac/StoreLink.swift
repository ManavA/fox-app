import Foundation
import FoxKit

// Normalise Fox's app link and manual credentials to the one format FoxKit accepts.
func storeLink(_ input: String, code: String = "") throws -> URL {
  let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
  let token = code.trimmingCharacters(in: .whitespacesAndNewlines)
  guard text.utf8.count + token.utf8.count < 16384,
    var parts = URLComponents(string: text)
  else { throw FoxClientError.invalidEndpoint }
  if parts.scheme == "fox-app" {
    guard parts.host == "pair", parts.port == nil, parts.user == nil, parts.password == nil,
      parts.path == "" || parts.path == "/", parts.fragment == nil, token.isEmpty,
      let items = parts.queryItems, items.count == 1, items[0].name == "pairingUrl",
      let value = items[0].value, let nested = URLComponents(string: value)
    else { throw FoxClientError.invalidEndpoint }
    parts = nested
  } else if !token.isEmpty {
    guard parts.fragment == nil else { throw FoxClientError.invalidEndpoint }
    if !parts.path.hasSuffix("/") { parts.path += "/" }
    parts.path += "pair"
    var fragment = URLComponents()
    fragment.queryItems = [URLQueryItem(name: "token", value: token)]
    parts.percentEncodedFragment = fragment.percentEncodedQuery
  }
  guard parts.query == nil, let fragment = parts.percentEncodedFragment,
    let items = URLComponents(string: "?" + fragment)?.queryItems, items.count == 1,
    items[0].name == "token", let value = items[0].value, !value.isEmpty,
    let url = parts.url
  else { throw FoxClientError.invalidEndpoint }
  _ = try Destination.origin(url)
  return url
}
