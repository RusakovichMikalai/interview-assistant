# Interview Assistant

Desktop app that listens to an interview call, transcribes it locally, labels
roles by audio channel, asks an LLM for short answer hints, and can hide itself
from screen sharing. Windows, macOS, Linux. See `openspec/changes/` for the full
specification.

## Status

MVP in progress (OpenSpec change `interview-assistant-mvp`, see `tasks.md` for
the exact state). Works end to end on Linux (X11): two-channel capture, local
STT (T-one, Russian), LLM hints in a capture-free band, hotkeys, settings.

| OS | Audio capture | State |
| --- | --- | --- |
| Linux | `parecord` on the PipeWire/Pulse monitor + mic, PipeWire WebRTC AEC | verified |
| macOS 14.2+ | Chromium CoreAudio Tap loopback + `getUserMedia` mic in a hidden page | built, waiting for a test on a real Mac |
| Windows | not implemented (task 4.1) | app opens, no audio |

macOS limits: whole-system loopback (no per-app source), default mic only, no
echo cancellation (use headphones). Installers are unsigned; the macOS build is
Apple Silicon only.

## Develop

```bash
npm install
npm run fetch-models  # T-one + Silero VAD into models/ (SHA-256 checked)
npm run build         # compile main + renderer, copy assets -> dist/
npm start             # build and launch Electron
npm test              # unit tests (vitest)
npm run test:e2e      # Electron e2e (Linux: xvfb-run -a npm run test:e2e)
npm run typecheck     # type-check both tsconfig projects
npm run dist          # fetch models, build installers for the current OS
```

CI (`.github/workflows/build.yml`) runs the unit tests, builds the installers
for Windows, macOS and Linux (artifacts `installer-*`), and runs the
`macos-capture` smoke test on macOS 15 (artifact `macos-capture-test`).

## Models

Installers bundle the Russian T-one streaming model and Silero VAD (~140 MB) as
`extraResources`; the packaged app loads them from `resources/models`, a dev run
from `<repo>/models`. `scripts/fetch-models.mjs` downloads them from the
sherpa-onnx `asr-models` release and fails on a checksum mismatch.

## Logs and capture test

The main process mirrors its console into `main.log` (previous run:
`main.old.log`) in the OS log folder:

- macOS: `~/Library/Logs/Interview Assistant/`
- Linux: `~/.config/Interview Assistant/logs/` (dev run: `~/.config/interview-assistant/logs/`)
- Windows: `%APPDATA%\Interview Assistant\logs\`

The log holds app start, interview start/stop, capture stages, every recognized
phrase (`stt interviewer: ...`), hint lines and notices. It contains the
interview transcript, but never API keys.

`--capture-test[=seconds]` records both channels for N seconds (default 10)
into `~/ia-capture-test/capture-test-{system,mic}.wav`, checks that STT starts,
writes `report.txt` (verdict per channel + stage trace) and quits; exit code 0
only when everything works.

## Testing on a Mac

1. Download the `installer-macos-latest` artifact of a green CI run, open the
   `.dmg`, drag the app into Applications.
2. The build is unsigned: run once
   `xattr -cr "/Applications/Interview Assistant.app"`.
3. Quick check: `open -a "Interview Assistant" --args --capture-test=20`,
   allow the microphone and "Screen & System Audio Recording" when asked, play
   any video and talk. If a channel fails, quit, run it again (macOS applies the
   screen permission after a restart) and send `~/ia-capture-test/report.txt`.
4. Real use: start the app normally, add an LLM profile (API key, or the
   `claude` CLI for a Claude subscription), start an interview, then send
   `~/Library/Logs/Interview Assistant/main.log`.

## Layout

```
src/main/      Electron main process: window, settings store, secret store, STT supervisor
src/main/capture/  Audio capture: linux.ts (parecord), mac.ts (capture page), session audio, levels
src/renderer/  UI: settings tabs, hint overlay/band, chat; capture.html (macOS capture page)
src/utility/   STT utility process (sherpa-onnx, VAD)
src/shared/    Types shared across processes (settings schema)
test/          Unit tests
e2e/           Electron e2e tests (Playwright)
scripts/       Build helpers (copy-assets, fetch-models) and live probes
```

## Secrets

API keys are never written to `settings.json`. The settings file holds only a
`keyRef`; the encrypted key lives in a separate file via Electron `safeStorage`
(`SecretStore`). See `src/shared/settings.ts` and `src/main/secret-store.ts`.
