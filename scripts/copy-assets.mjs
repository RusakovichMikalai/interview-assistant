import { cpSync, mkdirSync } from "node:fs";

// Copy renderer HTML next to the compiled renderer.js. Cross-platform (no `cp`).
mkdirSync("dist/renderer", { recursive: true });
cpSync("src/renderer/index.html", "dist/renderer/index.html");
cpSync("src/renderer/notify.html", "dist/renderer/notify.html");
cpSync("src/renderer/notify.css", "dist/renderer/notify.css");
cpSync("src/renderer/index.css", "dist/renderer/index.css");
// macOS capture page (4.2); the worklet is plain JS loaded by audioWorklet.addModule.
cpSync("src/renderer/capture.html", "dist/renderer/capture.html");
cpSync("src/renderer/capture-worklet.js", "dist/renderer/capture-worklet.js");
console.log("copied renderer assets");
