## Context

New project, see `proposal.md`. One desktop app that captures interview audio, transcribes it locally, labels roles by channel, asks an LLM for short answer hints, and hides itself from screen sharing. It must run on Windows, macOS and Linux and support a second-device setup. Latency is the main quality bar: a hint should start appearing 1.0-1.8 s after the interviewer stops talking.

## Goals / Non-Goals

**Goals:**
- One codebase for Windows, macOS, Linux; usage mode chosen in settings.
- Role separation by channel (mic = candidate, system output = interviewer), no voice-based guessing in the main modes.
- Local, streaming STT with one specialized model per language (RU, EN).
- Pluggable LLM providers, including the user's Claude Pro/Max subscription with automatic sequential failover along a user-ordered chain of models.
- Window excluded from capture on Windows and macOS; on Linux (X11) the window is kept out of the shared area (D8, Linux only); HOST + VIEWER for Wayland and proctored setups.

**Non-Goals:**
- Phone/tablet clients.
- Cloud STT.
- More than two languages, or switching language mid-session.
- Distributing the subscription adapter to other users (personal use only, see Risks).
- Defeating proctoring software or kernel-level capture.
- Meeting bots that join the call.

## Decisions

### D1. Electron as the shell
Electron gives `setContentProtection`, `globalShortcut`, tray, `safeStorage`, utility processes and WebRTC on all three OS from one TypeScript codebase.
- Alternative: Tauri. Smaller binary, but capture exclusion, loopback audio and WebRTC would need more native glue per OS. Rejected for MVP speed.
- Alternative: native per OS. Best control, three codebases. Rejected.

### D2. Audio capture per OS, role by channel
| OS | Interviewer channel | Candidate channel |
| --- | --- | --- |
| Windows | WASAPI loopback (per-process loopback on Win10 2004+) | mic |
| macOS 14.2+ | Core Audio Process Taps; fallback ScreenCaptureKit audio | mic |
| Linux | PipeWire/PulseAudio monitor source | mic |

