// File log for testers (task 11.10c): everything main writes through console.* is also
// appended, timestamped, to <dir>/main.log, so a tester can send one file. The previous
// run is kept as main.old.log. Secrets never reach the console (task 2.3); transcript
// text does, via the `hint N` lines.

import { createWriteStream, existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { format } from "node:util";

const LEVELS = ["log", "info", "warn", "error"] as const;

/** Start mirroring console.* into the file; returns a stop that restores the console and closes the file. */
export function startFileLog(dir: string, con: Pick<Console, (typeof LEVELS)[number]> = console): () => Promise<void> {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "main.log");
  if (existsSync(file)) renameSync(file, join(dir, "main.old.log"));
  // Buffered stream: a log line never blocks the main process on disk I/O.
  const out = createWriteStream(file, { flags: "a" });
  const original = LEVELS.map((level) => con[level]);
  for (const level of LEVELS) {
    const orig = con[level];
    con[level] = (...args: unknown[]) => {
      orig.apply(con, args);
      out.write(`${new Date().toISOString()} ${level.toUpperCase()} ${format(...args)}\n`);
    };
  }
  return () => {
    LEVELS.forEach((level, i) => (con[level] = original[i]));
    return new Promise((done) => out.end(done));
  };
}
