# Project rules

- No extra installs for the user. The app must work out of the box: every
  feature relies only on what ships inside the app (Electron, Node, bundled
  models and native addons built into the package) and on what the target OS
  always has. Do not depend on external programs, interpreters or libraries
  the user would have to install (python, python-xlib, xdotool, xrandr/xprop
  from a non-default package, ffmpeg, etc.). If an OS facility is needed, talk
  to it directly (for example the raw X11 protocol over the X socket, as in
  `src/main/invisibility/x11-barrier.ts`). If a dependency seems unavoidable,
  ask the user before adding it.

- Hint diagrams (`src/renderer/diagram.ts`): the current sizes are the
  user-approved maximum: node box 18 px high, node text 11 px, label text
  10 px, box padding 8 px, stair step 15/6 px, `MAX_SCALE = 1`. Never draw
  boxes or text larger, even when the diagram is lower than the window
  height; do not stretch it to fill the window.
