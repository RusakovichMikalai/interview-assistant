## 1. Spikes

- [ ] 1.1 Run T-one in sherpa-onnx on a 10-min RU interview recording; record WER and RTF; verify: report file with numbers, decision T-one vs GigaAM v3
- [ ] 1.2 Run Parakeet TDT 0.6B v2 and Moonshine on a 10-min EN recording; verify: report with WER, RTF, finalize latency after end of speech
- [ ] 1.3 Measure TTFT of each preset (Claude Haiku/Sonnet, DeepSeek, Groq, Cerebras, Ollama) with a 2k-token cached prefix; verify: table with p50/p90 over 20 requests
- [x] 1.4 Run a warm `claude -p` stream-json process with tools disabled and no `ANTHROPIC_API_KEY`; capture TTFT and the exact limit error and reset-time format; verify: report with sample error payload
- [ ] 1.5 Check capture exclusion on Windows 11, macOS 14 and 15 with Zoom, Teams, Meet (Chrome) full-screen share; verify: screenshots from the receiving side
- [x] 1.6 Check that Electron/Chromium lists PipeWire monitor sources on Ubuntu 24.04 and Fedora; verify: note with result, decide on native addon
- [x] 1.7 Check mDNS discovery between two laptops on home Wi-Fi and a guest corporate network; verify: note with result

## 2. Project skeleton

- [x] 2.1 Create Electron + TypeScript project with main, renderer, utility process and electron-builder targets for win, mac, linux; verify: installers build in CI for all three OS
- [x] 2.2 Add settings store (mode, language, profiles, hotkeys) without secrets; verify: unit test that saved settings JSON contains no key values
- [x] 2.3 Add secret storage via `safeStorage`; verify: unit test round-trip and absence of the key in logs

## 3. Usage modes

- [x] 3.1 Mode selector with per-OS availability (no ALL-IN-ONE on Linux) and lock during session; verify: unit tests for availability matrix and lock
- [x] 3.3 Revise availability: ALL-IN-ONE offered on Linux X11 (hidden by the band, 8.5), not on Wayland; verify: unit tests for the updated matrix incl. X11 vs Wayland
- [ ] 3.2 HOST tray-only mode without hint window; verify: manual check on each OS, documented in README

## 4. Audio capture

- [x] 4.0 Upgrade Electron 33 -> 39 (Chromium loopback: WASAPI on Windows, CoreAudio Tap by default on macOS 14.2+); verify: typecheck, unit tests and e2e pass, app starts and Linux capture still works
- [ ] 4.1 Native capture addon for Windows (WASAPI loopback, per-process when available) and mic; verify: integration test writes 10 s of both channels to WAV
- [ ] 4.2 macOS capture without a native addon (design D2 Windows/macOS revision): Chromium CoreAudio Tap loopback via `setDisplayMediaRequestHandler` + `getUserMedia` mic in a hidden capture page, `NSAudioCaptureUsageDescription`/`NSMicrophoneUsageDescription` in Info.plist, an ended loopback track (no permission) reported as a dead channel; verify: unit tests, `macos-capture` CI job, and `--capture-test` WAV test on macOS 14.2+ and 15
- [x] 4.3 Linux capture from PipeWire/Pulse monitor source and mic; verify: same WAV test on Ubuntu
- [x] 4.4 AEC on mic channel with loopback reference; verify: speaker playback test, interviewer speech not transcribed as "Me"
- [x] 4.5 Pre-interview check with level meters and silent-channel warning; verify: unit test for silence detection, manual UI check

## 5. Speech recognition

- [x] 5.1 STT utility process with sherpa-onnx, Silero VAD, partial and final events; verify: test on recorded audio, final within 500 ms on reference hardware
- [x] 5.2 Model download with checksum and per-language loading; verify: test that only the selected model is loaded and start is blocked when missing
- [x] 5.3 Interviewer-channel priority scheduling; verify: load test with both channels, interviewer finals not delayed
- [ ] 5.4 Offline check; verify: session with network disabled keeps transcribing
- [ ] 5.5 Bundled models in installers: CI downloads the T-one streaming model and Silero VAD from the sherpa-onnx releases (pinned SHA-256) into `models/`, electron-builder ships them as `extraResources`, the packaged app loads them from `process.resourcesPath/models` (dev keeps `<app>/models`); verify: unit test for the model path, CI fails on a checksum mismatch, packaged macOS app transcribes

