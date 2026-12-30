# FoxApp for iPhone and iPad

The iOS 17 Xcode project compiles FoxKit directly. Trail Atlas uses the Mac edition’s SampleProject.swift with a phone-specific compass approval. The long fixture remains available for benchmarks. The sample works offline. Terminal input and agent replies are simulated.

Saved computers load encrypted list snapshots while reconnecting. Session and cache keys are separate device-only Keychain entries. Forget removes both. Live alerts require a connection. Cloud account sign-in and push remain outside this build.

## Verification

From the repository root, run `scripts/fox-ios/build.sh`, `scripts/fox-ios/test.sh` and `scripts/fox-ios/shots.sh <output-directory>`. Tests use an isolated server and a disposable iPhone when CoreSimulator is available. Set `FOX_KIT_LIVE=0` to skip the server. Screenshots cover six screens per device. Set `IOS_CONTENT_SIZE=accessibility-extra-large` for a second capture at accessibility size 3.

Round two checked unsigned builds, seven offline tests and screenshot routing. The XCUITest runner compiled. CoreSimulator was inaccessible here. Run the walkthrough and inspect all twelve captures before submission. Check the iPad bottom-right resize indicator, theme contrast, keyboard, rotation, VoiceOver, camera, pairing, cache restoration and reconnect behavior. Confirm privacy and export answers in apps/ios/store. No signing or upload.
