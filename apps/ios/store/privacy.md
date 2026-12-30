# App privacy worksheet

For this client with a user-operated server, the proposed answers are no tracking, no advertising and no data collected by the app developer. There is no analytics SDK. Confirm the shared app entry covers both platforms and any developer-operated services before submission.

The phone keeps paired sessions in device-only Keychain storage. Computer addresses, environment identifiers and appearance preferences use app preferences. An encrypted cache of project and chat summaries lets the list appear during reconnection. Its separate device-only Keychain key is removed when the computer is forgotten. Swipe a computer on the connection screen to forget its local session. Forgetting a computer does not delete its project data.

The selected server receives messages, requested files and photos, decisions, and terminal input. Its operator controls storage and configured providers. Photos are converted to JPEG. The camera can scan codes and take photos. Dictation uses the system keyboard. Optional alerts are generated locally while connected.

The encryption declaration assumes standard Apple networking, Keychain and CryptoKit functions. Confirm export answers, relay data handling and the published support and privacy URLs with the release owner before submission.

## Push requirements

For delivery while disconnected, add the push entitlement and APNs registration. A trusted service would need to associate device tokens with authenticated environments, handle token rotation and revocation, and send minimal notifications when the server emits an event. Store the APNs signing credential only on that service. Fetch chat details after authentication. Provide opt-out and remove registrations on sign-out.