## 6. LLM routing

- [x] 6.1 Profile model, presets, CRUD UI and "Test" button with TTFT; verify: unit tests for presets, manual test against one API
- [x] 6.2 Adapters `anthropic` and `openai-compatible` with streaming and abort; verify: tests with a mock server
- [x] 6.3 `claude-subscription` adapter: warm CLI process, env without `ANTHROPIC_API_KEY`, login detection, restart on crash; verify: tests with a fake CLI binary
- [x] 6.4 Router: health states, failover on limit and error, LIMITED until reset; verify: unit tests for each transition with fake clocks
- [x] 6.5 Hedging: adaptive threshold (800 ms start, p90 of 20, cap 1500 ms), first-token wins, loser abort, no mixing, SLOW after 3 lost races for 5 min; verify: unit tests with controllable fake adapters (superseded by 11.5b)
- [x] 6.6 Mandatory backup when subscription is primary; verify: test that session start is refused (superseded by 11.5c: backup no longer mandatory)
- [x] 6.7 Source and health indicator in overlay; verify: UI test shows `SUB`, `API`, `API (limit)`
- [x] 6.8 Fast/deep chains with hotkey switch; verify: test that next request uses the selected chain (superseded by 11.5b)
- [x] 6.9 Fallback profile setting in UI (one shared cross-chain fallback per the sticky design, not per-chain; mandatory backup when subscription is primary); verify: UI test that the chosen fallback is saved as the backup (superseded by 11.5b)
- [x] 6.10 Sticky bench: `benched` set in Router, benched profile sinks to the back of `activeOrder` until restart, never auto-cleared; verify: unit test that a benched profile stays last
- [x] 6.11 Sticky-fallback turn logic (precedes hedging on the chain): slow threshold 5 s, abort threshold 10 s; first token < 10 s streams head fully, then bench if a warning was seen or TTFT > 5 s; no token by 10 s or an error -> same-turn failover + bench; verify: unit tests with fake adapters and clock for each branch
- [x] 6.12 Surface `allowed_warning` from `claude-subscription` adapter to the Router as a non-fatal throttle signal (currently dropped as `{type:"other"}`); verify: test that a warning event benches the primary without aborting the turn
- [x] 6.13 Build the Router from configured profiles at session start (currently `new Router` is never called); verify: test that a session constructs the Router with `[primary, fallback]` (superseded by 11.5b)
- [x] 6.14 `claude-subscription` streams deltas: add `--include-partial-messages`, decode `stream_event` text_delta, drop the final `assistant` text when deltas were seen this turn; verify: tests that deltas stream in order and the final message does not duplicate text
- [x] 6.15 Warm-up before interview: adapter `warmUp()` spawns the process and runs one discarded ping turn; overlay notice "warm up the session" with a warm-up action until done; verify: adapter test that warmUp sends one turn and its text never reaches a hint, UI test that the notice shows before warm-up and hides after

## 7. Answer hints

- [x] 7.1 Context loader for CV, vacancy, notes; included as cached prefix; verify: unit test of prompt assembly
- [x] 7.2 Trigger modes and hotkey; `NONE` handling keeps previous hint; verify: unit tests per mode
- [x] 7.3 Speculative start at 300 ms silence with cancel on resumed speech; verify: test with scripted VAD events
- [x] 7.4 Streaming bullets overlay, transcript with roles, history, session delete; verify: UI test and test that delete removes files
- [x] 7.5 End-to-end latency metric (end of HR speech -> first token on screen) logged per hint; verify: p50 within 1.8 s on reference setup

## 8. Capture invisibility

