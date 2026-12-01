## Purpose

Splits the application into a Settings state, where the user configures everything in a normal window with tabs, and an Interview state, where only the transcript and hints are shown and nothing can be configured.

## ADDED Requirements

### Requirement: Settings and Interview states
The application SHALL have two states, independent of the usage mode: Settings and Interview. It SHALL start in Settings: a normal framed window with tabs, used with mouse and keyboard. "Start interview" SHALL switch it to Interview, where only the transcript and hints are shown and no tab or setting is reachable. A stop-interview hotkey SHALL return it to Settings.

#### Scenario: Launch opens Settings
- **WHEN** the user starts the application
- **THEN** the framed Settings window with tabs opens and no band, barrier or session hotkey is active

#### Scenario: Start interview on Linux
- **WHEN** the user presses "Start interview" in ALL-IN-ONE on Linux X11
- **THEN** the app creates `IA-SHARE`, moves the hint window into the band, raises the pointer barrier and registers the session hotkeys

#### Scenario: Start interview on Windows or macOS
- **WHEN** the user presses "Start interview" in ALL-IN-ONE on Windows or macOS
- **THEN** the window becomes the compact always-on-top overlay hidden from capture

#### Scenario: Stop interview
- **WHEN** the user presses the stop-interview hotkey during an interview
- **THEN** the app removes `IA-SHARE`, the barrier and the band, unregisters the session hotkeys and shows the Settings window again

#### Scenario: Settings locked during an interview
- **WHEN** a settings-changing call reaches the main process while the app is in Interview
- **THEN** main rejects it and nothing is saved

### Requirement: Extensible tabs
The Settings window SHALL show tabs built from one registry list. The Interview tab SHALL be first and always present; it holds "Start interview" and the transcript of the last session. Every other tab (for example LLM profiles and priority, audio check, general settings) SHALL be one registry entry plus its own module, so a tab or a feature inside it is added or removed without changing the shell.

#### Scenario: Tab added
- **WHEN** a developer adds a registry entry with a title and a module
- **THEN** the new tab appears in the Settings window after the Interview tab, with no other code changed

#### Scenario: Saved choice survives restart
- **WHEN** the user changes a setting in a tab, saves it and restarts the app
- **THEN** the tab shows the saved value
