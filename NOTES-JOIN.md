# Native Fox join

The downloaded app starts its bundled local server. The Store archive builds for Apple silicon and Intel. The server and contracts checks, i18n, FoxKit boundary check, iOS FoxKit build, isolated engine check and packaged Replay workflow passed. Replay verified conversation rewind, then found the chat after a separate launch and confirmed the host, agent and shell exited. Six settings pages, setup and the chat window were rendered offscreen in light and dark and inspected. The complete 186 MB web client ships because the build has no phone-and-guest-only switch.

Git blocked index writes, so the two file resolutions sit in the worktree. The signed upgrade, permission prompts and live UI handoff are in NOTES-READY.md.

## Intended commits

### Merge native-settings into native-app

- `NOTES-GAPS.md`
- `NOTES-SETTINGS.md`
- `apps/mac/FoxKit/Sources/FoxKit/AgentSetup.swift`
- `apps/mac/FoxKit/Sources/FoxKit/ChangeActions.swift`
- `apps/mac/FoxKit/Sources/FoxKit/ChatActions.swift`
- `apps/mac/FoxKit/Sources/FoxKit/Checkout.swift`
- `apps/mac/FoxKit/Sources/FoxKit/Details.swift`
- `apps/mac/FoxKit/Sources/FoxKit/FoxServer.swift`
- `apps/mac/FoxKit/Sources/FoxKit/Projection.swift`
- `apps/mac/FoxKit/Sources/FoxKit/RPC.swift`
- `apps/mac/FoxKit/Sources/FoxKit/SampleProject.swift`
- `apps/mac/FoxKit/Sources/FoxKit/SettingsHost.swift`
- `apps/mac/FoxKit/Sources/FoxKit/SettingsManagement.swift`
- `apps/mac/FoxKit/Sources/FoxKit/Wire.swift`
- `apps/mac/FoxKit/Sources/FoxKit/WorkLibrary.swift`
- `apps/mac/Sources/FoxMac/AgentSetupPage.swift`
- `apps/mac/Sources/FoxMac/Appearance.swift`
- `apps/mac/Sources/FoxMac/Application.swift`
- `apps/mac/Sources/FoxMac/Conversation.swift`
- `apps/mac/Sources/FoxMac/ConversationActions.swift`
- `apps/mac/Sources/FoxMac/EngineComputerControl.swift`
- `apps/mac/Sources/FoxMac/EngineSetup.swift`
- `apps/mac/Sources/FoxMac/Inspector.swift`
- `apps/mac/Sources/FoxMac/InspectorChanges.swift`
- `apps/mac/Sources/FoxMac/LocalGitIndex.swift`
- `apps/mac/Sources/FoxMac/Navigation.swift`
- `apps/mac/Sources/FoxMac/NewChat.swift`
- `apps/mac/Sources/FoxMac/Panes.swift`
- `apps/mac/Sources/FoxMac/PreviewConsole.swift`
- `apps/mac/Sources/FoxMac/RacePicker.swift`
- `apps/mac/Sources/FoxMac/Requests.swift`
- `apps/mac/Sources/FoxMac/Settings.swift`
- `apps/mac/Sources/FoxMac/SettingsAgents.swift`
- `apps/mac/Sources/FoxMac/SettingsEditors.swift`
- `apps/mac/Sources/FoxMac/SettingsManagement.swift`
- `apps/mac/Sources/FoxMac/SettingsPages.swift`
- `apps/mac/Sources/FoxMac/SettingsPermissions.swift`
- `apps/mac/Sources/FoxMac/SettingsPreview.swift`
- `apps/mac/Sources/FoxMac/TerminalLayouts.swift`
- `apps/mac/Sources/FoxMac/Transcript.swift`
- `apps/mac/Sources/FoxMac/Welcome.swift`
- `apps/mac/Sources/FoxMac/WorkLibrary.swift`
- `apps/mac/Sources/FoxMac/Workspace.swift`
- `apps/mac/Sources/FoxTerm/FoxTerm.swift`
- `apps/mac/Sources/FoxTerm/Screen.swift`
- `apps/mac/Tests/FoxMacTests/ChangesTests.swift`
- `apps/mac/Tests/FoxMacTests/ChatActionsTests.swift`
- `apps/mac/Tests/FoxMacTests/EngineRoundTwoTests.swift`
- `apps/mac/Tests/FoxMacTests/NativeTerminalTests.swift`
- `apps/mac/Tests/FoxMacTests/PreviewTests.swift`
- `apps/mac/Tests/FoxMacTests/Replay.swift`
- `apps/mac/Tests/FoxMacTests/SettingsTests.swift`
- `apps/mac/Tests/FoxMacTests/WorkLibraryTests.swift`
- `apps/server/src/auth/RpcAuthorization.ts`
- `apps/server/src/git/GitIndex.ts`
- `apps/server/src/observability/RpcInstrumentation.ts`
- `apps/server/src/peer/PairedAttention.ts`
- `apps/server/src/ws.ts`
- `packages/contracts/src/clientRpcPermissions.ts`
- `packages/contracts/src/git.ts`
- `packages/contracts/src/rpc.ts`
- `scripts/fox-mac/build-app.sh`

### test(mac): prove the packaged Replay workspace

- `apps/mac/Sources/FoxMac/EngineCheck.swift`
- `apps/mac/Sources/FoxMac/EngineReplayCheck.swift`
- `apps/mac/Sources/FoxMac/main.swift`
- `scripts/fox-mac/test-workspace.sh`

### docs(mac): record replacement checks

- `NOTES-JOIN.md`
- `NOTES-READY.md`
