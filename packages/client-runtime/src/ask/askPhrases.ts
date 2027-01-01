/** What people call a setting or an action when they do not know its name; phrases split at ";". */
export const ASK_PHRASES: Readonly<Record<string, string>> = {
  "setting:storage-worktree-keep-when":
    "keep folders with unsaved work; do not remove worktrees with changes",
  "setting:storage-delete-now":
    "free disk space now; clean up now; disk is full; run cleanup; speicher freigeben; aufräumen; liberar espacio; libérer de l'espace; ディスク 空き容量",
  "setting:storage-worktrees":
    "clean up old worktrees; remove unused worktrees; delete old checkouts; alte worktrees löschen",
  "setting:storage-worktrees-location":
    "where worktrees are stored; folder for worktrees; put worktrees on another disk",
  "setting:storage-artifacts":
    "delete old logs; how long logs are kept; remove old screenshots and recordings; alte protokolle löschen",
  "setting:project-defaults":
    "defaults for all projects; what a project inherits; override for one project",
  "setting:project-overview":
    "list of my projects; project name and icon; all projects; meine projekte",
  "setting:default-model":
    "which model new chats use; standard model; always use the same model; preferred model; choose ai model; start chats with; standardmodell; modelo predeterminado; modèle par défaut; 既定のモデル",
  "setting:fallback-model":
    "model when the first is out of usage; backup model; second choice when limit is reached; use another model when one is down; ersatzmodell",
  "setting:default-permissions":
    "what agents may do without asking; stop asking for approval; allow everything; full access; ask before running commands; agents ask too often; read only; berechtigungen; darf der agent; permisos; autorisations; 権限",
  "setting:color-scheme":
    "dark mode; light mode; make it dark; too bright; night mode; follow the system appearance; black background; dunkel; dunkelmodus; heller modus; nachtmodus; modo oscuro; mode sombre; ダークモード; 暗くする",
  "setting:theme":
    "change the look; another colour scheme; other colors; pick a theme; farben ändern; farbschema; colores; couleurs; テーマ",
  "setting:setting-appearance-contrast":
    "text is hard to read; stronger contrast; pale text; gray text too light; kontrast; schlecht lesbar",
  "setting:setting-glass-opacity":
    "see through window; transparent window; blur behind the window; turn transparency off; durchsichtig; transparenz",
  "setting:diff-color-scheme":
    "red and green are hard to tell apart; color blind; colors of added and removed lines; farbenblind",
  "setting:chat-width":
    "wider chat; use the whole screen; narrow column; more room for messages; breiterer chat; ancho del chat",
  "setting:html-preview-width": "make previews of pages wider",
  "setting:sidebar-row-layout":
    "chat list too tall; compact list; one line per chat; smaller rows on the left; what each chat shows in the list",
  "setting:effort-display": "how thinking level is shown; show reasoning level",
  "setting:math-rendering": "show formulas; latex; equations; formeln anzeigen",
  "setting:panel-animations":
    "no animations; stop moving things; reduce motion; less motion; makes me dizzy; disable effects; animationen aus; bewegung reduzieren",
  "setting:environment-identification":
    "show which computer a chat runs on; color for each computer; tell machines apart",
  "setting:interface-font":
    "make text bigger; font size; text too small; larger letters; smaller text; text size; zoom; bigger writing; can not read it; other font; schrift größer; schriftgröße; text zu klein; letra más grande; tamaño del texto; texte plus grand; taille du texte; 文字を大きく; 文字サイズ; フォント",
  "setting:prompt-font":
    "message text size; letters where I write; schrift im eingabefeld; font of the message field; bigger text where I type; letters in the input",
  "setting:code-font":
    "font of code; monospace font; ligatures; code text size; bigger code; schrift für code",
  "setting:terminal-font":
    "font of the terminal; bigger terminal text; nerd font; terminal letters",
  "setting:terminal-colors": "colors of the terminal; ansi palette; terminal background color",
  "setting:terminal-readable-colors": "terminal text hard to read; dim terminal text",
  "setting:terminal-cursor":
    "blinking line in the terminal; cursor shape; form des cursors; blinking cursor; cursor shape; bar or block cursor; stop the cursor blinking",
  "setting:separate-fonts": "different fonts for menus and messages",
  "setting:terminal-look": "smaller tool steps; steps take too much space",
  "setting:app-look": "look like a terminal; monospace everywhere; retro look; hacker style",
  "setting:code-theme": "syntax highlighting; colors of code; code highlighting theme",
  "setting:font-smoothing": "letters look too thin; blurry text; text looks fat; fuzzy letters",
  "setting:word-wrap":
    "long lines should wrap; no sideways scrolling; break long lines; zeilenumbruch; lange zeilen umbrechen; ajuste de línea; retour à la ligne",
  "setting:shared-panel-width": "same width for all side panels; panels change size",
  "setting:project-grouping":
    "same repository on two computers as one; group projects by repository; merge duplicate projects",
  "setting:navigation-entries":
    "hide buttons in the sidebar; what the menu on the left shows; remove entries from the side bar",
  "setting:project-order": "sort projects; order of projects; projects by name; projekte sortieren",
  "setting:snooze-options": "how long a chat sleeps; snooze times; remind me later times",
  "setting:at-a-limit":
    "what happens when usage runs out; continue when the limit resets; wait for the limit; out of quota",
  "setting:working-shelf":
    "running chats at the top; show busy chats first; section for active agents",
  "setting:chat-organization":
    "sort agents by what they are doing; list by status; group by waiting and running; chats under their project; folders for projects in the sidebar; group chats by day; chats nach projekt; chats nach datum",
  "setting:chat-sort": "order of chats; chats by name; newest chat first; chats sortieren",
  "setting:thread-groups":
    "put chats in folders; bundle chats; sort chats into topics; chats gruppieren",
  "setting:thread-group-tint": "color behind a group of chats",
  "setting:chat-list-shows": "two lines per chat in folders; hide finished chats in the list",
  "setting:broadcast-mode":
    "send one message to many chats; write to all chats at once; same message to several",
  "setting:thread-popout-windows":
    "chats in their own window; open chat in a separate window; second monitor",
  "setting:fold-background-updates": "hide automatic messages; collapse updates of background work",
  "setting:open-threads-at-last-user-message":
    "where a chat opens; start at my last message; scroll position when opening",
  "setting:window-layout":
    "tabs at the top; use tabs like a browser; several chats side by side; reiter; pestañas; onglets; タブ",
  "setting:pin-workspace-pane": "keep a pane when switching chats; fix a split",
  "setting:chat-detail":
    "show less detail; hide the steps; show thinking; only the answers; too much text; show everything the agent does; weniger details; weniger anzeigen; nur antworten",
  "setting:tool-call-visibility":
    "hide commands in chat; show what tools were used; hide tool calls",
  "setting:screen-reader-announcements":
    "blind; voiceover; nvda; spoken messages; accessibility; vorleseprogramm",
  "setting:screen-reader-window-title": "accessibility window name; title for voiceover",
  "setting:guest-links":
    "let others look without an account; share a chat with someone outside; public link; visitors",
  "setting:shared-threads":
    "what I shared; stop sharing; who can see my chats; revoke links; geteilte chats",
  "setting:workflows-beta": "automation; several steps in a row; pipelines",
  "setting:workflow-skipped-runs": "how many skipped runs are kept",
  "setting:background-compaction-beta":
    "shorten long chats in the background; compact while working",
  "setting:worktree-fast-checkout":
    "worktrees are slow to create; faster new copies of the project",
  "setting:delete-old-tool-calls":
    "make the database smaller; remove old command output; history takes too much space",
  "setting:voice-transcription-destination":
    "where dictation runs; who turns speech into text; where speech is turned into text; local or cloud speech recognition; speech to text; private dictation; spracherkennung",
  "setting:read-aloud":
    "read answers out loud; speak replies; voice of answers; listen to the answer; talk to me; vorlesen; antworten vorlesen; leer en voz alta; lire à voix haute; 読み上げ",
  "setting:voice-microphone":
    "choose the microphone; wrong mic; headset; input device; other mic; mikrofon; mikrofon auswählen; micrófono; micro; マイク",
  "setting:dictation-shortcut-mode":
    "hold to talk; push to talk; key for dictation; press to speak",
  "setting:speech-language":
    "language I speak; sprache der spracheingabe; idioma del dictado; langue de la dictée; 音声入力の言語; which language I speak; dictate in german; spoken language; diktiersprache; idioma de voz",
  "setting:speech-translate-to-english":
    "speak another language, get English; ins englische übersetzen; traducir al inglés; traduire en anglais; 英語に翻訳; 英語にする; speak german and write english; translate what I say",
  "setting:speech-dictionary":
    "names are heard wrong; teach it words; it misspells my name; special words for dictation; wörterbuch",
  "setting:speech-project-dictionary": "words from the project for dictation",
  "setting:speech-post-processing-model": "model that corrects dictation",
  "setting:speech-correction-word":
    "word to correct myself while speaking; scratch that; no I mean",
  "setting:speech-silence-filtering": "skip pauses when I speak; cut silence; pausen entfernen",
  "setting:remove-filler-words": "remove um and uh; clean up ums; no ähm; füllwörter",
  "setting:speech-post-processing":
    "fix grammar of dictated text; tidy up what I said; add punctuation to speech",
  "setting:voice-raw-audio": "microphone without noise reduction; unprocessed sound",
  "setting:speech-models": "download a speech model; whisper; parakeet; offline speech recognition",
  "setting:speech-hardware": "use the graphics card for speech; free memory after dictation",
  "setting:speech-streaming": "see words while I speak; live dictation",
  "setting:microphone-test":
    "is my mic working; check the microphone; you can not hear me; mikrofon testen",
  "setting:transcription-test": "try out speech recognition; test dictation",
  "setting:keep-running-in-tray":
    "keep going when I close the window; run in the background; menu bar icon; im hintergrund weiterlaufen",
  "setting:auto-settle-inactive-threads":
    "put away old chats by itself; tidy the chat list; hide chats I have not used; alte chats wegräumen",
  "setting:fox-db-agents":
    "code index for all agents; give agents the code search; share memory between agents",
  "setting:fox-skills": "built in skills; skills that come with fox",
  "setting:native-terminal-fox-tools": "fox tools in the command line agents",
  "setting:saved-skills":
    "my skills; list of skills; remove a skill; things the agent has learned to do; gespeicherte fähigkeiten",
  "setting:learning":
    "learn from my work; remember lessons; get better over time; stop learning; aus fehlern lernen",
  "setting:local-models":
    "run a model on my computer; offline model; ollama; llama; without internet; private model; free model; no cloud; lokales modell; ohne internet; modelo local; modèle local",
  "setting:decision-engine": "small choices made locally; who decides what needs me",
  "setting:learning-tests": "try skills before using them; check changed skills",
  "setting:compact-idle-threads": "shorten chats I am not using; save tokens on old chats",
  "setting:auto-settle-merged-threads":
    "put a chat away after the merge; close chats when the pull request is merged",
  "setting:keep-threads-with-pull-requests": "do not put away chats with an open pull request",
  "setting:days-before-auto-settle": "after how many days chats are put away",
  "setting:thread-notifications":
    "notifications off; sound when done; tell me when an agent is finished; ping; mute; be quiet; stop beeping; no sounds; silence; notify me; do not disturb; sound off; benachrichtigungen; ton aus; stumm; bescheid sagen; meldungen; notificaciones; silenciar; sonido; notifications; couper le son; muet; 通知; 音を消す",
  "setting:attention-panel":
    "small window with waiting agents; overlay for questions; panel at the notch",
  "setting:attention-panel-shortcut": "key for the panel with waiting agents",
  "setting:phone-alerts":
    "alerts on my phone; push to the phone; tell me on the phone; when I am away; nachricht aufs handy; push nachrichten",
  "setting:host-request-notifications": "tell me when someone wants to join",
  "setting:in-app-notifications":
    "popups inside the app; small messages in the corner; toasts; notifications off",
  "setting:telemetry":
    "stop sending usage data; turn off tracking; privacy; do not collect data; analytics; phone home; keine daten senden; datenschutz; privacidad; confidentialité; プライバシー",
  "setting:language":
    "app language; interface in another language; idioma de la aplicación; langue de l'application; sprache der app; 言語; 日本語にする; change language; switch to german; english please; other language; sprache ändern; auf deutsch; sprache; idioma; cambiar idioma; langue; changer la langue; 言語; 日本語",
  "setting:usage-limits-show-used": "show used instead of left; percent used; how limits are shown",
  "setting:time-format":
    "24 hour clock; am or pm; 24 stunden; formato de hora; format de l'heure; 時刻; 24 hour clock; am pm; military time; clock; uhrzeit; 24 stunden; hora; heure",
  "setting:response-streaming":
    "answers word by word; show text as it is written; wait for the full answer",
  "setting:hide-whitespace-changes":
    "ignore spaces in changes; ignore indentation; hide changes of blanks; leerzeichen ignorieren",
  "setting:default-diff-file-state":
    "files folded in changes; collapse all files in review; open all changed files",
  "setting:diff-layout":
    "show changes side by side; two columns for changes; split diff; before and after next to each other; nebeneinander; änderungen nebeneinander",
  "setting:proactive-panels":
    "stop panels from opening by themselves; side panel pops up; open changes automatically",
  "setting:skills-in-slash-menu": "skills when I type a slash; hide skills from the slash list",
  "setting:composer-rich-text":
    "plain text input; show bold while typing; markdown while I write; formatting in the message field",
  "setting:send-shortcut":
    "send with ctrl enter; enter makes a new line; enter sends too early; key to send; do not send on enter; return key; mit enter senden; senden mit strg; enviar con; envoyer avec",
  "setting:resize-image-attachments":
    "shrink pictures before sending; big screenshots; make photos smaller; bilder verkleinern",
  "setting:follow-up-behavior":
    "what happens when I write while it works; interrupt or wait; queue messages; steer; message while busy",
  "setting:side-thread-open-target": "where helper chats open; side chat in a panel",
  "setting:file-link-open-target":
    "which editor opens files; open files in vs code; open in cursor; default editor; click on a file; editor auswählen; dateien öffnen mit",
  "setting:provider-update-checks":
    "look for new versions of claude and codex; do not check for agent updates",
  "setting:continue-threads-after-server-update":
    "carry on after a restart; resume work after an update; nach neustart weitermachen",
  "setting:keep-terminals-running": "terminals survive a restart; do not kill my shells",
  "setting:keep-awake-while-agents-work":
    "keep the computer awake; do not go to sleep; prevent sleep; laptop falls asleep; stay on; nicht schlafen; wach halten; ruhezustand; schlafmodus; no dormir; empêcher la mise en veille; スリープしない",
  "setting:background-activity":
    "use less battery; save power; less work in the background; laptop gets hot; fan is loud; akku sparen",
  "setting:new-threads":
    "where a new chat works; new chats in their own copy; start in a worktree; own branch for each chat; local or worktree",
  "setting:worktree-submodules": "fetch submodules in new worktrees",
  "setting:start-from-origin":
    "start from the newest main; begin with the latest version from github; fetch before a new chat",
  "setting:add-project-starts-in":
    "folder where my projects are; first folder when adding a project; default folder",
  "setting:ghq-clone-layout": "clone into folders by host; ghq",
  "setting:unpin-confirmation": "ask before unpinning",
  "setting:archive-confirmation":
    "do not ask before I archive; ask before archiving; nachfragen beim archivieren",
  "setting:delete-confirmation":
    "stop asking before delete; ask before deleting; are you sure; nachfragen vor dem löschen; ohne nachfrage löschen",
  "setting:terminal-close-confirmation":
    "ask before closing a terminal; do not close my shell by accident",
  "setting:quit-action":
    "what happens to agents when I quit; keep agents running after closing; beim beenden",
  "setting:quit-confirmation":
    "I close the app by accident; ask before quitting; press twice to quit; versehentlich beendet",
  "setting:swarm-tell-clashes":
    "warn agents that edit the same file; two agents change the same thing",
  "setting:swarm-workers":
    "which models helpers use; settings for groups of agents; team of agents",
  "setting:swarm-run-on": "which computer helpers use; run helpers on another machine",
  "setting:remote-swarm-workers": "let other computers send work here",
  "setting:swarm-worker-limit":
    "how many agents at the same time; maximum number of agents; wie viele agenten gleichzeitig; cuántos agentes; combien d'agents; how many agents at once; too many agents; limit parallel agents; wie viele agenten gleichzeitig",
  "setting:swarm-depth-limit":
    "agents that start agents; how deep agents may nest; wie tief agenten verschachtelt; helpers may start helpers; how deep groups go",
  "setting:text-generation-model":
    "model for titles and summaries; who writes the chat names; cheap model for small texts",
  "setting:terminal-input-highlighting":
    "color what I type in the terminal; eingaben farbig; color commands while I type in the terminal",
  "setting:terminal-command-marks": "jump between commands in the terminal; mark failed commands",
  "setting:terminal-history":
    "how much terminal output is kept; scroll back further; more lines in the terminal; scrollback",
  "setting:terminal-paste-confirmation":
    "ask before pasting many lines into the terminal; warn when pasting",
  "setting:terminal-option-as-alt":
    "alt key in the terminal; option key types strange letters; meta key",
  "setting:quick-terminal":
    "terminal from anywhere; drop down terminal; terminal over all windows; quake",
  "setting:prompt-suggestions":
    "stop guessing what I write next; suggested message; gray text in the message field; autocomplete my message",
  "setting:thread-title-instructions":
    "how chats are named; chat names in german; rules for titles",
  "setting:app-version":
    "which version is this; version number; build number; about this app; welche version; qué versión; quelle version; バージョン",
  "setting:automatic-updates":
    "turn off automatic updates; stop updating by itself; automatisch aktualisieren; actualizaciones automáticas; mises à jour automatiques; 自動更新; update by itself; install new versions automatically; stop updating; do not update; automatische updates; actualizar; mise à jour; 更新",
  "setting:beta-versions":
    "get beta versions; try new features early; preview versions; testversionen",
  "setting:update-track":
    "stable or beta; go back to stable; nightly; update channel; beta versions",
  "setting:cli-command": "start fox from the shell; command line tool; use it from the terminal",
  "setting:mobile-app": "app for iphone; app for android; download the phone app; app fürs handy",
  "setting:welcome-page": "show the introduction again; first start page; tutorial",
  "setting:privacy-policy": "what data is sent; privacy statement; what do you know about me",
  "setting:telemetry-export": "send traces to grafana; otel; metrics to my server",
  "setting:diagnostics":
    "something is wrong; why is it slow; memory and processor use; logs; health; fehler suchen",
  "setting:agent-feedback": "agents report problems; let agents complain",
  "setting:open-source-licenses": "licenses; whose code is in here; lizenzen",
  "setting:keybindings":
    "change keyboard shortcuts; hotkeys; key combinations; keys; which key does what; tastenkürzel; tastenkombinationen; tastatur; atajos de teclado; raccourcis clavier; ショートカット",
  "setting:snap-shot-enabled":
    "screenshots; take a picture of a window; capture another app; bildschirmfoto; captura de pantalla; capture d'écran; スクリーンショット",
  "setting:snap-shot-accessibility":
    "text of the app with a screenshot; read the text of the window",
  "setting:snap-shot-shortcut": "key for a screenshot; screenshot shortcut",
  "setting:snap-shot-sound":
    "screenshot noise; shutter sound; click sound when capturing; camera sound off",
  "setting:snap-shot-flash": "white flash at a screenshot; screen flashes",
  "setting:snap-shot-animations": "screenshot flies into the chat",
  "setting:providers":
    "sign in to claude; connect codex; add an account; log in to an agent; api key; switch account; which agents are installed; add claude; anmelden; konto hinzufügen; cuenta; compte; clave api; アカウント",
  "setting:usage-providers": "where usage numbers come from; show usage of cursor",
  "setting:text-generators": "commands that write titles; own program for short texts",
  "setting:provider-auto-update": "keep claude and codex up to date; update agents by itself",
  "setting:provider-health-check-interval": "how often agents are checked",
  "setting:scheduled-tasks":
    "run something every morning; repeat every day; cron; do this later; every hour; at night; weekly; reminder; jeden morgen; täglich ausführen; regelmäßig; cada día; tous les jours; 毎日",
  "setting:mcp-servers":
    "add an mcp server; connect tools; plugins; extensions; connect notion; connect jira; integrations; werkzeuge verbinden; erweiterungen",
  "setting:agent-browser-access":
    "let agents use the browser; agents open web pages; no internet for agents; click on websites; browser für agenten",
  "setting:device-sources": "where simulators come from; add android emulators",
  "setting:agent-device-access": "let agents use the simulator; agents tap on the phone",
  "setting:super-agent-mode":
    "one agent for everything; run the app by itself; hands free; agent that manages the others",
  "setting:computer-control":
    "control my mouse and keyboard; use my computer; click for me; operate other apps; take over the screen; maus steuern; computer bedienen; controlar el ratón; contrôler l'ordinateur",
  "setting:device-hub": "show my phone on the screen; test on iphone; mirror a device",
  "setting:device-platform-support":
    "iphone simulator; android emulator; ios simulator on this computer",
  "setting:browser-profiles":
    "separate logins in the browser; two accounts on one site; cookies; private browsing",
  "setting:browser-default-profile": "which login the browser uses",
  "setting:browser-default-viewport": "browser as phone size; screen size of the page",
  "setting:browser-default-zoom": "web pages bigger; zoom of web pages; pages too small",
  "setting:browser-default-appearance": "web pages in dark mode; dark websites",
  "setting:browser-recording-frame-rate": "smoother recordings; frames per second; choppy video",
  "setting:browser-recording-key-presses": "show keys in videos; keystrokes in the recording",
  "setting:browser-recording-mouse-presses": "show clicks in videos",
  "setting:browser-link-target":
    "open links in chrome; links in my own browser; click on a web address; links im browser öffnen",
  "setting:browser-search-engine":
    "google instead of duckduckgo; search the web with; suchmaschine; buscador; moteur de recherche",
  "setting:pull-request-links-open-in-app": "github links open here; pull requests in the browser",
  "setting:browser-auto-show-floating-preview":
    "small browser window pops up; stop the floating page",
  "setting:automatic-pull":
    "get the newest code by itself; keep main up to date; pull automatically",
  "setting:remove-agent-credits-on-merge":
    "no co authored by; remove claude from commits; hide that an agent wrote it; made with",
  "setting:pull-request-merge-method":
    "squash or rebase; one commit when merging; how pull requests are merged",
  "setting:issue-trackers": "connect linear; connect jira; tickets",
  "setting:source-control": "connect github; sign in to gitlab; git account; mit github verbinden",
  "setting:git-fetch-interval": "how often git looks for new commits; fetch less often",
  "setting:worktree-branch-naming":
    "names of new branches; prefix for branches; branch name; name der branches",
  "setting:source-control-writing-style":
    "how commit messages are written; commit style; shorter commit texts; commits auf deutsch",
  "setting:follow-change-request-templates": "use the template of the repository for pull requests",
  "setting:source-control-writer-model": "who writes commit messages; model for commits",
  "setting:review-guides": "explain a pull request; tour through changes; help me review",
  "setting:review-guide-model": "model that explains changes",
  "setting:review-guide-instructions": "tell the review guide what matters",
  "setting:project-actions":
    "buttons for scripts; run tests with one click; start script; own commands; setup script",
  "setting:foxdb-diagnostics":
    "is my project indexed; code index is old; rebuild the index; index state",
  "setting:project-repositories": "several repositories in one project; add a second repository",
  "setting:all-clients":
    "who is connected; log out other devices; signed in devices; kick someone out; geräte abmelden",
  "setting:environment-icon": "picture for this computer; icon of the machine",
  "setting:local-environment": "use only remote computers; turn off the local server",
  "setting:phone-pairing":
    "connect my phone; use it on my phone; scan qr code; ipad; tablet; pair a phone; add iphone; handy verbinden; telefon koppeln; auf dem handy; conectar el móvil; teléfono; connecter mon téléphone; スマホ 接続",
  "setting:network-access":
    "reach it from another computer in the house; open on my wifi; lan; local network; im heimnetz",
  "setting:tailscale-https": "reach it over tailscale; vpn",
  "setting:wsl-backend": "linux on windows; use ubuntu",
  "setting:t3-connect":
    "reach my computer from anywhere; work from outside; access over the internet; use it on the road; from away; von unterwegs",
  "setting:mcp-url": "address for other apps; use fox from claude desktop",
  "setting:connect-device-approval":
    "approve new devices; ask before a new device gets in; security for new phones",
  "setting:hold-webhooks-while-offline": "keep webhooks when the computer is off",
  "setting:publish-agent-activity": "show agents on the lock screen; live activity",
  "setting:preview-tunnel": "show my local site to others; public address for localhost; ngrok",
  "setting:connections-environment": "name of this computer; rename this machine",
  "setting:paired-computers":
    "connect two computers; let my other computer help; link laptop and desktop; zweiter computer",
  "setting:linked-environments": "computers linked to my account",
  "setting:remote-environments":
    "add a server; ssh; work on another machine; connect to a remote computer; server hinzufügen",
  "setting:load-balancing": "spread work over computers; use the idle machine; share the load",
  "setting:pull-request-routing": "which computer looks after pull requests",
  "setting:secret-providers":
    "passwords; api keys; 1password; where secrets are stored; passwörter; contraseñas; mots de passe",
  "setting:secret-providers-add": "connect 1password; add a password store",
  "setting:archive":
    "find old chats; bring back a chat; deleted chats; where did my chat go; archivierte chats; alte chats; chats archivados; anciennes conversations",
  "action:new-thread":
    "start from scratch; start over; blank chat; fresh conversation; neues gespräch; nuevo chat; nouveau chat; 新しいチャット; start a new conversation; begin again; fresh start; ask something new; blank chat; new chat; neuer chat; neues gespräch; von vorn; nuevo chat; nouvelle conversation; 新しいチャット",
  "action:new-thread-without-project":
    "talk without a project; just a question; quick question; ask something general; ohne projekt",
  "action:new-thread-in": "new chat in another project; choose project for a chat",
  "action:stop-everything":
    "stop everything; stop all agents; kill all; halt; abort all; emergency stop; cancel all work; pause everything; shut them all down; alles anhalten; alles stoppen; alle agenten stoppen; parar todo; detener todo; tout arrêter; すべて停止; 全部止める",
  "action:stop-thread":
    "stop this one; only stop this agent; nur diesen anhalten; detener este; arrêter celui-ci; これを停止; stop this chat; stop the agent; cancel this; interrupt; stop it; abort; it is doing the wrong thing; anhalten; abbrechen; stoppen; parar; arrêter; 停止",
  "action:next-agent-needs-you":
    "who is waiting for me; jump to a waiting chat; which agent is stuck; wer wartet auf mich; who is waiting for me; which agent needs an answer; open questions; what do I have to approve; anything for me; wer wartet auf mich; wer braucht mich; quién me espera; qui attend",
  "find-current-thread":
    "find a word in this chat; search here; look for text in the conversation; in diesem chat suchen",
  "change-chat-detail":
    "show less detail; hide the steps; show everything the agent does; only the answers",
  "action:open-file-picker": "open a file by name; jump to a file; datei öffnen",
  "action:search-project-contents":
    "search the repo; look through the code; grep; find text in all files; im code suchen; buscar en el código; search inside all files; text in the code; grep; find this text everywhere; in allen dateien suchen",
  "action:add-project":
    "open a folder; bring in a folder; use an existing repo; ordner öffnen; abrir carpeta; ouvrir un dossier; open a folder; clone a repository; add my code; get a repo from github; import a repository; ordner öffnen; projekt hinzufügen; abrir carpeta; ouvrir un dossier; フォルダを開く",
  "action:new-project":
    "empty project; new workspace; leeres projekt; proyecto vacío; projet vide; 新しいプロジェクト; start from nothing; empty project; new app; new repository; neues projekt; nuevo proyecto; nouveau projet",
  "action:import":
    "bring my old chats; chats from chatgpt; move over from claude; get history from codex; alte chats übernehmen",
  "action:change-theme":
    "another colour scheme; other colors; pick a theme; different look; farben ändern; cambiar colores; changer les couleurs",
  "appearance:dark":
    "dark mode; make it dark; too bright; night mode; black background; dunkel; dunkelmodus; modo oscuro; mode sombre; ダークモード",
  "appearance:light":
    "light mode; make it light; white background; hell; hellmodus; modo claro; mode clair; ライトモード",
  "action:change-appearance":
    "dark mode; light mode; make it dark; too bright; night mode; black background; dunkel; dunkelmodus; hell; modo oscuro; mode sombre; ダークモード",
  "app-look-terminal": "look like a terminal; hacker style",
  "app-look-standard": "normal look; back to the normal design",
  "action:pull-requests": "code waiting for review; open merge requests; what needs review; prs",
  "action:issues": "open tickets; bug list; tasks from github; offene fehler",
  "action:workflows": "automations; runs with several steps",
  "action:usage":
    "how much have I spent; token bill; cost so far; wie viel habe ich verbraucht; cuánto he gastado; combien ai-je dépensé; 使用量; how much did I spend; tokens left; cost; bill; limits; how much is left; money spent; quota; kosten; verbrauch; wie viel habe ich verbraucht; cuánto he gastado; combien j'ai dépensé; 使用量; 料金",
  "action:settings": "options; preferences; configure; einstellungen; ajustes; réglages; 設定",
  "action:project-settings":
    "rename the project; icon of the project; remove the project; projekt umbenennen",
  "action:setup": "set it up again; first steps; introduction; walk me through; einrichtung",
  "action:triage":
    "report a bug in fox; something is broken in this app; contact support; send feedback; help; fehler melden; ayuda; signaler un problème; hilfe",
  "action:copy-thread-link":
    "link to this chat; copy url of this conversation; link kopieren; copiar enlace; copier le lien; リンクをコピー; link to this chat; send someone the address of this chat; url of the conversation; link kopieren",
  "action:share-thread-with-guest":
    "invite a colleague; show this chat to someone; let a friend watch; share this; chat teilen; compartir; partager",
  "action:restart-agent-session":
    "restart the agent; agent is stuck; reload skills; it hangs; agent neu starten; reiniciar; redémarrer",
  "action:link-pull-request": "attach a pull request to this chat; this chat belongs to pr",
  "action:open-thread-subagents":
    "helpers of this chat; who works for this chat; child agents; helfer anzeigen; what the helpers are doing; show helpers; other agents of this chat; children",
  "action:open-fox":
    "map of the code; is it ready; what breaks if I change this; what the project remembers",
  "action:goal":
    "keep going until the tests pass; work until it is done; do not stop before it works; set a goal; weitermachen bis die tests laufen; ziel setzen; seguir hasta terminar; continuer jusqu'à la fin",
  "action:review-by-importance":
    "what should I check first; show the risky changes; most important changes; was soll ich zuerst prüfen; wichtige änderungen; cambios importantes; changements importants",
  "chat-steps":
    "what did the agent do step by step; go back to an earlier step; which step broke it; replay the run; schritt für schritt; einen schritt zurück; paso a paso; étape par étape",
  "action:teach-task":
    "show fox how to do it; record what I do; learn my clicks; zeig fox wie es geht; aufnehmen; grabar lo que hago; enregistrer mes actions",
  "thread-action:archive":
    "put away; done with this chat; gespräch weglegen; archivieren; archivar; archiver; アーカイブ; put this chat in the archive; put this away; I am done with this chat; archivieren; archivar; archiver",
  "thread-action:delete":
    "delete this chat; throw this chat away; remove this conversation; get rid of this; erase; löschen; chat löschen; borrar; eliminar chat; supprimer; 削除",
  "thread-action:pin":
    "keep this chat on top; favorite this chat; stick to the top; anheften; oben halten; fijar; épingler",
  "thread-action:snooze":
    "hide this chat until tomorrow; remind me later; not now; come back to this next week; später erinnern; recordar más tarde",
  "thread-action:popout":
    "open this chat in a second window; own window; move to the other monitor; eigenes fenster",
  "thread-action:save-as-skill":
    "turn this chat into a skill; remember how to do this; do this again later; make this reusable; learn this",
  "terminal-actions":
    "open terminal; shell; command line; console; run a command myself; konsole; terminal öffnen; ligne de commande; ターミナル",
};
