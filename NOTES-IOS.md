# FoxApp for iPhone and iPad

## Ready

The plain Xcode project in apps/ios targets iOS 17. It compiles FoxKit sources directly. Pair through QR, a wrapped link, pasted URL or address and code. Saved computers use Keychain sessions. The sample works offline.

Chats include live updates, photos, model choice, approvals and questions. New chats offer the current checkout and existing worktrees returned by the server. Changes, Ready and memory are read-only. The terminal uses FoxTerm’s C bridge and the repository’s iOS Ghostty library with a scrollable 80 × 24 grid.

Unsigned Release builds passed for device and arm64 Simulator. Six Swift tests passed with isolated Replay, including photo byte comparison, queue, steer, approvals, questions and shell echo. The test server explicitly uses Bash after intermittent early shell exits.

## Open

CoreSimulator was unavailable. Verify both layouts, screenshots, keyboard shortcuts, accessibility sizes, VoiceOver, camera, dictation, Keychain relaunch, network recovery, notifications and real indexed projects. No cloud account sign-in. Plain HTTPS links can be pasted. Automatic opening uses registered URL schemes. The sample simulates replies and terminal input. Alerts require a connection. Push requirements and proposed privacy answers are in apps/ios/store/privacy.md.

## Run

From the repository root with Xcode and server workspace dependencies installed, run scripts/fox-ios/build.sh, scripts/fox-ios/test.sh and scripts/fox-ios/shots.sh. The last script creates disposable simulators and checks portrait dimensions. Inspect the images before submission. Confirm store privacy and export answers across platforms. No signing or upload performed.
