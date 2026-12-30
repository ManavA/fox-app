# Fox for Mac · Engine round 2

The Developer ID build starts its own local server and offers native Agents in first run and Settings. Provider status comes from the server stream. Review a supported installer before Fox runs it in a terminal. Agent and GitHub sign-in use the existing server flows or the vendor CLI. Secure fields clear on submission. Xcode signing, provider login and the GitHub browser flow still need a live release rehearsal.

Computer control uses the bundled helper and the desktop approval channel. Permission checks lead to Mac setup. Approval lasts until quit. The floating panel shows the controlled app, pause state, Stop and Control–Shift–Esc. When Fox rejoins a server left running in the background, computer control needs a fresh server launch. The server stops control when the desktop channel closes.

The ad hoc proof reuses unchanged compiled helpers. It measures 561 MiB, down from 664 MiB. Largest components are the web client (186 MiB), Node (104 MiB), FoxDB (95 MiB), ONNX Runtime (43 MiB) and Cursor SDK (20 MiB). Removing an identical ONNX alias, symbols, unused package variants, tests and types saved 103 MiB. Reaching 350 MiB requires a different distribution for runtime components and web assets used by remote clients and unported screens.

The bundled proof loaded the native modules and npm, found a fake agent and fake GitHub CLI, recovered copied history and shut down. Four focused Swift tests passed, and the arm64 Store variant compiled. Light and dark captures are in the sibling app-pictures6 directory. The beta 5 handoff design is in the native Mac internals doc.
