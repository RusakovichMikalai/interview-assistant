## Purpose

Keeps the assistant window off the interviewer's screen when the candidate shares the screen on the same machine, and lets the candidate control it without visible window switching.

## ADDED Requirements

### Requirement: Hide from capture toggle
The application SHALL provide a toggle button and a global hotkey that exclude all assistant windows from screen sharing and screen recording on Windows and macOS. On these OS the window is a semi-transparent overlay that may float over any content, including the shared area. The current state SHALL be visible in the window itself. Linux uses the capture-free band instead (see below).

#### Scenario: Shared screen on Windows
- **WHEN** the toggle is on and the candidate shares the entire screen in a call
- **THEN** the interviewer sees the content behind the assistant window, not the window

#### Scenario: Toggle off
- **WHEN** the user turns the toggle off
- **THEN** the window becomes capturable again

### Requirement: Linux capture-free band (Linux only)
Linux has no window capture-exclusion API, so on Linux (X11) the application SHALL hide itself by keeping its window out of the shared area instead. This requirement applies to Linux only; Windows and macOS use the capture-excluded transparent window above.
- The user SHALL pick in settings the monitor under the camera. The application SHALL reserve a band at the top of that monitor (default height 150 px, configurable) and SHALL create an X11 logical monitor (`xrandr --setmonitor`, name `IA-SHARE`) covering the rest of that monitor.
- The hint window SHALL sit in the band, centered horizontally under the camera, with a narrow width (default about 500 px) so the candidate's eyes stay near the camera while reading.
- The hint window SHALL reserve the band like a desktop panel, so maximized windows on that monitor start below the band and `IA-SHARE` shows them whole, including title, tab and menu bars.
- The application SHALL tell the user to share `IA-SHARE` (or another monitor), never the monitor that holds the band. Since call apps list screens as "Screen N" rather than by name, the notice SHALL describe `IA-SHARE` by its preview: the band monitor without the hint strip on top.
- The application SHALL create `IA-SHARE` when the session starts and SHALL remove it when the session ends, the app quits, or on the next start after a crash.
- The hint window SHALL stay visible in the band at all times; the hide toggle and its global hotkey SHALL NOT hide it there. If the whole band monitor has to be shown, the user shares the other monitor instead.
- During the interview the mouse cursor SHALL NOT enter the band: it SHALL stop at the bottom edge of the band and stay visible on the top edge of `IA-SHARE`. The barrier SHALL disappear with the band (session end, quit, crash). In-interview actions, including quit, SHALL be available by global hotkeys.
- A separate notification window SHALL sit in the band to the right of the hint window, never taller than the band, and SHALL stay visible for the whole session. By default it SHALL show the share notice above, so the notice does not scroll away with the hints. Any message for the user (for example the AI server does not answer, an error, a failed self-check, an info message) SHALL replace the share notice for 5 seconds on a bright background, then the share notice SHALL return. A message that arrives while another one is shown SHALL replace it and restart the 5 seconds.
- A separate chat window SHALL sit in the band to the left of the hint window, never taller than the band (default about 400 px wide, cut at the monitor's left edge). It SHALL show only the live transcript and follow its newest line; the hint window in the band then shows only hints. Without the band the single overlay window keeps both.

#### Scenario: Share notice always visible
- **WHEN** a session runs on Linux and hints scroll in the hint window
- **THEN** the notification window to the right of it still shows the share notice

#### Scenario: Urgent message
- **WHEN** a session runs on Linux and the application raises a new message
- **THEN** the notification window shows that message on a bright background for 5 seconds, then shows the share notice again

#### Scenario: Cursor stops at the band
- **WHEN** a session runs on Linux and the user moves the mouse up towards the band
- **THEN** the cursor stops at the top edge of `IA-SHARE`, stays visible on the receiving side, and does not enter the band

#### Scenario: Shared logical monitor on Linux
- **WHEN** a session runs and the candidate shares `IA-SHARE` in a browser call (verified in Chrome on Cinnamon X11, 2026-12-01)
- **THEN** the interviewer sees the monitor without the top band and does not see the hint window

#### Scenario: Maximized window under the band
- **WHEN** a session runs and the user maximizes a window on the band monitor
- **THEN** the window starts below the band and its top edge is visible in `IA-SHARE`

#### Scenario: Band removed on exit
- **WHEN** the session ends or the application quits
- **THEN** `IA-SHARE` no longer exists in `xrandr --listactivemonitors`

#### Scenario: Leftover band after a crash
- **WHEN** the application starts and finds `IA-SHARE` left from a crashed run
- **THEN** it removes it before anything else

### Requirement: Unsupported OS warning
On an OS, OS version or session where neither capture exclusion nor the Linux capture-free band is available or can be verified, the application SHALL NOT claim the window is hidden and SHALL recommend the HOST + VIEWER mode.

#### Scenario: Linux without X11
- **WHEN** the application runs a hint window on Linux in a session where the band cannot be created (for example Wayland)
- **THEN** the toggle is disabled with the text that hiding is not supported in this session

### Requirement: Low-visibility window behavior
When hiding is on, the window SHALL be absent from the taskbar/dock and the window switcher, SHALL stay on top, SHALL support click-through and adjustable opacity.

#### Scenario: Click-through
- **WHEN** click-through is enabled
- **THEN** mouse clicks pass to the window underneath

### Requirement: Focus-free control
All in-session actions (request hint, scroll hints, toggle hiding, click-through, quit) SHALL be available through global hotkeys that do not move focus away from the call application.

#### Scenario: Hint by hotkey
- **WHEN** the user presses the hint hotkey while the call window is focused
- **THEN** a hint is requested and the call window keeps focus

### Requirement: Self-check
The application SHALL offer a self-check that captures the screen through the OS capture API and reports whether the assistant window appears in it.

#### Scenario: Self-check on Linux
- **WHEN** the self-check runs on Linux with the band active
- **THEN** it captures `IA-SHARE` and reports whether the hint window appears in it

#### Scenario: Self-check fails
- **WHEN** the window is visible in the self-check capture
- **THEN** the application reports that hiding does not work on this system