- [x] 8.1 Hide toggle and hotkey with `setContentProtection`, state shown in window; disabled with message on Linux; verify: manual share test on Windows and macOS
- [x] 8.2 Skip taskbar, switcher hiding, always on top, click-through, opacity; verify: manual check per OS
- [ ] 8.3 Focus-free global hotkeys for all in-session actions; verify: manual test that call window keeps focus
- [x] 8.4 Self-check via screen capture and pixel diff; verify: test reports visible when protection is off
- [x] 8.5 Linux only: `IA-SHARE` manager – camera monitor and band height in settings, `xrandr --setmonitor` at session start, `--delmonitor` at end, quit and next start after a crash; verify: unit tests of the generated xrandr args with a fake runner, manual check in `xrandr --listactivemonitors`
- [x] 8.6 Linux only: hint window placed in the band (about 500 px wide, centered under the camera, never taller than the band), "share IA-SHARE" notice at session start; verify: unit test of the computed bounds, manual Chrome share check that the window is not on the receiving side
- [x] 8.7 Linux only: full hint in the band – same format and prompt as elsewhere (no shortening), readable font, the overflow scrolls by hotkey inside the band; verify: test that the prompt does not depend on the band, manual readability check
- [x] 8.8 Linux only: hint window always visible in the band (the hide toggle and its hotkey do nothing there, no panic-hide); self-check captures `IA-SHARE` at start and warns if the window shows in it; verify: unit test of the IA-SHARE source pick, manual test during a Chrome share
- [x] 8.9 Linux only: check that Zoom (web client in Chrome) and Teams (teams-for-linux) list `IA-SHARE`; verify: note with result (spikes/8.9.md)
- [x] 8.10 Linux only: band as a panel – hint window reserves the band as a top screen-edge strut (`_NET_WM_STRUT_PARTIAL` on the band monitor span) so maximized windows on that monitor start below the band and show whole in `IA-SHARE`; strut removed with the band; verify: unit test of the strut values, manual check that a maximized window starts under the band
- [x] 8.11 Close button: a small "×" in the top-right corner of the hint window quits the app; quit removes `IA-SHARE` like any other quit (8.5); verify: manual check that the click closes the app and `xrandr --listactivemonitors` no longer lists `IA-SHARE`
- [x] 8.12 Linux only: pointer barrier – during the interview an XFixes barrier along the bottom edge of the band (band monitor width) keeps the cursor out of the band, so it stays on the top edge of `IA-SHARE`; the main process holds it on its own X11 connection (raw protocol, no external program) and closing it (band stop, quit, crash) removes it; global quit hotkey since the close button is out of mouse reach; verify: unit test of the barrier coordinates, of the barrier requests against a fake X server and of the quit binding, manual check that the cursor stops at the band edge and shows in a Chrome share of `IA-SHARE`
- [x] 8.13 Linux only: notification window in the band right of the hint window – shows the share notice permanently (moved out of the hint window, no OK button); any message for the user (AI server not answering, errors, self-check fail, info) replaces it for 5 s on a bright background, a newer one restarts the 5 s, then the share notice returns; verify: unit tests of the window bounds and of the message timer (fake timers), manual check that the notice stays while hints scroll and that a test message shows for 5 s and the notice returns

## 9. Pairing (HOST / VIEWER)

- [x] 9.1 Pairing by QR and 6-digit code, 5-min expiry, one-time use, key pinning; verify: unit tests for expiry and reuse
- [ ] 9.2 mDNS discovery and manual IP; verify: manual test on LAN
- [ ] 9.3 WebRTC with two Opus tracks, DTLS-SRTP, reject unpaired peers; verify: test that unpaired peer gets no media
- [x] 9.4 Link state, delay indicator, auto-reconnect, gap marker; verify: test with 10 s network drop

## 10. VIEWER-SOLO

- [x] 10.1 Diarization on single mixed input and one-click "Me" mapping; verify: test on a two-speaker recording

## 11. Integration

Wiring tasks 11.4, 11.10, 11.5-11.8 come first; the end-to-end runs 11.1-11.3 depend on them.