Native capture lives in a small N-API addon per OS; frames go to the STT process as 16 kHz mono PCM. Echo: WebRTC AEC on the mic channel using the loopback as reference.
Linux implementation (task 4.4): a child `pipewire` process runs only `libpipewire-module-echo-cancel` (WebRTC) in `monitor.mode`, so the default sink monitor is the reference and playback is not rerouted; the candidate channel records its echo-cancelled source. WebRTC noise suppression is off (it cost STT accuracy in A/B). If the module is unavailable, the raw mic is used and headphones are recommended.
- Linux revision (spike 1.6, task 4.3): Chromium/getUserMedia does not expose PipeWire monitor sources, and a native N-API addon is not worth its build glue for the MVP. Linux instead spawns the PipeWire/Pulse stack's own recorder (`parecord`) per channel, emitting the same 16 kHz mono PCM. Trade-off: whole-source capture only (no per-process interviewer source) and a runtime dependency on the recorder binary, which ships with PipeWire. Upgrade to a libpipewire addon if per-process capture becomes a hard requirement. Windows/macOS still use the native addon.
- Windows/macOS revision (task 4.0): instead of N-API addons, use Chromium's built-in loopback in Electron 39+: `session.setDisplayMediaRequestHandler` answers with `audio: 'loopback'` (WASAPI loopback on Windows, CoreAudio Tap on macOS 14.2+, needs `NSAudioCaptureUsageDescription` in Info.plist), the mic comes from `getUserMedia`. The video track is stopped at once; an AudioWorklet resamples 48 kHz float to 16 kHz s16 and posts frames over a `MessagePort` straight to the STT process. Trade-off: whole-system loopback only (no per-process source), and Chromium's AEC cancels only Chromium's own playback, so mic echo cancellation on Windows/macOS stays open. macOS implementation (task 4.2): the hidden capture page (`renderer/capture.html`) runs at 16 kHz so Chromium resamples, the worklet emits 20 ms s16 frames, and frames go to main over IPC (not a `MessagePort` to the STT process) so they reuse the Linux `Recorder` path: mic mute, framing, dead-channel notices and the level meters. Cost: one IPC hop of 50 x 640 B/s per channel. A loopback track that arrives `ended` (missing System Audio Recording permission) is reported as a dead interviewer channel. Default mic only (no device list on macOS yet). `--capture-test[=s]` writes both channels to `~/ia-capture-test/*.wav` + `report.txt` for testers and CI.
- Alternative: virtual audio driver (BlackHole, VB-Cable). Extra install and user routing. Kept only as a VIEWER-SOLO fallback.
- Alternative: diarization on a mixed stream. Slower and less accurate. Used only in VIEWER-SOLO.
- VIEWER-SOLO diarization (task 10.1): implemented embedding-agnostic, the same split as the STT streaming layer (D5). A speaker-embedding net (x-vector / ECAPA run on each finished segment's PCM) is produced upstream and passed in as a `number[]`; clustering and the Me-mapping are pure and testable without the native model. `src/main/stt/diarize.ts`: `Diarizer.assign(embedding)` does online nearest-centroid clustering by cosine similarity (threshold 0.5, speaker cap 2 for an interview; past the cap a segment joins its nearest speaker, so a stray voice never opens a third), centroid = running mean. `SpeakerMap.setMe(id)` is the one-click mapping: the clicked speaker -> candidate role, every other -> interviewer, applied for the rest of the session; `roleOf` returns null until the click. Role type reuses `Turn["role"]`. shortcut: fixed threshold, no offline re-clustering/re-scoring of past segments; upgrade to spectral/agglomerative diarization if two similar-timbre voices merge. Deferred to manual verify: the real embedding net, the "Me" UI button, and the two-speaker-recording accuracy check.

### D3. Local STT: sherpa-onnx in a utility process
- sherpa-onnx runtime, Silero VAD for endpointing.
- RU: T-one streaming model; fallback GigaAM v3 (CTC) if T-one is not supported or too slow.
- EN: NVIDIA Parakeet TDT 0.6B v2; fallback Moonshine for weak CPUs.
- Only the selected language model is loaded. Models are downloaded on first use with checksum verification.
- Revision (task 5.5): until first-use download is wired, installers bundle the RU model (T-one, ~138 MB) and Silero VAD as `extraResources`; `scripts/fetch-models.mjs` fetches them from the sherpa-onnx `asr-models` release on the build machine and refuses a SHA-256 mismatch. Trade-off: every installer is ~140 MB larger and EN has no model yet.
- Interviewer stream has scheduling priority; candidate stream is processed when idle.
- Alternative: Whisper family. Not streaming-native, higher latency, weaker per-language accuracy than the specialized models. Rejected.
- Alternative: one multilingual model. Worse on both languages. Rejected per user choice.

### D4. Usage modes and pairing
- ALL-IN-ONE: capture + STT + LLM + overlay on the interview machine (Windows, macOS, Linux X11; hiding per D8).
- HOST: tray agent, capture only, sends 2 Opus tracks over WebRTC.
- VIEWER: receives tracks, runs STT + LLM + UI.
- VIEWER-SOLO: no HOST; audio from a cable splitter or room mic, diarization maps speakers.
- Pairing: QR or 6-digit code, mutual key pinning, DTLS-SRTP media, mDNS discovery with manual IP fallback. No relay server in MVP (LAN only).
- Link (spike 1.7): office Wi-Fi isolates clients (no multicast, no client <-> client TCP), so Wi-Fi LAN is a home-only path. The supported office path is a direct cable (Ethernet or USB-C/Thunderbolt) between HOST and VIEWER: a two-node link with no AP, link-local addresses (169.254.x), mDNS works on it. The app lists the cable interface first and shows its address for manual entry. Linux: NetworkManager needs the wired profile set to "Link-Local Only" (no DHCP on a bare cable). Corporate VPN on HOST does not block it (Cisco rules drop only on `cscotun0`).
- Alternative: relay (TURN) over the internet. Works through isolation, but adds a server and routes traffic via the corporate VPN. Deferred past MVP.
- Alternative: stream raw PCM over WebSocket. Simpler, no jitter buffer or congestion control. Rejected.

### D5. Hint pipeline
```
HR audio -> VAD -> partial STT --300 ms silence--> speculative LLM request
                                  |                     |
                     speech resumes: cancel        first token -> overlay
```
- Context (11.8g): the model holds the whole session conversation: prefix (CV, vacancy, notes) once, then every turn of both sides with role labels, plus marks of the hints already shown. Only new turns are sent with each request. Subscription: the warm CLI process keeps the history itself (first message = instructions + prefix + turns so far, later messages = new turns only; a respawn resends the full transcript once). HTTP adapters send the full history; its unchanged start hits the provider prompt cache (`cache_control` on Anthropic, automatic prefix cache on DeepSeek/OpenAI-compatible). shortcut: no summary of old turns; add one when a transcript passes ~50k tokens.
- Decision (11.8g): a request follows every finished turn of either side except pure filler; no regex decides "is it a question". The reply starts with an action mark: `HINT` (new hint), `ADD` (supplement to the active hint for the current question; unlimited count; only after a candidate turn closed by silence), `DONE` (topic closed; active hint dimmed), `NONE` (no change). The pipeline holds the stream until the mark is known, as it did for `NONE`.
- Supplements apply only to the active hint: once a newer `HINT` or a `DONE` replaced it, a late `ADD` is dropped in code even if the model sent it.
- Queue, not cancel (11.8g): turns that finish during a running reply wait and go in one request after it ends, so a filler or side remark never kills a hint in progress. The hotkey and the early start still follow D5 above.
- Alternative: keyword/regex pre-filter for questions (`looksLikeQuestion`). Rejected 2026-12-02: misses questions inside phrases ("привет, ты знаешь что-нибудь об Ангуляр") and questions split over turns. Alternative: last N turns only. Rejected: the model must follow the whole conversation to judge supplements and closed topics.
- Cost: about one request per finished turn of either side (estimate 100-200 per interview hour, to be measured); on the subscription this spends the message limit.
- Prompt calibration (11.8g, measured 2026-12-02): Sonnet on the subscription answered NONE to a short candidate answer while the prompt allowed NONE for "the candidate is still answering". The prompt now says a Candidate message arrives only after a pause and prefers ADD over NONE after a short answer. Filler that starts no request: at most 3 words, all from a fixed set ("угу", "так", "хорошо", "ok"...); "да"/"нет" are answers.
- Overlay (11.8g): supplement bullets start with "+ "; the window jumps to the supplement's first line once it exists (the first streamed chunk is often only "-"), highlights it like a new hint's first line, and in the band leaves room below so the line reaches the top. Main logs one line per reply: `hint N <MARK> <- <turns sent>`.

### D6. LLM profiles and router
- Profile: name, adapter (`anthropic`, `openai-compatible`, `claude-subscription`), baseURL, model id, key ref, `active` flag. Keys stored with Electron `safeStorage`; config holds only a reference. Profiles are kept in a user-ordered list; settings hold `primaryProfileId`.
- Presets: Claude Haiku (API) `claude-haiku-5-5` (low effort), Claude Sonnet (API) `claude-sonnet-5-5`, Claude Opus (API) `claude-opus-5-5`, Claude subscription (no key, owners-only notice; the profile model goes to the CLI as `--model`), DeepSeek, Groq, Cerebras, OpenRouter, Ollama `http://localhost:11434/v1`, Custom.
- One chain per session: the primary, then the other active profiles in list order. Inactive profiles are stored but never used. No primary -> "Start interview" disabled with the reason. Turning the primary off hands the mark to the next active profile below (else above); with none left, there is no primary. A backup is optional: with one profile, its failure shows the error in the hint. Health per profile: OK, SLOW, LIMITED, DOWN.
- Connection check: an active profile is checked (one short request, as "Test") when activated, when the LLM tab opens and when its model changes; "Test" re-runs it. Row states: "checking…", green "checked", error text. Primary checking or failed -> "Start interview" disabled, reason asks to pick another primary or fix the key. Failed backup -> warning under Start, the backup stays in the chain (the failure may be transient).
- Sequential failover (the only router mode): requests run one at a time; a trigger benches the current profile for the rest of the session (cleared only by restart; a benched profile sinks to the back of the chain) and the next active profile in list order becomes current.
  - Triggers: any error, usage limit, near-limit warning from the subscription, or first token slower than the slow threshold (5 s).
  - First token < abort threshold (10 s) -> show the answer this turn; if a warning was seen or TTFT > 5 s, bench and start the next turn on the next profile.
  - No first token by 10 s, an error or a limit -> same-turn failover to the next profile, bench the current one.
  - Every profile fails on the same turn -> the hint shows the error and the notification window raises an alert.
  - Chosen so the subscription primary really answers first, then a clean switch, with one paid request per turn.
- Model list (11.5d): fetched in main on connect with the profile's key, kept in memory per profile, sent to the renderer as plain ids (never the key). Shown as a `<select>` of the listed ids (plus the current model if unlisted) with an "Other…" choice that swaps in a free text field, so manual entry stays; a `<datalist>` was rejected because Chromium filters its suggestions by the current value and would hide every id but the selected one. Measured 2026-12-01: DeepSeek lists only `deepseek-flash` and `deepseek-v4-pro`, both reason before answering by default; `deepseek-chat` is an unlisted alias of flash without reasoning. The add row has no model field (preset + key only); after "Add" the first listed id becomes the model (user choice: no hardcoded tiers or lists in the app), so DeepSeek defaults to `deepseek-flash` (reasons by default, accepted). Turning reasoning off (`thinking: {"type":"disabled"}` works) is deferred until the user finds the speed of a reasoning model too slow.
- Alternative: hedging (parallel request to the backup after an adaptive 800-1500 ms threshold, first token wins, SLOW after 3 lost races) and fast/deep chains with a hotkey switch. Rejected by the user on 2026-12-01: hedging doubles API spend on slow periods and lets the fast backup win over a subscription primary; one chain is simpler to set up and to use in an interview.

### D7. Claude subscription adapter
- Uses the locally installed Claude Code CLI logged in with Pro/Max. One warm long-lived process: `claude -p --input-format stream-json --output-format stream-json`, tools disabled, custom short system prompt.
- Streams token deltas: `--include-partial-messages`, text read from `stream_event` / `content_block_delta` / `text_delta`. Without the flag the CLI emits the whole `assistant` message only at completion, so the measured "TTFT" was the full answer time (warm 3.0-4.1 s). With deltas, warm first token is 0.6-0.9 s, cold 2.2 s (2026-11-30, scripts/subscription-duration.mjs PARTIAL=1). The final `assistant` event is ignored for a turn that already streamed deltas (no duplicate text).
- Warm-up: the first turn of a process pays CLI start plus a cold API call (~2.2 s to first token, ~5-6 s total). "Start interview" warms the session by itself: the adapter spawns the process and sends one short ping turn whose reply is discarded. Until warm-up completes, the overlay shows the progress; next to the title, the notice says the session is warm after the ping turn ends. The notice has no button because the band pointer barrier keeps the mouse out; a failed warm-up is retried with the hint hotkey. An API primary gets the same notice: one short request at start, so a key revoked since the LLM tab check shows red at once. Costs one tiny subscription turn per session.
- Child env drops `ANTHROPIC_API_KEY`, otherwise the CLI would bill the API key.
- Login status is shown by the connection check of the subscription profile (missing CLI or logged out -> error text, Start blocked when it is the primary).
- Alternative: Agent SDK with claude.ai login inside the app. Not allowed for third-party products. Rejected.
- Alternative: no subscription support. Rejected per user requirement.

### D8. Capture invisibility
- Windows: `setContentProtection(true)` -> `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`.
- macOS: `setContentProtection(true)` -> `NSWindow.sharingType = .none`.
- Windows and macOS: the hint window is a semi-transparent always-on-top overlay excluded from capture by the calls above; it may float over the shared area.
- Linux only (X11; Linux MVP target is Linux Mint Cinnamon): there is no capture-exclusion API (`setContentProtection` is a no-op on X11), so the window is kept out of the shared area instead of being excluded from capture:
  - The user picks the monitor under the camera in settings. At session start the app runs `xrandr --setmonitor IA-SHARE <w>/<mmw>x<h-band>/<mmh>+<x>+<y+band> none`, a logical monitor that covers that monitor minus a top band (default 150 px). At session end, quit, or the next start after a crash it runs `xrandr --delmonitor IA-SHARE`.
  - The hint window sits in the band, about 500 px wide, centered under the camera, so the candidate's eyes stay near the lens while reading. Hints there keep the normal format and prompt (no band-specific shortening, answer quality comes first); what does not fit the band scrolls by hotkey.
  - The candidate shares `IA-SHARE` (or the other monitor), never the band monitor. The hint window stays visible in the band at all times (no hide).
  - Pointer barrier: the share tool draws the real cursor, so a cursor that enters the band vanishes from the interviewer's view. During the interview an XFixes pointer barrier along the bottom edge of the band (band monitor width only) stops the cursor there, so it stays visible on the top edge of `IA-SHARE`. The main process creates it over its own X11 connection, speaking the raw protocol from Node (no external program, no native addon); X11 drops a barrier when its client disconnects, so closing that connection (band stop, quit, crash) removes it. The band is then mouse-free: every in-interview action, including quit, goes through global hotkeys.
  - Notification window: a second frameless window in the band, right of the hint window (same flags as the hint window, height = band, about 400 px wide, clamped to the band monitor). It shows the share notice permanently (no OK button: the band is mouse-free) and takes messages from the main process over IPC through one `notify(text, level)` call (any warning for the user: AI server down, errors, info; level info/warning/error picks a bright blue/yellow/red background); each one shows for 5 s, a newer one replaces it and restarts the timer, then the share notice returns. The band strut and barrier already span the whole band monitor width, so nothing changes there. If the band cannot be created there is no notification window: the refusal stays in the main window as before. Windows and macOS: not in this task (no band there; their messages stay in the overlay).
  - Settings live in the Settings state (D9); the band exists only in the Interview state.
  - Spike result (2026-12-01, user's machine: DisplayPort-0 left, HDMI-A-0 right with the camera): Chrome on Cinnamon X11 lists `IA-SHARE` as a separate screen and its share omits the band. Zoom and Teams desktop not checked yet.
  - Alternatives rejected: Wayland compositor rules (KDE "Hide from ScreenCast" is manual and not persistent; niri/Hyprland block-out shows a black box and needs a desktop switch), a second always-free physical monitor (needs extra hardware, eyes leave the camera).
- Linux Wayland or no `xrandr`: no hiding; toggle disabled, HOST + VIEWER recommended.
- Plus: skip taskbar, hide from window switcher, always on top, click-through, opacity, global hotkeys that do not take focus. Self-check via `desktopCapturer` screenshot and pixel diff.

### D9. App states and tab shell
- Two app states, separate from the usage mode (D4): Settings and Interview. Main owns the state (`settings` | `interview`); the renderer only shows it.
- Settings: the app starts here. A normal framed window with tabs, mouse and keyboard work, choices are saved through main (`SettingsStore`, `SecretStore`).
- Start interview (button in the Interview tab) runs in main: on Linux X11 ALL-IN-ONE it creates `IA-SHARE`, moves the hint window into the band, raises the pointer barrier and registers the session hotkeys (today this happens at app start, a shortcut until this task); on Windows and macOS the window becomes the compact capture-protected overlay. The Router and the subscription warm-up start here too (task 11.6).
- Interview: only the transcript and hints. Every settings-changing `ipcMain.handle` rejects the call while in Interview, so a stray renderer call cannot change settings mid-call.
- Stop interview: a global hotkey (the band is mouse-free). Main removes `IA-SHARE`, the barrier and the band, unregisters the session hotkeys and restores the Settings window.
- Tabs: one registry array in `src/renderer/tabs/` of `{ id, title, mount(el) }`. The Interview tab is first and pinned (Start interview, last-session transcript); other tabs (LLM profiles and priority, Audio check, General) are one entry plus one module each. Existing renderer features (profiles UI, precheck meters, protection badge) mount inside tabs unchanged.
- Alternative: a separate settings window reachable during the interview. Rejected: settings could change mid-call, and on Linux the band is mouse-free anyway.

## Risks / Trade-offs

- [macOS 15+ may ignore `sharingType = .none` for ScreenCaptureKit captures] -> Self-check on every session start; if visible, warn and recommend HOST + VIEWER.
- [Subscription adapter violates terms if distributed] -> Personal-use build flag; off by default; not shipped in public builds.
- [CLI limit error format and reset time undocumented] -> Spike; default 15 min LIMITED when reset time is unknown.
- [CLI TTFT may be higher than API] -> Warm-up before the interview; a first token slower than 5 s benches it in favor of the next profile; source shown per hint.
- [T-one not supported by sherpa-onnx] -> Fallback to GigaAM v3.
- [Chromium/Electron may not see Linux monitor sources] -> Native PipeWire addon.
- [Linux: interviewer asks to share the whole monitor, which includes the band] -> Share the other physical monitor where possible. No panic-hide: the user wants the hints visible at all times, so the hide toggle does nothing in the band.
- [Linux: a call client (Zoom, Teams desktop) may not list xrandr logical monitors] -> Check before relying on it; fall back to browser clients or HOST + VIEWER.
- [Linux: leftover `IA-SHARE` after a crash confuses the share dialog] -> Remove it on the next start.
- [Linux: the pointer barrier locks the mouse out of the band] -> Quit and all session actions have global hotkeys; mouse work waits for the later "Setup" mode.
- [Corporate Wi-Fi isolates clients: no mDNS, no direct TCP] -> Direct cable between HOST and VIEWER; VIEWER-SOLO when no cable.
- [Speaker echo mislabels roles] -> AEC with loopback reference; headphones recommended in pre-check.
- [Sequential failover waits up to 10 s when the current profile hangs] -> Accepted by user over hedging to keep one paid request per turn.
- [Use may break interview or employer rules, proctoring may detect the app] -> Notice in onboarding; no anti-proctoring features.

## Migration Plan

New project, nothing to migrate. Rollout: spikes first (tasks group 1), then the Linux MVP (ALL-IN-ONE with the capture-free band, then HOST/VIEWER with a Linux VIEWER), then VIEWER-SOLO, then ALL-IN-ONE on Windows and macOS. Rollback is per feature flag.

## Open Questions

- Reference hardware for the latency targets (CPU class, RAM). Decide after the STT spike.
- Code signing and notarization accounts for Windows and macOS installers. Needed before the first external build.
