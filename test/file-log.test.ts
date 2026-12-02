import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFileLog } from "../src/main/file-log";

describe("file log (11.10c)", () => {
  it("mirrors console lines with time and level, keeps the previous run, restores the console", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ia-log-"));
    writeFileSync(join(dir, "main.log"), "last run\n");
    const seen: string[] = [];
    const keep = (...a: unknown[]) => void seen.push(String(a[0]));
    const con = { log: keep, info: () => {}, warn: keep, error: (..._a: unknown[]) => {} };
    const origWarn = con.warn;
    const stop = startFileLog(dir, con as unknown as Console);
    con.warn("hint %d HINT <- %s", 3, "Interviewer: hi");
    con.error(new Error("boom"));
    await stop();
    expect(con.warn).toBe(origWarn);
    expect(seen).toEqual(["hint %d HINT <- %s"]);
    const lines = readFileSync(join(dir, "main.log"), "utf8").split("\n");
    expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z WARN hint 3 HINT <- Interviewer: hi$/);
    expect(lines[1]).toMatch(/ERROR Error: boom/);
    expect(readFileSync(join(dir, "main.old.log"), "utf8")).toBe("last run\n");
  });
});