- [ ] 11.9 Full mock interview in ALL-IN-ONE on Linux Mint X11 sharing `IA-SHARE`; verify: hints shown in the band, band absent on receiver side, latency log within target
- [ ] 11.1 Full mock interview in ALL-IN-ONE on Windows and macOS with screen share; verify: hints shown, window invisible on receiver side, latency log within target
- [ ] 11.2 Full mock interview in HOST + VIEWER (Linux VIEWER); verify: hints shown on VIEWER, nothing on HOST screen
- [ ] 11.3 Subscription limit and outage drill during a session; verify: hints continue from backup, overlay shows `API (limit)`
- [x] 11.4 IPC bridge: preload exposes typed `invoke`/`on` limited to an allowlist of channels; the hide toggle calls `applyContentProtection` in main and the badge shows the applied state; verify: unit test that unknown channels are rejected, e2e test that the toggle reaches main
- [x] 11.10 App shell: Settings/Interview states in main, tab registry (Interview tab first and pinned; LLM, Audio, General), "Start interview" -> band/`IA-SHARE`/barrier/session hotkeys on Linux or the protected overlay on Windows/macOS, stop-interview hotkey -> back to Settings; main rejects settings IPC during Interview; verify: unit test that the registry builds the tabs and a settings call is rejected in Interview, e2e test Settings -> Interview -> Settings
- [x] 11.10a Hotkeys tab in Settings: read-only table of every hotkey action with its accelerator and a one-line explanation; accelerators come from main over IPC (`hotkeys-get`), so the tab never drifts from what is registered; verify: unit test that the tab lists every action with its key
- [x] 11.10b Mic mute hotkey (`toggle-mic`, Ctrl+Shift+X; Ctrl+Shift+M is the Teams mute): while muted the candidate channel feeds silence to STT, so the open segment ends by VAD and nothing new is transcribed; the recorder keeps running, so unmute is instant; mute resets at interview start; a notice shows the new state; verify: unit test that muted candidate frames reach STT as zeros and the interviewer channel is untouched
- [ ] 11.10c File log for testers: everything main writes to the console (capture trace, STT errors, `hint N` lines, notices) is also appended with a timestamp to `main.log` in the OS log folder (`app.getPath("logs")`, on macOS `~/Library/Logs/Interview Assistant/`), the previous run kept as `main.old.log`; no secrets are logged (transcript text is, testers are told); verify: unit test for the log writer, manual check that the file appears on macOS
- [x] 11.5 Profiles over IPC (in the LLM tab): list, add, edit, delete and "Test" go through main `SettingsStore` + `SecretStore`; API keys never reach the renderer; verify: e2e test that a saved profile survives restart and no key appears in renderer IPC payloads
- [x] 11.5b Single model chain (LLM tab): profile `active` flag and list order replace `role`; settings `primaryProfileId` replaces `fallbackProfileId`; the tab shows an "active" checkbox, a primary radio among active profiles and move up/down buttons, the "Fallback model" select is removed; Router takes one chain (primary, then active profiles in list order), fast/deep chains and hedging code are removed; "Start interview" is disabled with the reason when no primary is set; verify: unit tests for chain building and order, e2e test that order, active and primary survive a restart
- [x] 11.5c Claude subscription and connection check (LLM tab): separate "Claude subscription" preset (no key, owners-only notice) and "(API)" labels on the Claude API presets; the subscription profile's model is passed to the CLI; backup no longer mandatory; automatic check of active profiles (on activate, tab open, key/model change) with "checking…" / green "checked" / error text, "Test" re-runs it; "Start interview" disabled while the primary check runs or failed, with the reason; a failed backup shows a warning and stays in the chain; verify: unit tests for start blockers and the subscription model arg, e2e test that a checked profile shows "checked" and a failed primary blocks Start
- [x] 11.5d Model list from the provider (LLM tab): on connect fetch `/models` with the profile's key, offer the ids as choices in the model field (manual entry kept, a failed or empty list leaves free text and does not change the check result); remove the model field from the add row (preset + key only); right after Add select the first listed model (preset model until then or when there is no list); later checks never change the model; the subscription profile has no list and keeps free text; verify: unit tests for list parsing (OpenAI-compatible and Anthropic shapes), the first-model pick and the failed-list fallback, e2e test that the fake provider's models appear as choices
- [x] 11.5e Primary hand-over (LLM tab): clearing the primary's "active" checkbox makes the first active profile below it primary (else the first above); with no other active profile there is no primary and Start stays blocked; verify: unit test in `profiles.test.ts` for below, above and none
- [x] 11.5f No key field on saved profiles (LLM tab): drop the key input from profile rows and the key replace path in main `edit`; a key changes only by delete and add; verify: UI test that a profile row has no key field, profile tests without key edits
- [x] 11.6 Session start in main on "Start interview" (11.10): Router built from the active chain (11.5b), subscription adapter `warmUp()` reachable; the warm-up notice drives it over IPC (cold -> warming -> ready / failed); verify: test with a fake CLI that the notice reaches ready, manual check with the real subscription
- [x] 11.7 Hint pipeline in main: transcript turns -> `HintTrigger` / `SpeculativeStarter` -> Router -> overlay token stream over IPC; hotkey actions hint, scroll-up, scroll-down act (remaining part of 8.3); dev-only question input (absent from packaged builds) feeds an interviewer turn while STT (5.1) is not wired; verify: e2e test that a typed question streams a hint into the overlay, manual check that the call window keeps focus
- [x] 11.8 Live levels in the pre-interview check (Audio tab): capture RMS -> precheck meters over IPC; verify: manual check on Linux that both meters move and the silent-channel warning clears
- [x] 11.8b Mic device choice (Audio tab): list input sources (Linux: `pactl list sources`, monitors excluded), dropdown with "System default" first, choice persisted in settings; live levels and session capture record from the chosen source; a saved source that is gone falls back to the default with a notice; verify: unit test for source listing and fallback, manual check on Linux that switching LifeCam <-> headset moves the mic meter from the chosen device
  - Session capture does not exist yet: the choice is held in `mic` (main, `resolveMic`); the capture -> STT wiring needed for 11.9 must record from it.
