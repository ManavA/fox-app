import Foundation

/// A computer that shows a pairing code now. Any device can claim a name; the code proves which one it is.
package struct NearbyComputer: Decodable, Sendable, Equatable {
  package struct Computer: Decodable, Sendable, Equatable { package let environmentId, label: String }
  package let computer: Computer
  package let address: String

  package init(id: String, name: String, address: String) {
    computer = Computer(environmentId: id, label: name)
    self.address = address
  }
}

extension RemoteServer {
  package func nearbyComputers() -> AsyncThrowingStream<[NearbyComputer], Error> {
    decodedStream("pairing.nearby", [String: String](), reconnect: false) { data in
      try JSONDecoder().decode(Chunk<[NearbyComputer]>.self, from: data).values
    }
  }
}
