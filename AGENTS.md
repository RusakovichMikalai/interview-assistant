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