- [x] 11.8c Session audio -> STT -> hints (Linux): while in Interview, `parecord` records system (`@DEFAULT_MONITOR@`, interviewer) and the mic chosen in 11.8b (candidate) in `STT_FORMAT` and streams both to the STT utility process; partials and finals go to the transcript, interviewer finals feed the hint pipeline (11.7) as turns, candidate finals enter the context; capture and STT stop on stop-interview with a flush; a recorder that dies shows a notice instead of silently stopping; verify: unit test with fake recorders and a fake STT process (routing by channel, stop flushes), manual check on Linux that a question played through the speakers gives a hint with no dev question input
- [x] 11.8d New hint focus (hint window): when a new hint starts streaming, the window scrolls instantly to its start and its first line gets a soft background highlight; no further scrolling while it streams; verify: manual check on Linux that a hint arriving while the transcript is scrolled down shows at the top with the first line highlighted
- [x] 11.8e Three band windows and hint feed: in the Linux band a chat window (transcript only, follows the newest line) sits left of the hint window, the hint window shows only hints, notifications stay right; hints form a feed, oldest first, at most 10 (the 11th drops the oldest from the window only), the newest jumps into view with its first line highlighted; scroll hotkeys act on the hint window; without the band one overlay keeps transcript and feed; verify: unit tests for the chat window bounds and the 10-hint cap, manual check on Linux of the three windows and of the 11th hint
- [x] 11.8f Diagram hints: on a request to draw a diagram, architecture or integration the model adds a ```diagram block of edges "From -> To: label" (at most 8 components); the overlay lays the graph out left to right in layers (longest path, cycle back edges ignored; nodes of one column step sideways like stairs, arrows bend around boxes, labels take the free spot along their arrow) and draws it as an SVG at a fixed natural size (boxes 18 px, text 11/10 px, never scaled up), width by aspect ratio, a wider one scrolls sideways in its own box (Ctrl+Shift+Left/Right acts on the diagram in view), no layout library; verify: unit tests for the edge parser, layering, cycles and fenced rendering, manual check on Linux with a live drawing question
- [ ] 11.8g Model-driven hint decision: the model holds the whole session conversation (both roles, shown hints marked; subscription: incremental turns into the warm CLI process, full resend on respawn; HTTP: full history with prompt caching) and after every finished turn of either side (pure filler skipped) replies with an action mark `HINT` / `ADD` / `DONE` / `NONE`; `ADD` appends an unlimited supplement to the active hint only while its question is current (a late `ADD` after a newer `HINT` or `DONE` is dropped in code), `DONE` dims the active hint; turns finishing during a running reply are queued and sent together, never cancelling it; the regex pre-filter `looksLikeQuestion` and the trigger modes are removed (hotkey stays); verify: unit tests for mark parsing, the late-`ADD` drop, the queue and the incremental/full-resend request building, live check on the subscription with "привет, ты знаешь что-нибудь об Ангуляр", an incomplete answer and "достаточно, переходим дальше", and a measured request count and first-token latency over a 30-minute mock interview
